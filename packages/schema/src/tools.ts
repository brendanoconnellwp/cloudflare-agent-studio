import { z } from "zod";

/** Function names the models accept across providers. */
export const toolName = z
  .string()
  .trim()
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/, "letters, numbers, _ and -, starting with a letter (max 64)");

/** A JSON Schema object describing the tool's arguments. Kept loose; validated again at call time. */
export const JsonSchemaObject = z
  .object({ type: z.literal("object"), properties: z.record(z.string(), z.unknown()).default({}) })
  .catchall(z.unknown());

export const HttpHeader = z.object({
  name: z.string().trim().min(1).max(200),
  /** May contain {{secret.NAME}} and {{args.path}} placeholders. */
  value: z.string().max(4000),
});

/**
 * A custom function tool that calls an HTTP endpoint.
 * `url`, header values and `bodyTemplate` may use {{args.x}} and {{secret.NAME}}.
 * With no bodyTemplate, args go as a JSON body (POST/PUT/PATCH) or query string (GET/DELETE).
 */
export const HttpToolConfig = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).default("POST"),
  url: z.string().trim().min(1).max(2000),
  headers: z.array(HttpHeader).max(30).default([]),
  bodyTemplate: z.string().max(20_000).optional(),
  timeoutMs: z.number().int().min(1000).max(60_000).default(15_000),
});
export type HttpToolConfig = z.infer<typeof HttpToolConfig>;

export const ToolInput = z.object({
  name: toolName,
  description: z.string().trim().min(1).max(2000),
  inputSchema: JsonSchemaObject.default({ type: "object", properties: {} }),
  config: HttpToolConfig,
});
export type ToolInput = z.infer<typeof ToolInput>;

export interface CustomTool extends ToolInput {
  id: string;
  kind: "http";
  createdAt: number;
  updatedAt: number;
}

export const TestToolInput = z.object({ args: z.record(z.string(), z.unknown()).default({}) });

/** Test a tool that isn't saved yet (the "describe it" flow and unsaved edits). */
export const TestDraftToolInput = z.object({ tool: ToolInput, args: z.record(z.string(), z.unknown()).default({}) });

/** "Describe it": plain-language request (and optional docs link) → drafted tool. */
export const DraftToolRequest = z.object({
  request: z.string().trim().min(3).max(4000),
  docsUrl: z.string().trim().max(2000).optional(),
});
export type DraftToolRequest = z.infer<typeof DraftToolRequest>;

export interface DraftToolResult {
  tool?: ToolInput;
  /** Example arguments for a first test call. */
  sampleArgs?: Record<string, unknown>;
  /** Secret names the tool references, e.g. ["OPENWEATHER_API_KEY"]. */
  secretsNeeded?: string[];
  /** One or two plain-language sentences for the person: what it does, what they need to do. */
  notes?: string;
  error?: string;
}

export interface ToolCallResult {
  ok: boolean;
  status?: number;
  durationMs: number;
  /** Parsed JSON when the response is JSON, else (truncated) text. */
  body?: unknown;
  error?: string;
}

// ---- Built-ins: names the model sees ----

export const BUILTIN_TOOLS = {
  webSearch: { name: "web_search", label: "Web search", description: "Search the web (Cloudflare Web Search via AI Gateway)." },
  urlFetch: { name: "fetch_url", label: "URL context", description: "Read a web page as markdown (Browser Run)." },
  codeExecution: { name: "run_code", label: "Code execution", description: "Run Python or JavaScript in an isolated sandbox." },
  knowledgeSearch: { name: "search_knowledge", label: "Knowledge search", description: "Search files uploaded to this agent (AI Search)." },
} as const;
export type BuiltinKey = keyof typeof BUILTIN_TOOLS;

// ---- Secrets ----

export const secretName = z
  .string()
  .trim()
  .regex(/^[A-Z][A-Z0-9_]{0,63}$/, "UPPER_SNAKE_CASE, max 64");

export const SecretInput = z.object({ name: secretName, value: z.string().min(1).max(10_000) });

export interface SecretSummary {
  name: string;
  createdAt: number;
  updatedAt: number;
}

// ---- MCP connections ----

export const ConnectionInput = z.object({
  name: z.string().trim().min(1).max(120),
  url: z.url().max(2000),
  authType: z.enum(["none", "bearer", "oauth"]).default("none"),
  /** For bearer auth: the secret holding the token. */
  secretName: secretName.optional(),
});
export type ConnectionInput = z.infer<typeof ConnectionInput>;

export interface McpToolInfo {
  name: string;
  description?: string;
}

export interface Connection {
  id: string;
  name: string;
  url: string;
  authType: "none" | "bearer" | "oauth";
  secretName: string | null;
  status: "new" | "authorizing" | "ready" | "failed";
  lastError: string | null;
  tools: McpToolInfo[];
  updatedAt: number;
}

// ---- Knowledge files ----

export interface KnowledgeFile {
  id: string;
  agentId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  status: "uploaded" | "indexed" | "failed";
  error: string | null;
  createdAt: number;
}

export const MAX_FILE_BYTES = 4 * 1024 * 1024;

const toolSafe = (s: string, max: number) =>
  s.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").slice(0, max) || "x";

/** The name the model sees for an MCP tool: `<connection>_<tool>`, sanitized. */
export const mcpToolName = (connectionName: string, tool: string) => `${toolSafe(connectionName, 20)}_${toolSafe(tool, 40)}`;
