import {
  BUILTIN_TOOLS,
  assertEgress,
  dbTools,
  hostAllowed,
  executeHttpTool,
  mcpToolName,
  type AgentConfig,
} from "@agent-studio/schema";
import { getAgentByName } from "agents";
import { webFetchTool } from "agents/webfetch/ai-sdk";
import { webSearchTool } from "agents/websearch/ai-sdk";
import { jsonSchema, tool, type Tool, type ToolSet } from "ai";
import { z } from "zod";
import type { CodeLanguage } from "./code-sandbox";

export interface ToolContext {
  env: Env;
  agentId: string;
  /** The session DO name; also names the session's code sandbox. */
  sessionName: string;
}

export interface BuiltTools {
  tools: ToolSet;
  /** One line per tool, appended to the system prompt so models know what they have. */
  manifest: string[];
  /** Problems loading tools (e.g. an MCP server down). The turn continues without them. */
  warnings: string[];
}

export async function buildTools(ctx: ToolContext, config: AgentConfig): Promise<BuiltTools> {
  const { env } = ctx;
  const tenant = env.TENANT_ID;
  const tools: ToolSet = {};
  const manifest: string[] = [];
  const warnings: string[] = [];

  const add = (name: string, t: Tool, summary: string) => {
    if (tools[name]) {
      warnings.push(`Duplicate tool name "${name}"; kept the first.`);
      return;
    }
    tools[name] = config.approvalRequired.includes(name) ? { ...t, needsApproval: true } : t;
    manifest.push(`- ${name}: ${summary}`);
  };

  // ---- Built-ins ----
  const b = config.builtins;
  if (b.webSearch) {
    add(BUILTIN_TOOLS.webSearch.name, webSearchTool({ binding: env.AI, gateway: env.AI_GATEWAY_ID }) as Tool, BUILTIN_TOOLS.webSearch.description);
  }
  if (b.urlFetch) {
    const fetchTool = webFetchTool({ binding: env.AI }) as Tool<{ url: string }, unknown>;
    add(
      BUILTIN_TOOLS.urlFetch.name,
      {
        ...fetchTool,
        execute: async (input, opts) => {
          try {
            assertEgress(input.url, config.egress);
          } catch (e) {
            return { error: e instanceof Error ? e.message : String(e) };
          }
          return fetchTool.execute!(input, opts);
        },
      } as Tool,
      BUILTIN_TOOLS.urlFetch.description,
    );
  }
  if (b.codeExecution) {
    add(
      BUILTIN_TOOLS.codeExecution.name,
      tool({
        description:
          "Run code in an isolated Linux sandbox (no internet) and get stdout, stderr and the exit code. " +
          "Files in /workspace persist between calls in this conversation. Python has requests, pandas and numpy.",
        inputSchema: z.object({
          language: z.enum(["python", "javascript", "shell"]).describe("python, javascript (Node.js) or shell (bash)"),
          code: z.string().describe("The full program to run. Print results to stdout."),
        }),
        execute: async ({ language, code }) => {
          const stub = env.CodeSandbox.getByName(ctx.sessionName);
          return stub.run(language as CodeLanguage, code);
        },
      }),
      BUILTIN_TOOLS.codeExecution.description,
    );
  }
  if (b.knowledgeSearch) {
    const instance = env.AI_SEARCH.get(dbTools.knowledgeInstanceName(ctx.agentId));
    add(
      BUILTIN_TOOLS.knowledgeSearch.name,
      tool({
        description: "Search the documents uploaded to this agent. Returns the most relevant passages with their file names.",
        inputSchema: z.object({ query: z.string().describe("What to look for, in natural language") }),
        execute: async ({ query }) => {
          try {
            const res = await instance.search({
              query,
              ai_search_options: { retrieval: { max_num_results: 6 } } as never,
            });
            return res.chunks.map((c) => ({ file: c.item.key, score: Number(c.score.toFixed(3)), text: c.text }));
          } catch (e) {
            return { error: `Knowledge search failed: ${e instanceof Error ? e.message : String(e)}` };
          }
        },
      }),
      BUILTIN_TOOLS.knowledgeSearch.description,
    );
  }

  // ---- Custom HTTP function tools ----
  const custom = await dbTools.getToolsByIds(env.DB, tenant, config.toolIds);
  for (const t of custom) {
    add(
      t.name,
      tool({
        description: t.description,
        inputSchema: jsonSchema(t.inputSchema as Parameters<typeof jsonSchema>[0]),
        execute: async (args) => {
          const r = await executeHttpTool(
            { db: env.DB, secretsKey: env.SECRETS_KEY, tenantId: tenant, egress: config.egress },
            t.config,
            args as Record<string, unknown>,
          );
          return r.error ? { error: r.error } : { status: r.status, body: r.body };
        },
      }),
      t.description,
    );
  }
  const missing = config.toolIds.filter((id) => !custom.some((t) => t.id === id));
  if (missing.length) warnings.push(`${missing.length} custom tool(s) no longer exist.`);

  // ---- MCP connections ----
  await Promise.all(
    config.mcp.map(async ({ connectionId, tools: allow }) => {
      const conn = await dbTools.getConnection(env.DB, tenant, connectionId);
      if (!conn) return warnings.push("An MCP connection no longer exists.");
      if (conn.status !== "ready") return warnings.push(`MCP connection "${conn.name}" is ${conn.status}.`);
      if (!hostAllowed(new URL(conn.url).hostname, config.egress)) {
        return warnings.push(`MCP connection "${conn.name}" skipped: ${new URL(conn.url).hostname} is not on the network allowlist.`);
      }
      try {
        const stub = await getAgentByName(env.McpConnection, connectionId);
        const defs = await stub.listToolDefs();
        for (const d of defs) {
          if (allow && !allow.includes(d.name)) continue;
          const name = mcpToolName(conn.name, d.name);
          add(
            name,
            tool({
              description: d.description ?? d.name,
              inputSchema: jsonSchema(JSON.parse(d.inputSchemaJson) as Parameters<typeof jsonSchema>[0]),
              execute: async (args) => JSON.parse(await stub.callTool(d.name, JSON.stringify(args ?? {}))) as unknown,
            }),
            `${d.description ?? d.name} (via ${conn.name})`,
          );
        }
      } catch (e) {
        warnings.push(`MCP connection "${conn.name}" failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }),
  );

  return { tools, manifest, warnings };
}
