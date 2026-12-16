import { dbTools, type McpToolInfo } from "@agent-studio/schema";
import { Agent } from "agents";

export interface McpConnectOptions {
  url: string;
  name: string;
  /** Sent as Authorization: Bearer … (bearer auth only). */
  bearerToken?: string;
  /** Public origin of the studio: OAuth callbacks come back through it. */
  studioOrigin: string;
}

export type McpConnectResult =
  | { state: "ready"; tools: McpToolInfo[] }
  | { state: "authorizing"; authUrl: string }
  | { state: "failed"; error: string };

export interface McpToolDef {
  name: string;
  description?: string;
  /** JSON Schema, serialized (RPC types reject unknown-valued records). */
  inputSchemaJson: string;
}

interface Meta {
  connectionId: string;
  studioOrigin: string;
  serverId: string | null;
}

const META_KEY = "meta";

/**
 * One instance per MCP connection (instance name = connection id). Holds the
 * MCP client and its OAuth tokens once, for every agent session that uses the
 * connection; sessions call listTools/callTool over DO RPC.
 *
 * OAuth callback: <studio>/agents/mcp-connection/<connectionId>/callback, which
 * the studio forwards to the runtime like any /agents/* request.
 */
export class McpConnection extends Agent<Env> {
  async onStart() {
    const meta = await this.ctx.storage.get<Meta>(META_KEY);
    if (meta) this.#configureCallback(meta);
  }

  #configureCallback(meta: Meta) {
    const back = `${meta.studioOrigin}/connections?connection=${encodeURIComponent(meta.connectionId)}`;
    this.mcp.configureOAuthCallback({ successRedirect: `${back}&result=ok`, errorRedirect: `${back}&result=error` });
  }

  async connectServer(opts: McpConnectOptions): Promise<McpConnectResult> {
    const connectionId = this.name;
    // Replace any previous server so URL/auth changes take effect.
    const prev = await this.ctx.storage.get<Meta>(META_KEY);
    if (prev?.serverId) await this.removeMcpServer(prev.serverId).catch(() => {});

    const meta: Meta = { connectionId, studioOrigin: opts.studioOrigin, serverId: null };
    await this.ctx.storage.put(META_KEY, meta);
    this.#configureCallback(meta);

    try {
      const result = await this.addMcpServer(opts.name, opts.url, {
        id: connectionId,
        callbackHost: opts.studioOrigin,
        client: { name: "agent-studio", version: "1.0.0" } as never,
        transport: opts.bearerToken ? { headers: { Authorization: `Bearer ${opts.bearerToken}` } } : {},
      });
      // The SDK normalizes the id we pass (e.g. dashes); remember the one it uses.
      await this.ctx.storage.put(META_KEY, { ...meta, serverId: result.id });
      if (result.state === "authenticating") {
        await this.#mirror({ status: "authorizing" });
        return { state: "authorizing", authUrl: result.authUrl };
      }
      const tools = await this.#toolInfo();
      await this.#mirror({ status: "ready", tools });
      return { state: "ready", tools };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await this.#mirror({ status: "failed", lastError: error });
      return { state: "failed", error };
    }
  }

  /** Re-reads server state (e.g. after the OAuth redirect) and mirrors it to D1. */
  async refresh(): Promise<McpConnectResult> {
    await this.mcp.waitForConnections({ timeout: 10_000 });
    const serverId = await this.#serverId();
    const server = serverId ? this.getMcpServers().servers[serverId] : undefined;
    if (!server) {
      await this.#mirror({ status: "new" });
      return { state: "failed", error: "Not connected yet." };
    }
    if (server.state === "authenticating") {
      await this.#mirror({ status: "authorizing" });
      return { state: "authorizing", authUrl: server.auth_url ?? "" };
    }
    if (server.state === "failed") {
      const error = server.error ?? "Connection failed.";
      await this.#mirror({ status: "failed", lastError: error });
      return { state: "failed", error };
    }
    const tools = await this.#toolInfo();
    await this.#mirror({ status: "ready", tools });
    return { state: "ready", tools };
  }

  async listToolDefs(): Promise<McpToolDef[]> {
    await this.mcp.waitForConnections({ timeout: 10_000 });
    const serverId = await this.#serverId();
    return this.mcp
      .listTools()
      .filter((t) => t.serverId === serverId)
      .map((t) => ({ name: t.name, description: t.description, inputSchemaJson: JSON.stringify(t.inputSchema ?? { type: "object", properties: {} }) }));
  }

  /** Returns the tool result as a JSON string (RPC-safe). */
  async callTool(name: string, argsJson: string): Promise<string> {
    const args = JSON.parse(argsJson) as Record<string, unknown>;
    await this.mcp.waitForConnections({ timeout: 10_000 });
    const serverId = await this.#serverId();
    if (!serverId) return JSON.stringify({ error: "This MCP connection isn't connected." });
    const result = (await this.mcp.callTool({ serverId, name, arguments: args })) as {
      isError?: boolean;
      content?: { type: string; text?: string }[];
      structuredContent?: unknown;
    };
    // Plain JSON back over RPC. Errors come back as data so the model can react.
    if (result.isError) {
      const text = result.content?.find((c) => c.type === "text")?.text ?? "Tool call failed.";
      return JSON.stringify({ error: text });
    }
    if (result.structuredContent !== undefined) return JSON.stringify(result.structuredContent);
    const texts = (result.content ?? []).filter((c) => c.type === "text").map((c) => c.text);
    return JSON.stringify(texts.length === 1 ? texts[0] : (result.content ?? []));
  }

  async disconnectServer(): Promise<void> {
    const meta = await this.ctx.storage.get<Meta>(META_KEY);
    if (meta?.serverId) await this.removeMcpServer(meta.serverId).catch(() => {});
    await this.ctx.storage.delete(META_KEY);
  }

  async #serverId(): Promise<string | null> {
    return (await this.ctx.storage.get<Meta>(META_KEY))?.serverId ?? null;
  }

  async #toolInfo(): Promise<McpToolInfo[]> {
    return (await this.listToolDefs()).map((t) => ({ name: t.name, description: t.description }));
  }

  async #mirror(patch: Parameters<typeof dbTools.setConnectionStatus>[3]) {
    await dbTools.setConnectionStatus(this.env.DB, this.env.TENANT_ID, this.name, patch);
  }
}
