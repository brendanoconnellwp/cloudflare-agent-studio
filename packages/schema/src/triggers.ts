/**
 * Triggers start agent turns without a person in the playground: on a schedule,
 * from a webhook, from inbound email, or from a queue message. Each run goes
 * through the same ConfigAgent session and lands in run history.
 */
import { parseCronExpression } from "cron-schedule";
import { z } from "zod";

export const TRIGGER_KINDS = ["cron", "webhook", "email", "queue"] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];

// ---- Schedules ----

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function isValidCron(expr: string): boolean {
  try {
    parseCronExpression(expr.trim());
    return expr.trim().split(/\s+/).length === 5;
  } catch {
    return false;
  }
}

/** Milliseconds to add to a UTC instant to get the wall-clock time in `tz`. */
function tzOffsetMs(at: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(at));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const wall = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return wall - Math.floor(at / 1000) * 1000;
}

/**
 * Next fire time (epoch ms, strictly after `from`) for a 5-field cron
 * expression evaluated in `tz`. cron-schedule works in the process's local
 * time, which is UTC in Workers, so we shift into the zone's wall clock and back.
 */
export function nextCronRun(expr: string, tz: string, from = Date.now()): number {
  const cron = parseCronExpression(expr.trim());
  const off = tzOffsetMs(from, tz);
  const wall = cron.getNextDate(new Date(from + off)).getTime();
  let utc = wall - off;
  const off2 = tzOffsetMs(utc, tz);
  if (off2 !== off) utc = wall - off2; // crossed a DST change
  return utc;
}

// ---- Config per kind ----

export const SessionMode = z.enum(["new", "continue"]).default("new");

export const CronConfig = z.object({
  schedule: z.string().trim().refine(isValidCron, "Use 5 fields: minute hour day-of-month month day-of-week"),
  timezone: z.string().trim().default("UTC").refine(isValidTimezone, "Unknown time zone"),
  prompt: z.string().trim().min(1, "Tell the agent what to do").max(20_000),
  sessionMode: SessionMode,
});

export const WebhookConfig = z.object({
  prompt: z.string().max(20_000).default("A webhook was received.\n\n{{body}}"),
  /** async: reply 202 with the run id at once. sync: wait and return the agent's answer. */
  mode: z.enum(["async", "sync"]).default("async"),
  sessionMode: SessionMode,
});

export const EmailConfig = z.object({
  address: z.string().trim().toLowerCase().email("Use a full address, like support@yourdomain.com"),
  prompt: z.string().max(20_000).default("New email from {{from}}\nSubject: {{subject}}\n\n{{text}}"),
  /** Send the agent's final answer back to the sender. */
  reply: z.boolean().default(true),
  /** per_sender keeps one conversation per sender address, so follow-ups have context. */
  sessionMode: z.enum(["new", "continue", "per_sender"]).default("per_sender"),
});

export const QueueConfig = z.object({
  prompt: z.string().max(20_000).default("A task arrived on the queue.\n\n{{body}}"),
  sessionMode: SessionMode,
});

const base = { name: z.string().trim().min(1).max(120), enabled: z.boolean().default(true) };

export const TriggerInput = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("cron"), config: CronConfig }),
  z.object({ ...base, kind: z.literal("webhook"), config: WebhookConfig }),
  z.object({ ...base, kind: z.literal("email"), config: EmailConfig }),
  z.object({ ...base, kind: z.literal("queue"), config: QueueConfig }),
]);
export type TriggerInput = z.infer<typeof TriggerInput>;

export type TriggerConfig =
  | z.infer<typeof CronConfig>
  | z.infer<typeof WebhookConfig>
  | z.infer<typeof EmailConfig>
  | z.infer<typeof QueueConfig>;

export interface Trigger {
  id: string;
  agentId: string;
  name: string;
  kind: TriggerKind;
  config: TriggerConfig;
  enabled: boolean;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastStatus: string | null;
  lastError: string | null;
  hasSecret: boolean;
  createdAt: number;
  updatedAt: number;
}

/** What the studio gets back on create / rotate: the webhook token, shown once. */
export interface TriggerWithToken {
  trigger: Trigger;
  token?: string;
}

/** Result of firing a trigger (webhook response body, "Run now" result). */
export interface TriggerRunResult {
  runId: string;
  sessionId: string;
  status: "queued" | "completed" | "waiting_approval" | "error" | "aborted" | "skipped";
  output?: string;
  error?: string;
}

// ---- Prompt templating ----

const VAR = /\{\{\s*([A-Za-z0-9_.\-]+)\s*\}\}/g;

function getPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
}

/**
 * {{body}}, {{json.field.sub}}, {{from}}, {{subject}}, {{text}}, {{now}} ...
 * Objects render as pretty JSON. Single pass: inserted values are never re-expanded.
 */
export function renderPrompt(template: string, vars: Record<string, unknown>): string {
  return template.replace(VAR, (_m, path: string) => {
    const v = getPath(vars, path);
    if (v === undefined || v === null) return "";
    return typeof v === "string" ? v : JSON.stringify(v, null, 2);
  });
}

// ---- Sessions ----

async function shortHash(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].slice(0, 6).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Which chat session a trigger run goes into. */
export async function triggerSessionId(t: Pick<Trigger, "id" | "kind" | "config">, key?: string): Promise<string> {
  const mode = (t.config as { sessionMode?: string }).sessionMode ?? "new";
  const short = t.id.slice(0, 8);
  if (mode === "continue") return `${t.kind}-${short}`;
  if (mode === "per_sender" && key) return `${t.kind}-${short}-${await shortHash(key.toLowerCase())}`;
  return `${t.kind}-${short}-${Date.now().toString(36)}${crypto.randomUUID().slice(0, 4)}`;
}

// ---- Webhook tokens ----

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function newWebhookToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return `whk_${btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---- D1 ----

interface TriggerRow {
  id: string;
  agent_id: string;
  name: string;
  kind: string;
  config: string;
  enabled: number;
  secret_hash: string | null;
  next_run_at: number | null;
  last_run_at: number | null;
  last_status: string | null;
  last_error: string | null;
  created_at: number;
  updated_at: number;
}

const COLS = `id, agent_id, name, kind, config, enabled, secret_hash, next_run_at, last_run_at, last_status, last_error, created_at, updated_at`;

function toTrigger(r: TriggerRow): Trigger {
  return {
    id: r.id,
    agentId: r.agent_id,
    name: r.name,
    kind: r.kind as TriggerKind,
    config: JSON.parse(r.config) as TriggerConfig,
    enabled: r.enabled === 1,
    nextRunAt: r.next_run_at,
    lastRunAt: r.last_run_at,
    lastStatus: r.last_status,
    lastError: r.last_error,
    hasSecret: !!r.secret_hash,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function nextRunFor(input: TriggerInput): number | null {
  if (input.kind !== "cron" || !input.enabled) return null;
  return nextCronRun(input.config.schedule, input.config.timezone);
}

export async function listTriggers(db: D1Database, tenantId: string, agentId?: string): Promise<Trigger[]> {
  const { results } = await db
    .prepare(`SELECT ${COLS} FROM triggers WHERE tenant_id = ? ${agentId ? "AND agent_id = ?" : ""} ORDER BY created_at`)
    .bind(...(agentId ? [tenantId, agentId] : [tenantId]))
    .all<TriggerRow>();
  return results.map(toTrigger);
}

export async function getTrigger(db: D1Database, tenantId: string, id: string): Promise<Trigger | null> {
  const r = await db.prepare(`SELECT ${COLS} FROM triggers WHERE tenant_id = ? AND id = ?`).bind(tenantId, id).first<TriggerRow>();
  return r ? toTrigger(r) : null;
}

export async function createTrigger(db: D1Database, tenantId: string, agentId: string, input: TriggerInput): Promise<TriggerWithToken> {
  const id = crypto.randomUUID();
  const now = Date.now();
  const token = input.kind === "webhook" ? newWebhookToken() : undefined;
  await db
    .prepare(
      `INSERT INTO triggers (id, tenant_id, agent_id, name, kind, config, enabled, secret_hash, next_run_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      tenantId,
      agentId,
      input.name,
      input.kind,
      JSON.stringify(input.config),
      input.enabled ? 1 : 0,
      token ? await sha256Hex(token) : null,
      nextRunFor(input),
      now,
      now,
    )
    .run();
  return { trigger: (await getTrigger(db, tenantId, id))!, token };
}

/** Kind can't change: a webhook's token and URL belong to it. */
export async function updateTrigger(db: D1Database, tenantId: string, id: string, input: TriggerInput): Promise<Trigger | null> {
  const res = await db
    .prepare(
      `UPDATE triggers SET name = ?, config = ?, enabled = ?, next_run_at = ?, updated_at = ?
       WHERE tenant_id = ? AND id = ? AND kind = ?`,
    )
    .bind(input.name, JSON.stringify(input.config), input.enabled ? 1 : 0, nextRunFor(input), Date.now(), tenantId, id, input.kind)
    .run();
  return res.meta.changes > 0 ? getTrigger(db, tenantId, id) : null;
}

export async function deleteTrigger(db: D1Database, tenantId: string, id: string): Promise<boolean> {
  const res = await db.prepare(`DELETE FROM triggers WHERE tenant_id = ? AND id = ?`).bind(tenantId, id).run();
  return res.meta.changes > 0;
}

export async function rotateWebhookToken(db: D1Database, tenantId: string, id: string): Promise<string | null> {
  const token = newWebhookToken();
  const res = await db
    .prepare(`UPDATE triggers SET secret_hash = ?, updated_at = ? WHERE tenant_id = ? AND id = ? AND kind = 'webhook'`)
    .bind(await sha256Hex(token), Date.now(), tenantId, id)
    .run();
  return res.meta.changes > 0 ? token : null;
}

/** Looks up an enabled webhook trigger and checks its token. Null on any mismatch. */
export async function verifyWebhook(db: D1Database, tenantId: string, id: string, token: string): Promise<Trigger | null> {
  const r = await db
    .prepare(`SELECT ${COLS} FROM triggers WHERE tenant_id = ? AND id = ? AND kind = 'webhook' AND enabled = 1`)
    .bind(tenantId, id)
    .first<TriggerRow>();
  if (!r?.secret_hash || !token) return null;
  return timingSafeEqualHex(await sha256Hex(token), r.secret_hash) ? toTrigger(r) : null;
}

export async function findEmailTrigger(db: D1Database, tenantId: string, address: string): Promise<Trigger | null> {
  const r = await db
    .prepare(
      `SELECT ${COLS} FROM triggers WHERE tenant_id = ? AND kind = 'email' AND enabled = 1
         AND lower(json_extract(config, '$.address')) = ? LIMIT 1`,
    )
    .bind(tenantId, address.toLowerCase())
    .first<TriggerRow>();
  return r ? toTrigger(r) : null;
}

/** Enabled cron triggers whose next run is due, on agents that still exist. */
export async function dueCronTriggers(db: D1Database, tenantId: string, now = Date.now()): Promise<Trigger[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLS.split(", ").map((c) => `t.${c}`).join(", ")} FROM triggers t
       JOIN agents a ON a.id = t.agent_id AND a.archived_at IS NULL
       WHERE t.tenant_id = ? AND t.kind = 'cron' AND t.enabled = 1 AND t.next_run_at IS NOT NULL AND t.next_run_at <= ?
       ORDER BY t.next_run_at LIMIT 50`,
    )
    .bind(tenantId, now)
    .all<TriggerRow>();
  return results.map(toTrigger);
}

/**
 * Moves a due cron trigger to its next slot. Only one caller wins (compare-and-set
 * on next_run_at), so overlapping scheduler ticks never double-fire a run.
 */
export async function claimCronRun(db: D1Database, tenantId: string, t: Trigger): Promise<boolean> {
  const cfg = t.config as z.infer<typeof CronConfig>;
  const next = nextCronRun(cfg.schedule, cfg.timezone, Math.max(Date.now(), t.nextRunAt ?? 0));
  const res = await db
    .prepare(`UPDATE triggers SET next_run_at = ? WHERE tenant_id = ? AND id = ? AND next_run_at = ?`)
    .bind(next, tenantId, t.id, t.nextRunAt)
    .run();
  return res.meta.changes > 0;
}

export async function recordTriggerResult(
  db: D1Database,
  tenantId: string,
  id: string,
  status: string,
  error?: string | null,
): Promise<void> {
  await db
    .prepare(`UPDATE triggers SET last_run_at = ?, last_status = ?, last_error = ? WHERE tenant_id = ? AND id = ?`)
    .bind(Date.now(), status, error ? error.slice(0, 1000) : null, tenantId, id)
    .run();
}
