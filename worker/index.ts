import {
  AgentConfig,
  CreateAgentInput,
  MODELS,
  DEFAULT_MODEL_ID,
  PublishInput,
  SaveVersionInput,
  UpdateAgentInput,
  db,
} from "@agent-studio/schema";
import { Hono, type Context } from "hono";
import type { z } from "zod";
import { auth, requireAuth } from "./auth";
import { hooks, ops } from "./ops";
import { resources } from "./resources";
import { handleAgentRequest, runtimeHandlers } from "./runtime";

// Durable Objects (and the container-backed sandbox) live in this same Worker.
export { CodeSandbox, ConfigAgent, McpConnection } from "./runtime";

type AppEnv = { Bindings: Env };
const app = new Hono<AppEnv>();

// Single-tenant install: the tenant comes from config, never from the request.
const tenant = (c: Context<AppEnv>) => c.env.TENANT_ID || "default";

async function parseBody<T extends z.ZodType>(c: Context<AppEnv>, schema: T) {
  const json = await c.req.json().catch(() => undefined);
  return schema.safeParse(json) as z.ZodSafeParseResult<z.infer<T>>;
}

const badRequest = (c: Context<AppEnv>, error: z.ZodError) =>
  c.json({ error: "Invalid request", issues: error.issues }, 400);

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "agent"
  );
}

// ---- Agent chat sessions (HTTP + WebSocket) and MCP OAuth callbacks. Nothing
// else in the runtime is reachable from the browser. Signed-in users only.
app.all("/agents/*", requireAuth, (c) => handleAgentRequest(c.req.raw, c.env));

// ---- Config API ----
const api = new Hono<AppEnv>();

// Login endpoints are open; everything else under /api needs a session.
api.route("/auth", auth);
api.use("*", async (c, next) => (c.req.path.startsWith("/api/auth/") ? next() : requireAuth(c, next)));

api.get("/models", (c) => c.json({ models: MODELS, defaultModel: DEFAULT_MODEL_ID }));

api.get("/agents", async (c) => c.json({ agents: await db.listAgents(c.env.DB, tenant(c)) }));

api.post("/agents", async (c) => {
  const parsed = await parseBody(c, CreateAgentInput);
  if (!parsed.success) return badRequest(c, parsed.error);
  const { name, description } = parsed.data;

  let slug = parsed.data.slug ?? slugify(name);
  if (await db.slugExists(c.env.DB, tenant(c), slug)) {
    if (parsed.data.slug) return c.json({ error: `Slug "${slug}" is already taken` }, 409);
    slug = `${slug}-${crypto.randomUUID().slice(0, 6)}`;
  }

  const config = AgentConfig.parse(parsed.data.config);
  const id = await db.createAgent(c.env.DB, tenant(c), { name, slug, description, config });
  return c.json({ agent: await db.getAgent(c.env.DB, tenant(c), id) }, 201);
});

api.get("/agents/:id", async (c) => {
  const agent = await db.getAgent(c.env.DB, tenant(c), c.req.param("id"));
  return agent ? c.json({ agent }) : c.json({ error: "Not found" }, 404);
});

api.patch("/agents/:id", async (c) => {
  const parsed = await parseBody(c, UpdateAgentInput);
  if (!parsed.success) return badRequest(c, parsed.error);
  const ok = await db.updateAgent(c.env.DB, tenant(c), c.req.param("id"), parsed.data);
  if (!ok) return c.json({ error: "Not found" }, 404);
  return c.json({ agent: await db.getAgent(c.env.DB, tenant(c), c.req.param("id")) });
});

api.delete("/agents/:id", async (c) => {
  const ok = await db.archiveAgent(c.env.DB, tenant(c), c.req.param("id"));
  return ok ? c.body(null, 204) : c.json({ error: "Not found" }, 404);
});

api.post("/agents/:id/versions", async (c) => {
  const parsed = await parseBody(c, SaveVersionInput);
  if (!parsed.success) return badRequest(c, parsed.error);
  const saved = await db.saveVersion(c.env.DB, tenant(c), c.req.param("id"), parsed.data.config, parsed.data.note);
  if (!saved) return c.json({ error: "Not found" }, 404);
  return c.json({ saved, agent: await db.getAgent(c.env.DB, tenant(c), c.req.param("id")) });
});

api.get("/agents/:id/versions/:versionId", async (c) => {
  const v = await db.getVersion(c.env.DB, tenant(c), c.req.param("id"), c.req.param("versionId"));
  return v ? c.json({ version: v }) : c.json({ error: "Not found" }, 404);
});

api.post("/agents/:id/publish", async (c) => {
  const parsed = await parseBody(c, PublishInput);
  if (!parsed.success) return badRequest(c, parsed.error);
  const ok = await db.publishVersion(c.env.DB, tenant(c), c.req.param("id"), parsed.data.versionId);
  if (!ok) return c.json({ error: "Not found" }, 404);
  return c.json({ agent: await db.getAgent(c.env.DB, tenant(c), c.req.param("id")) });
});

api.route("/", resources);
api.route("/", ops);
app.route("/api", api);

// Public: webhook triggers authenticate with their own token (and bypass the login).
// If you add Cloudflare Access, exclude /hooks/* from it too.
app.route("/hooks", hooks);

app.onError((err, c) => {
  console.error(err);
  const msg = String(err?.message ?? err);
  if (msg.includes("no such table")) {
    return c.json({ error: "Database not migrated. Run: pnpm run db:migrate:local (dev) or pnpm run db:migrate:remote (deployed)" }, 500);
  }
  return c.json({ error: "Internal error" }, 500);
});

export default {
  fetch: app.fetch,
  ...runtimeHandlers,
} satisfies ExportedHandler<Env>;
