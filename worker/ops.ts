/**
 * Phase 3: triggers, run history, install health, export/import.
 * Mounted under /api by worker/index.ts; the public webhook endpoint is
 * mounted at /hooks (outside Cloudflare Access) via `hooks`.
 */
import {
  AgentBundle,
  BUNDLE_FORMAT,
  RUN_SOURCES,
  RUN_STATUSES,
  TriggerInput,
  db,
  dbTools,
  referencedSecrets,
  runsDb,
  triggersDb,
  type ImportResult,
  type RunSource,
  type RunStatus,
  type TriggerRunResult,
} from "@agent-studio/schema";
import type { UIMessage } from "ai";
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

export const ops = new Hono<AppEnv>();

// ---------------- Triggers ----------------

ops.get("/agents/:id/triggers", async (c) =>
  c.json({ triggers: await triggersDb.listTriggers(c.env.DB, tenant(c), c.req.param("id")) }),
);

ops.post("/agents/:id/triggers", async (c) => {
  const p = await parse(c, TriggerInput);
  if (!p.success) return invalid(c, p.error);
  if (!(await db.getAgent(c.env.DB, tenant(c), c.req.param("id")))) return c.json({ error: "Agent not found" }, 404);
  if (p.data.kind === "email") {
    const taken = await triggersDb.findEmailTrigger(c.env.DB, tenant(c), p.data.config.address);
    if (taken) return c.json({ error: `${p.data.config.address} is already used by another agent's email trigger` }, 409);
  }
  return c.json(await triggersDb.createTrigger(c.env.DB, tenant(c), c.req.param("id"), p.data), 201);
});

ops.put("/triggers/:id", async (c) => {
  const p = await parse(c, TriggerInput);
  if (!p.success) return invalid(c, p.error);
  if (p.data.kind === "email") {
    const taken = await triggersDb.findEmailTrigger(c.env.DB, tenant(c), p.data.config.address);
    if (taken && taken.id !== c.req.param("id")) return c.json({ error: `${p.data.config.address} is already in use` }, 409);
  }
  const trigger = await triggersDb.updateTrigger(c.env.DB, tenant(c), c.req.param("id"), p.data);
  return trigger ? c.json({ trigger }) : c.json({ error: "Not found" }, 404);
});

ops.delete("/triggers/:id", async (c) => {
  const ok = await triggersDb.deleteTrigger(c.env.DB, tenant(c), c.req.param("id"));
  return ok ? c.body(null, 204) : c.json({ error: "Not found" }, 404);
});

ops.post("/triggers/:id/rotate", async (c) => {
  const token = await triggersDb.rotateWebhookToken(c.env.DB, tenant(c), c.req.param("id"));
  return token ? c.json({ token }) : c.json({ error: "Not a webhook trigger" }, 404);
});

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 172800) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

/** "Run now": fires the trigger with sample input and waits for the answer. */
ops.post("/triggers/:id/run", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { vars?: Record<string, unknown> };
  const t = await triggersDb.getTrigger(c.env.DB, tenant(c), c.req.param("id"));
  if (!t) return c.json({ error: "Not found" }, 404);
  const sample: Record<string, unknown> =
    t.kind === "email"
      ? { from: "test@example.com", to: (t.config as { address: string }).address, subject: "Test from the studio", text: "This is a test email sent with Run now." }
      : t.kind === "cron"
        ? {}
        : { body: { test: true, sentBy: "Run now" }, json: { test: true, sentBy: "Run now" } };
  const res = await runtime(c).runTrigger(t.id, { ...sample, ...body.vars }, { wait: true, sessionKey: t.kind === "email" ? "test@example.com" : undefined });
  return "error" in res && !("runId" in res) ? c.json({ error: res.error }, 500) : c.json({ result: res });
});

// ---------------- Runs ----------------

ops.get("/runs", async (c) => {
  const q = c.req.query();
  const source = RUN_SOURCES.includes(q.source as RunSource) ? (q.source as RunSource) : undefined;
  const status = RUN_STATUSES.includes(q.status as RunStatus) ? (q.status as RunStatus) : undefined;
  const runs = await runsDb.listRuns(c.env.DB, tenant(c), {
    agentId: q.agent || undefined,
    triggerId: q.trigger || undefined,
    source,
    status,
    before: q.before ? Number(q.before) : undefined,
    limit: q.limit ? Number(q.limit) : 50,
  });
  return c.json({ runs });
});

ops.get("/runs/stats", async (c) => {
  const days = Math.min(Math.max(Number(c.req.query("days") ?? 7), 1), 90);
  const since = Date.now() - days * 86_400_000;
  return c.json({ stats: await runsDb.runStats(c.env.DB, tenant(c), since, c.req.query("agent") || undefined) });
});

ops.get("/runs/:id", async (c) => {
  const run = await runsDb.getRun(c.env.DB, tenant(c), c.req.param("id"));
  return run ? c.json({ run }) : c.json({ error: "Not found" }, 404);
});

ops.get("/runs/:id/transcript", async (c) => {
  const run = await runsDb.getRun(c.env.DB, tenant(c), c.req.param("id"));
  if (!run) return c.json({ error: "Not found" }, 404);
  return c.json({ messages: await runtime(c).getTranscript(run.agentId, run.sessionId) });
});

// ---------------- Install health (Setup page) ----------------

interface Check {
  id: string;
  label: string;
  ok: boolean;
  /** "warn" checks are optional features; the studio works without them. */
  level: "required" | "warn";
  detail: string;
  fix?: string;
}

ops.get("/setup/health", async (c) => {
  const checks: Check[] = [];

  let migrated = false;
  try {
    await c.env.DB.prepare("SELECT 1 FROM runs LIMIT 1").first();
    migrated = true;
  } catch {
    // table missing
  }
  checks.push({
    id: "db",
    label: "Database",
    ok: migrated,
    level: "required",
    detail: migrated ? "D1 is reachable and migrations are applied." : "The D1 database is missing tables.",
    fix: "pnpm db:migrate:remote (or db:migrate:local in dev)",
  });

  const health = await runtime(c).health();
  checks.push({
    id: "secrets-key",
    label: "Secrets encryption key",
    ok: health.secretsKey,
    level: "required",
    detail: health.secretsKey ? "SECRETS_KEY is set." : "SECRETS_KEY is missing, so API keys can't be stored.",
    fix: "Set it once and never change it: npx wrangler secret put SECRETS_KEY (any long random string, e.g. openssl rand -base64 32).",
  });
  checks.push({
    id: "admin-password",
    label: "Studio login",
    ok: !!c.env.ADMIN_PASSWORD,
    level: "warn",
    detail: c.env.ADMIN_PASSWORD
      ? "ADMIN_PASSWORD is set, so the studio asks for it."
      : "No ADMIN_PASSWORD: only localhost can open the studio.",
    fix: "npx wrangler secret put ADMIN_PASSWORD",
  });
  checks.push({
    id: "gateway",
    label: "AI Gateway",
    ok: !!health.gateway,
    level: "required",
    detail: `Model calls go through gateway "${health.gateway}". Logs and spend show up there.`,
  });

  if (migrated) {
    const [agents, triggers, lastCron] = await c.env.DB.batch([
      c.env.DB.prepare("SELECT COUNT(*) AS n FROM agents WHERE tenant_id = ? AND archived_at IS NULL").bind(tenant(c)),
      c.env.DB.prepare("SELECT kind, COUNT(*) AS n FROM triggers WHERE tenant_id = ? AND enabled = 1 GROUP BY kind").bind(tenant(c)),
      c.env.DB.prepare("SELECT MAX(started_at) AS at FROM runs WHERE tenant_id = ? AND source = 'cron'").bind(tenant(c)),
    ]);
    const nAgents = (agents!.results[0] as { n: number }).n;
    checks.push({
      id: "first-agent",
      label: "First agent",
      ok: nAgents > 0,
      level: "warn",
      detail: nAgents > 0 ? `${nAgents} agent${nAgents === 1 ? "" : "s"} set up.` : "No agents yet.",
      fix: "Create one from the Agents page.",
    });
    const kinds = Object.fromEntries((triggers!.results as { kind: string; n: number }[]).map((r) => [r.kind, r.n]));
    const at = (lastCron!.results[0] as { at: number | null }).at;
    if (kinds.cron) {
      checks.push({
        id: "scheduler",
        label: "Scheduler",
        ok: !!at && Date.now() - at < 26 * 3600_000,
        level: "warn",
        detail: at ? `Last scheduled run ${ago(at)}.` : "Schedules exist but none has run yet.",
        fix: "The Worker's cron (every minute) fires schedules. It only runs once deployed; in dev use Run now.",
      });
    }
    if (kinds.webhook) {
      checks.push({
        id: "webhooks",
        label: "Webhooks reachable",
        ok: true,
        level: "warn",
        detail: "Webhook URLs live under /hooks/* and skip the studio login. If Cloudflare Access protects this domain, add a Bypass policy for /hooks/*.",
      });
    }
    if (kinds.email) {
      checks.push({
        id: "email",
        label: "Email routing",
        ok: true,
        level: "warn",
        detail: "Route each trigger address to this Worker (agent-studio) in Email Routing (Dashboard → your domain → Email → Routing rules).",
      });
    }
  }

  return c.json({ checks, origin: new URL(c.req.url).origin });
});

/** Fires due schedules right now (the cron does this every minute once deployed). */
ops.post("/setup/tick", async (c) => c.json(await runtime(c).runDueTriggers()));

// ---------------- Export / import ----------------

ops.get("/agents/:id/export", async (c) => {
  const t = tenant(c);
  const agent = await db.getAgent(c.env.DB, t, c.req.param("id"));
  if (!agent) return c.json({ error: "Not found" }, 404);
  const config = agent.config;

  const tools = await dbTools.getToolsByIds(c.env.DB, t, config.toolIds);
  const connections = (await Promise.all(config.mcp.map((m) => dbTools.getConnection(c.env.DB, t, m.connectionId)))).filter(
    (x): x is NonNullable<typeof x> => !!x,
  );
  const triggers = await triggersDb.listTriggers(c.env.DB, t, agent.id);

  const secretsNeeded = new Set<string>();
  for (const tool of tools) referencedSecrets(tool.config).forEach((s) => secretsNeeded.add(s));
  for (const conn of connections) if (conn.secretName) secretsNeeded.add(conn.secretName);

  const bundle: AgentBundle = {
    format: BUNDLE_FORMAT,
    exportedAt: new Date().toISOString(),
    agent: { name: agent.name, slug: agent.slug, description: agent.description },
    config,
    tools: tools.map((tool) => ({ ref: tool.id, name: tool.name, description: tool.description, inputSchema: tool.inputSchema, config: tool.config })),
    connections: connections.map((conn) => ({
      ref: conn.id,
      name: conn.name,
      url: conn.url,
      authType: conn.authType,
      ...(conn.secretName ? { secretName: conn.secretName } : {}),
    })),
    triggers: triggers.map((tr) => ({ name: tr.name, kind: tr.kind, enabled: tr.enabled, config: tr.config }) as TriggerInput),
    secretsNeeded: [...secretsNeeded].sort(),
  };
  c.header("content-disposition", `attachment; filename="${agent.slug}.agent.json"`);
  return c.json(bundle);
});

ops.post("/agents/import", async (c) => {
  const p = await parse(c, AgentBundle);
  if (!p.success) return invalid(c, p.error);
  const b = p.data;
  const t = tenant(c);
  const notes: string[] = [];

  // Custom tools: reuse one with the same name, else create it.
  const existingTools = await dbTools.listTools(c.env.DB, t);
  const toolMap = new Map<string, string>();
  for (const tool of b.tools) {
    const { ref, ...input } = tool;
    const same = existingTools.find((x) => x.name === input.name);
    if (same) {
      toolMap.set(ref, same.id);
      notes.push(`Reused the existing custom tool "${input.name}".`);
    } else {
      toolMap.set(ref, await dbTools.upsertTool(c.env.DB, t, null, input));
      notes.push(`Added the custom tool "${input.name}".`);
    }
  }

  // Apps (MCP): reuse a connection with the same URL, else add it unconnected.
  const existingConns = await dbTools.listConnections(c.env.DB, t);
  const connMap = new Map<string, string>();
  for (const conn of b.connections) {
    const { ref, ...input } = conn;
    const same = existingConns.find((x) => x.url === input.url);
    if (same) {
      connMap.set(ref, same.id);
    } else {
      connMap.set(ref, await dbTools.createConnection(c.env.DB, t, input));
      notes.push(`Added the app "${input.name}". Open Apps and connect it before the agent can use it.`);
    }
  }

  const config = {
    ...b.config,
    toolIds: b.config.toolIds.map((ref) => toolMap.get(ref)).filter((x): x is string => !!x),
    mcp: b.config.mcp
      .map((m) => ({ ...m, connectionId: connMap.get(m.connectionId) ?? "" }))
      .filter((m) => m.connectionId),
  };

  let slug = (b.agent.slug ?? b.agent.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "agent";
  if (await db.slugExists(c.env.DB, t, slug)) slug = `${slug}-${crypto.randomUUID().slice(0, 6)}`;
  const agentId = await db.createAgent(c.env.DB, t, { name: b.agent.name, slug, description: b.agent.description, config });

  // Triggers come in switched off: webhooks get new tokens, email addresses may clash.
  for (const tr of b.triggers) {
    const input = { ...tr, enabled: false } as TriggerInput;
    if (input.kind === "email" && (await triggersDb.findEmailTrigger(c.env.DB, t, input.config.address))) {
      notes.push(`Skipped the email trigger "${tr.name}": ${input.config.address} is already used here.`);
      continue;
    }
    await triggersDb.createTrigger(c.env.DB, t, agentId, input);
    notes.push(`Added the ${tr.kind} trigger "${tr.name}" switched off. Review it, then turn it on.`);
  }

  const haveSecrets = new Set(
    ((await c.env.DB.prepare("SELECT name FROM secrets WHERE tenant_id = ?").bind(t).all<{ name: string }>()).results ?? []).map((r) => r.name),
  );
  const missing = b.secretsNeeded.filter((s) => !haveSecrets.has(s));
  if (missing.length) notes.push(`Set these secrets before running: ${missing.join(", ")}.`);

  const result: ImportResult = { agentId, notes };
  return c.json(result, 201);
});

// ---------------- Public webhook endpoint ----------------

/**
 * POST /hooks/:triggerId  with the token as "Authorization: Bearer whk_..." or ?token=whk_...
 * Body is passed to the prompt as {{body}} (and {{json.*}} when it is JSON).
 * Async triggers answer 202 { runId } at once; sync ones wait for the agent's reply.
 */
export const hooks = new Hono<AppEnv>();

hooks.post("/:id", async (c) => {
  const auth = c.req.header("authorization") ?? "";
  const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : (c.req.query("token") ?? c.req.header("x-webhook-token") ?? "");
  const trigger = await triggersDb.verifyWebhook(c.env.DB, tenant(c), c.req.param("id"), token);
  // Same answer for unknown id, wrong token or disabled trigger: no probing.
  if (!trigger) return c.json({ error: "Unauthorized" }, 401);

  const raw = (await c.req.text()).slice(0, 200_000);
  let json: unknown = undefined;
  if (raw && (c.req.header("content-type") ?? "").includes("json")) {
    try {
      json = JSON.parse(raw);
    } catch {
      return c.json({ error: "Body is not valid JSON" }, 400);
    }
  }
  const vars = {
    body: json ?? raw,
    json: json ?? {},
    query: Object.fromEntries(Object.entries(c.req.query()).filter(([k]) => k !== "token")),
  };
  const sync = (trigger.config as { mode?: string }).mode === "sync";
  const res = await runtime(c).runTrigger(trigger.id, vars, { wait: sync });
  if (!("runId" in res)) return c.json({ error: res.error }, 500);
  return c.json(res, sync ? 200 : 202);
});
