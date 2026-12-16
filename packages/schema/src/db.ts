/**
 * D1 access shared by the studio (writes) and runtime (reads).
 * Every query takes tenantId explicitly; there is no un-scoped query here.
 */
import { AgentConfig, type AgentDetail, type AgentSummary, type AgentVersion } from "./config";

interface AgentRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  latest_version_id: string | null;
  published_version_id: string | null;
  updated_at: number;
  latest_version: number | null;
  published_version: number | null;
  latest_config: string | null;
}

interface VersionRow {
  id: string;
  agent_id: string;
  version: number;
  config: string;
  note: string;
  created_at: number;
}

const AGENT_SELECT = `
  SELECT a.id, a.slug, a.name, a.description, a.latest_version_id, a.published_version_id,
         a.updated_at, lv.version AS latest_version, pv.version AS published_version,
         lv.config AS latest_config
  FROM agents a
  LEFT JOIN agent_versions lv ON lv.id = a.latest_version_id
  LEFT JOIN agent_versions pv ON pv.id = a.published_version_id`;

function parseConfig(json: string | null): AgentConfig {
  return AgentConfig.parse(json ? JSON.parse(json) : {});
}

function toSummary(r: AgentRow): AgentSummary {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    description: r.description,
    latestVersionId: r.latest_version_id,
    publishedVersionId: r.published_version_id,
    latestVersion: r.latest_version,
    publishedVersion: r.published_version,
    model: r.latest_config ? (JSON.parse(r.latest_config).model ?? null) : null,
    updatedAt: r.updated_at,
  };
}

function toVersion(r: VersionRow): AgentVersion {
  return {
    id: r.id,
    agentId: r.agent_id,
    version: r.version,
    config: parseConfig(r.config),
    note: r.note,
    createdAt: r.created_at,
  };
}

export async function listAgents(db: D1Database, tenantId: string): Promise<AgentSummary[]> {
  const { results } = await db
    .prepare(`${AGENT_SELECT} WHERE a.tenant_id = ? AND a.archived_at IS NULL ORDER BY a.updated_at DESC`)
    .bind(tenantId)
    .all<AgentRow>();
  return results.map(toSummary);
}

export async function getAgent(db: D1Database, tenantId: string, agentId: string): Promise<AgentDetail | null> {
  const row = await db
    .prepare(`${AGENT_SELECT} WHERE a.tenant_id = ? AND a.id = ? AND a.archived_at IS NULL`)
    .bind(tenantId, agentId)
    .first<AgentRow>();
  if (!row) return null;
  const { results } = await db
    .prepare(
      `SELECT id, agent_id, version, note, created_at FROM agent_versions
       WHERE tenant_id = ? AND agent_id = ? ORDER BY version DESC LIMIT 100`,
    )
    .bind(tenantId, agentId)
    .all<Omit<VersionRow, "config">>();
  return {
    ...toSummary(row),
    config: parseConfig(row.latest_config),
    versions: results.map((v) => ({
      id: v.id,
      agentId: v.agent_id,
      version: v.version,
      note: v.note,
      createdAt: v.created_at,
    })),
  };
}

export async function getVersion(
  db: D1Database,
  tenantId: string,
  agentId: string,
  versionId: string,
): Promise<AgentVersion | null> {
  const row = await db
    .prepare(
      `SELECT id, agent_id, version, config, note, created_at FROM agent_versions
       WHERE tenant_id = ? AND agent_id = ? AND id = ?`,
    )
    .bind(tenantId, agentId, versionId)
    .first<VersionRow>();
  return row ? toVersion(row) : null;
}

/** Version a new session should run when the caller doesn't ask for one: published, else latest. */
export async function getDefaultVersion(
  db: D1Database,
  tenantId: string,
  agentId: string,
): Promise<AgentVersion | null> {
  const row = await db
    .prepare(
      `SELECT v.id, v.agent_id, v.version, v.config, v.note, v.created_at
       FROM agents a JOIN agent_versions v ON v.id = COALESCE(a.published_version_id, a.latest_version_id)
       WHERE a.tenant_id = ? AND a.id = ? AND a.archived_at IS NULL`,
    )
    .bind(tenantId, agentId)
    .first<VersionRow>();
  return row ? toVersion(row) : null;
}

export async function createAgent(
  db: D1Database,
  tenantId: string,
  input: { name: string; slug: string; description: string; config: AgentConfig },
): Promise<string> {
  const now = Date.now();
  const agentId = crypto.randomUUID();
  const versionId = crypto.randomUUID();
  await db.batch([
    db
      .prepare(
        `INSERT INTO agents (id, tenant_id, slug, name, description, latest_version_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(agentId, tenantId, input.slug, input.name, input.description, versionId, now, now),
    db
      .prepare(
        `INSERT INTO agent_versions (id, tenant_id, agent_id, version, config, note, created_at)
         VALUES (?, ?, ?, 1, ?, 'Created', ?)`,
      )
      .bind(versionId, tenantId, agentId, JSON.stringify(input.config), now),
  ]);
  return agentId;
}

export async function updateAgent(
  db: D1Database,
  tenantId: string,
  agentId: string,
  patch: { name?: string; description?: string },
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE agents SET name = COALESCE(?, name), description = COALESCE(?, description), updated_at = ?
       WHERE tenant_id = ? AND id = ? AND archived_at IS NULL`,
    )
    .bind(patch.name ?? null, patch.description ?? null, Date.now(), tenantId, agentId)
    .run();
  return res.meta.changes > 0;
}

/**
 * Save a config as the next version. Returns the existing latest version
 * unchanged if the config is identical, so repeated saves don't pile up.
 */
export async function saveVersion(
  db: D1Database,
  tenantId: string,
  agentId: string,
  config: AgentConfig,
  note: string,
): Promise<{ id: string; version: number; created: boolean } | null> {
  const latest = await db
    .prepare(
      `SELECT v.id, v.version, v.config FROM agents a
       JOIN agent_versions v ON v.id = a.latest_version_id
       WHERE a.tenant_id = ? AND a.id = ? AND a.archived_at IS NULL`,
    )
    .bind(tenantId, agentId)
    .first<{ id: string; version: number; config: string }>();
  if (!latest) return null;

  const json = JSON.stringify(config);
  if (JSON.stringify(parseConfig(latest.config)) === json) {
    return { id: latest.id, version: latest.version, created: false };
  }

  const now = Date.now();
  const id = crypto.randomUUID();
  const version = latest.version + 1;
  // UNIQUE(agent_id, version) makes a concurrent save fail rather than fork history.
  await db.batch([
    db
      .prepare(
        `INSERT INTO agent_versions (id, tenant_id, agent_id, version, config, note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id, tenantId, agentId, version, json, note, now),
    db
      .prepare(`UPDATE agents SET latest_version_id = ?, updated_at = ? WHERE tenant_id = ? AND id = ?`)
      .bind(id, now, tenantId, agentId),
  ]);
  return { id, version, created: true };
}

export async function publishVersion(
  db: D1Database,
  tenantId: string,
  agentId: string,
  versionId: string,
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE agents SET published_version_id = ?, updated_at = ?
       WHERE tenant_id = ? AND id = ? AND archived_at IS NULL
         AND EXISTS (SELECT 1 FROM agent_versions WHERE id = ? AND agent_id = ? AND tenant_id = ?)`,
    )
    .bind(versionId, Date.now(), tenantId, agentId, versionId, agentId, tenantId)
    .run();
  return res.meta.changes > 0;
}

export async function archiveAgent(db: D1Database, tenantId: string, agentId: string): Promise<boolean> {
  const now = Date.now();
  // Free the slug so it can be reused.
  const res = await db
    .prepare(
      `UPDATE agents SET archived_at = ?, updated_at = ?, slug = slug || '--archived-' || ?
       WHERE tenant_id = ? AND id = ? AND archived_at IS NULL`,
    )
    .bind(now, now, now, tenantId, agentId)
    .run();
  return res.meta.changes > 0;
}

export async function slugExists(db: D1Database, tenantId: string, slug: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS x FROM agents WHERE tenant_id = ? AND slug = ?`)
    .bind(tenantId, slug)
    .first();
  return row !== null;
}
