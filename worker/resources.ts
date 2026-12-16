/**
 * Workspace resources: custom tools, secrets, MCP connections, and per-agent
 * knowledge files. Mounted under /api by worker/index.ts.
 */
import {
  ConnectionInput,
  DraftToolRequest,
  MAX_FILE_BYTES,
  SecretInput,
  TestDraftToolInput,
  TestToolInput,
  ToolInput,
  db,
  dbTools,
  executeHttpTool,
  secrets,
  type DraftToolResult,
  type McpToolInfo,
} from "@agent-studio/schema";
import { Hono, type Context } from "hono";
import { RuntimeApi } from "./runtime";
import type { z } from "zod";

type AppEnv = { Bindings: Env };
type C = Context<AppEnv>;

const runtime = (c: C) => new RuntimeApi(c.env);

const tenant = (c: C) => c.env.TENANT_ID || "default";

async function parse<T extends z.ZodType>(c: C, schema: T) {
  const json = await c.req.json().catch(() => undefined);
  return schema.safeParse(json) as z.ZodSafeParseResult<z.infer<T>>;
}
const invalid = (c: C, error: z.ZodError) => c.json({ error: "Invalid request", issues: error.issues }, 400);

export const resources = new Hono<AppEnv>();

// ---------------- Custom function tools ----------------

resources.get("/tools", async (c) => c.json({ tools: await dbTools.listTools(c.env.DB, tenant(c)) }));

resources.post("/tools", async (c) => {
  const p = await parse(c, ToolInput);
  if (!p.success) return invalid(c, p.error);
  try {
    const id = await dbTools.upsertTool(c.env.DB, tenant(c), null, p.data);
    return c.json({ tool: await dbTools.getTool(c.env.DB, tenant(c), id) }, 201);
  } catch (e) {
    if (String(e).includes("UNIQUE")) return c.json({ error: `A tool named "${p.data.name}" already exists` }, 409);
    throw e;
  }
});

/** "Describe it": draft a tool definition from plain language (runs a model in the runtime). */
resources.post("/tools/draft", async (c) => {
  const p = await parse(c, DraftToolRequest);
  if (!p.success) return invalid(c, p.error);
  const draft = await runtime(c).draftTool(p.data.request, p.data.docsUrl || undefined);
  return c.json({ draft });
});

/** Test call for a tool that isn't saved yet. */
resources.post("/tools/test-draft", async (c) => {
  const p = await parse(c, TestDraftToolInput);
  if (!p.success) return invalid(c, p.error);
  const result = await executeHttpTool({ db: c.env.DB, secretsKey: c.env.SECRETS_KEY, tenantId: tenant(c) }, p.data.tool.config, p.data.args);
  return c.json({ result });
});

resources.put("/tools/:id", async (c) => {
  const p = await parse(c, ToolInput);
  if (!p.success) return invalid(c, p.error);
  try {
    await dbTools.upsertTool(c.env.DB, tenant(c), c.req.param("id"), p.data);
  } catch (e) {
    if (String(e).includes("UNIQUE")) return c.json({ error: `A tool named "${p.data.name}" already exists` }, 409);
    if (String(e).includes("not found")) return c.json({ error: "Not found" }, 404);
    throw e;
  }
  return c.json({ tool: await dbTools.getTool(c.env.DB, tenant(c), c.req.param("id")) });
});

resources.delete("/tools/:id", async (c) =>
  (await dbTools.deleteTool(c.env.DB, tenant(c), c.req.param("id"))) ? c.body(null, 204) : c.json({ error: "Not found" }, 404),
);

/** "Test call": runs the saved tool with sample args, exactly as an agent would. */
resources.post("/tools/:id/test", async (c) => {
  const p = await parse(c, TestToolInput);
  if (!p.success) return invalid(c, p.error);
  const t = await dbTools.getTool(c.env.DB, tenant(c), c.req.param("id"));
  if (!t) return c.json({ error: "Not found" }, 404);
  const result = await executeHttpTool({ db: c.env.DB, secretsKey: c.env.SECRETS_KEY, tenantId: tenant(c) }, t.config, p.data.args);
  return c.json({ result });
});

// ---------------- Secrets (write-only values) ----------------

resources.get("/secrets", async (c) => c.json({ secrets: await secrets.listSecrets(c.env.DB, tenant(c)) }));

resources.put("/secrets", async (c) => {
  const p = await parse(c, SecretInput);
  if (!p.success) return invalid(c, p.error);
  await secrets.putSecret(c.env.DB, c.env.SECRETS_KEY, tenant(c), p.data.name, p.data.value);
  return c.json({ ok: true });
});

resources.delete("/secrets/:name", async (c) =>
  (await secrets.deleteSecret(c.env.DB, tenant(c), c.req.param("name"))) ? c.body(null, 204) : c.json({ error: "Not found" }, 404),
);

// ---------------- MCP connections ----------------

resources.get("/connections", async (c) => c.json({ connections: await dbTools.listConnections(c.env.DB, tenant(c)) }));

resources.post("/connections", async (c) => {
  const p = await parse(c, ConnectionInput);
  if (!p.success) return invalid(c, p.error);
  if (p.data.authType === "bearer" && !p.data.secretName) return c.json({ error: "Bearer auth needs a secret name" }, 400);
  const id = await dbTools.createConnection(c.env.DB, tenant(c), p.data);
  // Connect straight away; OAuth servers answer with an authUrl for the browser.
  const result = await runtime(c).mcpConnect(id, new URL(c.req.url).origin);
  return c.json({ connection: await dbTools.getConnection(c.env.DB, tenant(c), id), result }, 201);
});

resources.post("/connections/:id/connect", async (c) => {
  const conn = await dbTools.getConnection(c.env.DB, tenant(c), c.req.param("id"));
  if (!conn) return c.json({ error: "Not found" }, 404);
  const result = await runtime(c).mcpConnect(conn.id, new URL(c.req.url).origin);
  return c.json({ connection: await dbTools.getConnection(c.env.DB, tenant(c), conn.id), result });
});

resources.post("/connections/:id/refresh", async (c) => {
  const conn = await dbTools.getConnection(c.env.DB, tenant(c), c.req.param("id"));
  if (!conn) return c.json({ error: "Not found" }, 404);
  const result = await runtime(c).mcpRefresh(conn.id);
  return c.json({ connection: await dbTools.getConnection(c.env.DB, tenant(c), conn.id), result });
});

resources.delete("/connections/:id", async (c) => {
  const id = c.req.param("id");
  const conn = await dbTools.getConnection(c.env.DB, tenant(c), id);
  if (!conn) return c.json({ error: "Not found" }, 404);
  await runtime(c).mcpDisconnect(id).catch(() => {});
  await dbTools.deleteConnection(c.env.DB, tenant(c), id);
  return c.body(null, 204);
});

// ---------------- Knowledge files (per agent, AI Search built-in storage) ----------------

async function ensureKnowledgeInstance(env: Env, agentId: string) {
  const name = dbTools.knowledgeInstanceName(agentId);
  const instance = env.AI_SEARCH.get(name);
  try {
    await instance.info();
    return instance;
  } catch {
    return env.AI_SEARCH.create({ id: name, ai_gateway_id: undefined });
  }
}

async function agentExists(c: C, agentId: string) {
  return (await db.getAgent(c.env.DB, tenant(c), agentId)) !== null;
}

// Text formats go up as strings. Binary ones go as the File, which works on a deployed
// Worker; in local dev the remote AI Search proxy can't serialize Files.
const TEXT_TYPES = /^(text\/|application\/(json|xml|x-ndjson|javascript|x-yaml|yaml))/;
const TEXT_EXT = /\.(md|markdown|txt|csv|tsv|json|jsonl|xml|html?|ya?ml|log)$/i;

resources.get("/agents/:agentId/files", async (c) => {
  const agentId = c.req.param("agentId");
  if (!(await agentExists(c, agentId))) return c.json({ error: "Not found" }, 404);
  // Refresh files still indexing.
  const pending = await dbTools.pendingFiles(c.env.DB, tenant(c), agentId);
  if (pending.length) {
    const instance = c.env.AI_SEARCH.get(dbTools.knowledgeInstanceName(agentId));
    await Promise.all(
      pending.map(async (f) => {
        try {
          const info = await instance.items.get(f.itemId).info();
          if (info.status === "completed") await dbTools.setFileStatus(c.env.DB, tenant(c), f.id, "indexed", null);
          else if (info.status === "error" || info.status === "skipped")
            await dbTools.setFileStatus(c.env.DB, tenant(c), f.id, "failed", info.error ?? `Indexing ${info.status}`);
        } catch {
          // Still unknown; try again on the next list.
        }
      }),
    );
  }
  return c.json({ files: await dbTools.listFiles(c.env.DB, tenant(c), agentId) });
});

resources.post("/agents/:agentId/files", async (c) => {
  const agentId = c.req.param("agentId");
  if (!(await agentExists(c, agentId))) return c.json({ error: "Not found" }, 404);
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return c.json({ error: "Send a multipart form with a 'file' field" }, 400);
  if (file.size === 0) return c.json({ error: "The file is empty" }, 400);
  if (file.size > MAX_FILE_BYTES) return c.json({ error: `Files are limited to ${MAX_FILE_BYTES / 1024 / 1024} MB` }, 413);

  const filename = file.name.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "file";
  const contentType = file.type || "application/octet-stream";
  let status: "uploaded" | "indexed" | "failed" = "failed";
  let error: string | null = null;
  let itemId: string | null = null;
  try {
    const instance = await ensureKnowledgeInstance(c.env, agentId);
    const content = TEXT_TYPES.test(contentType) || TEXT_EXT.test(filename) ? await file.text() : file;
    // Indexing a new instance can take minutes; don't hold the request. GET /files refreshes status.
    const info = await instance.items.upload(filename, content);
    itemId = info.id;
    if (info.status === "completed") status = "indexed";
    else if (info.status === "error" || info.status === "skipped") error = info.error ?? `Indexing ${info.status}`;
    else status = "uploaded";
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    error = /serializ/i.test(msg) ? "Binary files (PDF, Office) upload only from the deployed studio; local dev supports text formats." : msg;
  }
  const id = await dbTools.insertFile(c.env.DB, tenant(c), {
    agentId,
    filename,
    contentType,
    sizeBytes: file.size,
    searchItemId: itemId,
    status,
    error,
  });
  return c.json({ id, status, error }, status === "failed" ? 502 : 201);
});

resources.delete("/agents/:agentId/files/:fileId", async (c) => {
  const { agentId, fileId } = c.req.param();
  const f = await dbTools.getFileItemId(c.env.DB, tenant(c), agentId, fileId);
  if (!f) return c.json({ error: "Not found" }, 404);
  if (f.itemId) {
    await c.env.AI_SEARCH.get(dbTools.knowledgeInstanceName(agentId)).items.delete(f.itemId).catch(() => {});
  }
  await dbTools.deleteFile(c.env.DB, tenant(c), agentId, fileId);
  return c.body(null, 204);
});
