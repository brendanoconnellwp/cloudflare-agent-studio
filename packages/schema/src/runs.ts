/**
 * Run history: one row per agent turn, written by the runtime, read by the studio.
 * Tenant-scoped like db.ts.
 */
import { findModel } from "./models";

export const RUN_SOURCES = ["playground", "cron", "webhook", "email", "queue"] as const;
export type RunSource = (typeof RUN_SOURCES)[number];

export const RUN_STATUSES = ["running", "completed", "waiting_approval", "error", "aborted"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export interface Run {
  id: string;
  agentId: string;
  agentName: string | null;
  versionId: string | null;
  version: number | null;
  sessionId: string;
  source: RunSource;
  triggerId: string | null;
  triggerName: string | null;
  status: RunStatus;
  input: string;
  output: string;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  steps: number;
  toolCalls: string[];
  error: string | null;
  startedAt: number;
  endedAt: number | null;
}

export interface RunStats {
  since: number;
  runs: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  /** Runs whose model has no catalog price, so cost is a lower bound. */
  unpriced: number;
  byDay: { day: string; runs: number; costUsd: number; errors: number }[];
  bySource: { source: RunSource; runs: number }[];
  byAgent: { agentId: string; agentName: string | null; runs: number; costUsd: number }[];
}

/** Text fields are capped so a chatty run can't bloat D1 rows. Full transcripts live in the session. */
export const RUN_TEXT_CAP = 4000;
export const capText = (s: string, n = RUN_TEXT_CAP) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** USD estimate from catalog prices; null when the model has no checked price. */
export function estimateCost(modelId: string | null, inputTokens: number, outputTokens: number): number | null {
  const m = modelId ? findModel(modelId) : undefined;
  if (!m || m.inputPerM === undefined || m.outputPerM === undefined) return null;
  return (inputTokens * m.inputPerM + outputTokens * m.outputPerM) / 1_000_000;
}

interface RunRow {
  id: string;
  agent_id: string;
  agent_name: string | null;
  version_id: string | null;
  version: number | null;
  session_id: string;
  source: string;
  trigger_id: string | null;
  trigger_name: string | null;
  status: string;
  input: string;
  output: string;
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number | null;
  steps: number;
  tool_calls: string;
  error: string | null;
  started_at: number;
  ended_at: number | null;
}

const RUN_SELECT = `
  SELECT r.*, a.name AS agent_name, t.name AS trigger_name
  FROM runs r
  LEFT JOIN agents a ON a.id = r.agent_id
  LEFT JOIN triggers t ON t.id = r.trigger_id`;

function toRun(r: RunRow): Run {
  return {
    id: r.id,
    agentId: r.agent_id,
    agentName: r.agent_name,
    versionId: r.version_id,
    version: r.version,
    sessionId: r.session_id,
    source: r.source as RunSource,
    triggerId: r.trigger_id,
    triggerName: r.trigger_name,
    status: r.status as RunStatus,
    input: r.input,
    output: r.output,
    model: r.model,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    costUsd: r.cost_usd,
    steps: r.steps,
    toolCalls: JSON.parse(r.tool_calls || "[]") as string[],
    error: r.error,
    startedAt: r.started_at,
    endedAt: r.ended_at,
  };
}

export async function startRun(
  db: D1Database,
  tenantId: string,
  run: {
    id: string;
    agentId: string;
    versionId: string;
    version: number;
    sessionId: string;
    source: RunSource;
    triggerId: string | null;
    input: string;
    model: string;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO runs (id, tenant_id, agent_id, version_id, version, session_id, source, trigger_id, status, input, model, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET status = 'running', ended_at = NULL, error = NULL`,
    )
    .bind(
      run.id,
      tenantId,
      run.agentId,
      run.versionId,
      run.version,
      run.sessionId,
      run.source,
      run.triggerId,
      capText(run.input),
      run.model,
      Date.now(),
    )
    .run();
}

/**
 * Records the end of one model loop. Usage is added, not replaced, because an
 * approval resumes the same run in a second loop.
 */
export async function finishRun(
  db: D1Database,
  tenantId: string,
  id: string,
  result: {
    status: RunStatus;
    output?: string;
    model?: string | null;
    inputTokens?: number;
    outputTokens?: number;
    steps?: number;
    toolCalls?: string[];
    error?: string | null;
  },
): Promise<void> {
  const row = await db
    .prepare(`SELECT input_tokens, output_tokens, model, output, steps, tool_calls FROM runs WHERE tenant_id = ? AND id = ?`)
    .bind(tenantId, id)
    .first<{ input_tokens: number; output_tokens: number; model: string | null; output: string; steps: number; tool_calls: string }>();
  if (!row) return;
  const inputTokens = row.input_tokens + (result.inputTokens ?? 0);
  const outputTokens = row.output_tokens + (result.outputTokens ?? 0);
  const model = result.model ?? row.model;
  const output = [row.output, result.output ?? ""].map((s) => s.trim()).filter(Boolean).join("\n\n");
  const toolCalls = [...(JSON.parse(row.tool_calls || "[]") as string[]), ...(result.toolCalls ?? [])];
  await db
    .prepare(
      `UPDATE runs SET status = ?, output = ?, model = ?, input_tokens = ?, output_tokens = ?, cost_usd = ?,
         steps = ?, tool_calls = ?, error = ?, ended_at = ?
       WHERE tenant_id = ? AND id = ?`,
    )
    .bind(
      result.status,
      capText(output),
      model,
      inputTokens,
      outputTokens,
      estimateCost(model, inputTokens, outputTokens),
      row.steps + (result.steps ?? 0),
      JSON.stringify(toolCalls.slice(0, 200)),
      result.error ? capText(result.error, 2000) : null,
      result.status === "running" || result.status === "waiting_approval" ? null : Date.now(),
      tenantId,
      id,
    )
    .run();
}

export interface RunFilter {
  agentId?: string;
  triggerId?: string;
  source?: RunSource;
  status?: RunStatus;
  /** Cursor: started_at of the last row of the previous page. */
  before?: number;
  limit?: number;
}

export async function listRuns(db: D1Database, tenantId: string, f: RunFilter = {}): Promise<Run[]> {
  const where = ["r.tenant_id = ?"];
  const binds: unknown[] = [tenantId];
  if (f.agentId) (where.push("r.agent_id = ?"), binds.push(f.agentId));
  if (f.triggerId) (where.push("r.trigger_id = ?"), binds.push(f.triggerId));
  if (f.source) (where.push("r.source = ?"), binds.push(f.source));
  if (f.status) (where.push("r.status = ?"), binds.push(f.status));
  if (f.before) (where.push("r.started_at < ?"), binds.push(f.before));
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const { results } = await db
    .prepare(`${RUN_SELECT} WHERE ${where.join(" AND ")} ORDER BY r.started_at DESC LIMIT ${limit}`)
    .bind(...binds)
    .all<RunRow>();
  return results.map(toRun);
}

export async function getRun(db: D1Database, tenantId: string, id: string): Promise<Run | null> {
  const r = await db.prepare(`${RUN_SELECT} WHERE r.tenant_id = ? AND r.id = ?`).bind(tenantId, id).first<RunRow>();
  return r ? toRun(r) : null;
}

export async function runStats(db: D1Database, tenantId: string, since: number, agentId?: string): Promise<RunStats> {
  const scope = agentId ? "AND agent_id = ?" : "";
  const b = agentId ? [tenantId, since, agentId] : [tenantId, since];
  const [totals, byDay, bySource, byAgent] = await db.batch([
    db
      .prepare(
        `SELECT COUNT(*) AS runs, SUM(status = 'error') AS errors, COALESCE(SUM(input_tokens), 0) AS input_tokens,
                COALESCE(SUM(output_tokens), 0) AS output_tokens, COALESCE(SUM(cost_usd), 0) AS cost_usd,
                SUM(cost_usd IS NULL AND (input_tokens + output_tokens) > 0) AS unpriced
         FROM runs WHERE tenant_id = ? AND started_at >= ? ${scope}`,
      )
      .bind(...b),
    db
      .prepare(
        `SELECT strftime('%Y-%m-%d', started_at / 1000, 'unixepoch') AS day, COUNT(*) AS runs,
                COALESCE(SUM(cost_usd), 0) AS cost_usd, SUM(status = 'error') AS errors
         FROM runs WHERE tenant_id = ? AND started_at >= ? ${scope} GROUP BY day ORDER BY day`,
      )
      .bind(...b),
    db
      .prepare(`SELECT source, COUNT(*) AS runs FROM runs WHERE tenant_id = ? AND started_at >= ? ${scope} GROUP BY source ORDER BY runs DESC`)
      .bind(...b),
    db
      .prepare(
        `SELECT r.agent_id, a.name AS agent_name, COUNT(*) AS runs, COALESCE(SUM(r.cost_usd), 0) AS cost_usd
         FROM runs r LEFT JOIN agents a ON a.id = r.agent_id
         WHERE r.tenant_id = ? AND r.started_at >= ? ${agentId ? "AND r.agent_id = ?" : ""}
         GROUP BY r.agent_id ORDER BY cost_usd DESC, runs DESC LIMIT 10`,
      )
      .bind(...b),
  ]);
  const t = (totals!.results[0] ?? {}) as Record<string, number | null>;
  return {
    since,
    runs: t.runs ?? 0,
    errors: t.errors ?? 0,
    inputTokens: t.input_tokens ?? 0,
    outputTokens: t.output_tokens ?? 0,
    costUsd: t.cost_usd ?? 0,
    unpriced: t.unpriced ?? 0,
    byDay: (byDay!.results as { day: string; runs: number; cost_usd: number; errors: number }[]).map((d) => ({
      day: d.day,
      runs: d.runs,
      costUsd: d.cost_usd,
      errors: d.errors ?? 0,
    })),
    bySource: (bySource!.results as { source: RunSource; runs: number }[]).map((s) => ({ source: s.source, runs: s.runs })),
    byAgent: (byAgent!.results as { agent_id: string; agent_name: string | null; runs: number; cost_usd: number }[]).map((a) => ({
      agentId: a.agent_id,
      agentName: a.agent_name,
      runs: a.runs,
      costUsd: a.cost_usd,
    })),
  };
}
