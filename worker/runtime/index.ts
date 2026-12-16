import {
  dbTools,
  secrets,
  sessionInstanceName,
  triggersDb,
  type ConnectionInput,
  type DraftToolResult,
  type TriggerRunResult,
} from "@agent-studio/schema";
import { getAgentByName, routeAgentRequest } from "agents";
import type { UIMessage } from "ai";
import type { McpConnectResult } from "./mcp-connection";
import { draftTool } from "./tool-drafter";
import { fireTrigger, handleEmail, handleQueueBatch, runDueTriggers } from "./triggers";

export { CodeSandbox } from "./code-sandbox";
export { ConfigAgent } from "./config-agent";
export { McpConnection } from "./mcp-connection";

export interface RuntimeHealth {
  tenant: string;
  secretsKey: boolean;
  gateway: string;
}

/**
 * What the studio API calls into: live MCP connections, chat sessions and triggers.
 * The studio owns the D1 rows; the runtime owns live connections and sessions.
 * Both run in the same Worker, so this is a plain in-process class.
 */
export class RuntimeApi {
  constructor(private readonly env: Env) {}

  async health(): Promise<RuntimeHealth> {
    return { tenant: this.env.TENANT_ID, secretsKey: !!this.env.SECRETS_KEY, gateway: this.env.AI_GATEWAY_ID };
  }

  async mcpConnect(connectionId: string, studioOrigin: string): Promise<McpConnectResult> {
    const tenant = this.env.TENANT_ID;
    const conn = await dbTools.getConnection(this.env.DB, tenant, connectionId);
    if (!conn) return { state: "failed", error: "Connection not found." };

    let bearerToken: string | undefined;
    if (conn.authType === "bearer") {
      if (!conn.secretName) return { state: "failed", error: "Bearer auth needs a secret." };
      const values = await secrets.readSecrets(this.env.DB, this.env.SECRETS_KEY, tenant, [conn.secretName]);
      bearerToken = values.get(conn.secretName);
      if (!bearerToken) return { state: "failed", error: `Secret ${conn.secretName} is not set.` };
    }

    const stub = await getAgentByName(this.env.McpConnection, connectionId);
    return stub.connectServer({ url: conn.url, name: conn.name, bearerToken, studioOrigin });
  }

  async mcpRefresh(connectionId: string): Promise<McpConnectResult> {
    const stub = await getAgentByName(this.env.McpConnection, connectionId);
    return stub.refresh();
  }

  async mcpDisconnect(connectionId: string): Promise<void> {
    const stub = await getAgentByName(this.env.McpConnection, connectionId);
    await stub.disconnectServer();
  }

  /** "Describe it" tool builder: plain language (+ optional docs link) → tool definition. */
  async draftTool(request: string, docsUrl?: string): Promise<DraftToolResult> {
    try {
      return await draftTool(this.env, request, docsUrl);
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Webhooks and "Run now". The studio has already authenticated the caller. */
  async runTrigger(
    triggerId: string,
    vars: Record<string, unknown>,
    opts: { wait: boolean; sessionKey?: string },
  ): Promise<TriggerRunResult | { error: string }> {
    const t = await triggersDb.getTrigger(this.env.DB, this.env.TENANT_ID, triggerId);
    if (!t) return { error: "Trigger not found." };
    try {
      return await fireTrigger(this.env, t, vars, opts);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await triggersDb.recordTriggerResult(this.env.DB, this.env.TENANT_ID, t.id, "error", error);
      return { error };
    }
  }

  /** Same work the cron tick does; lets the studio check the scheduler on demand. */
  async runDueTriggers(): Promise<{ fired: string[] }> {
    return runDueTriggers(this.env);
  }

  async getTranscript(agentId: string, sessionId: string): Promise<UIMessage[]> {
    const stub = await getAgentByName(this.env.ConfigAgent, sessionInstanceName(agentId, sessionId));
    return stub.getTranscript();
  }
}

export type { ConnectionInput };

/** Paths the browser may reach in the runtime: chat sessions and MCP OAuth callbacks. */
const RUNTIME_PATHS = [/^\/agents\/config-agent\/[^/]+(\/.*)?$/, /^\/agents\/mcp-connection\/[^/]+\/callback$/];

/**
 * /agents/config-agent/<agentId>__<sessionId>    chat (HTTP + WebSocket)
 * /agents/mcp-connection/<connectionId>/callback MCP OAuth redirect
 */
export async function handleAgentRequest(request: Request, env: Env): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (!RUNTIME_PATHS.some((re) => re.test(path))) return Response.json({ error: "Not found" }, { status: 404 });
  return (await routeAgentRequest(request, env)) ?? Response.json({ error: "Not found" }, { status: 404 });
}

export const runtimeHandlers = {
  // Every minute (see wrangler.jsonc): fire cron triggers that are due.
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(runDueTriggers(env, ctx));
  },

  // Email Routing → email triggers.
  async email(message, env) {
    await handleEmail(env, message);
  },

  // Queue "agent-studio-tasks" → queue triggers.
  async queue(batch, env) {
    await handleQueueBatch(env, batch);
  },
} satisfies ExportedHandler<Env>;
