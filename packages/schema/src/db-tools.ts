/** D1 access for custom tools, MCP connections and knowledge files. Tenant-scoped like db.ts. */
import { HttpToolConfig, JsonSchemaObject, type Connection, type CustomTool, type KnowledgeFile, type ToolInput } from "./tools";

// ---- Custom tools ----

interface ToolRow {
  id: string;
  kind: string;
  name: string;
  description: string;
  input_schema: string;
  config: string;
  created_at: number;
  updated_at: number;
}

function toTool(r: ToolRow): CustomTool {
  return {
    id: r.id,
    kind: "http",
    name: r.name,
    description: r.description,
    inputSchema: JsonSchemaObject.parse(JSON.parse(r.input_schema)),
    config: HttpToolConfig.parse(JSON.parse(r.config)),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const TOOL_COLS = `id, kind, name, description, input_schema, config, created_at, updated_at`;

export async function listTools(db: D1Database, tenantId: string): Promise<CustomTool[]> {
  const { results } = await db
    .prepare(`SELECT ${TOOL_COLS} FROM tools WHERE tenant_id = ? ORDER BY name`)
    .bind(tenantId)
    .all<ToolRow>();
  return results.map(toTool);
}

export async function getToolsByIds(db: D1Database, tenantId: string, ids: string[]): Promise<CustomTool[]> {
  if (ids.length === 0) return [];
  const { results } = await db
    .prepare(`SELECT ${TOOL_COLS} FROM tools WHERE tenant_id = ? AND id IN (${ids.map(() => "?").join(",")})`)
    .bind(tenantId, ...ids)
    .all<ToolRow>();
  return results.map(toTool);
}

export async function getTool(db: D1Database, tenantId: string, id: string): Promise<CustomTool | null> {
  const r = await db.prepare(`SELECT ${TOOL_COLS} FROM tools WHERE tenant_id = ? AND id = ?`).bind(tenantId, id).first<ToolRow>();
  return r ? toTool(r) : null;
}

export async function upsertTool(db: D1Database, tenantId: string, id: string | null, input: ToolInput): Promise<string> {
  const now = Date.now();
  if (id) {
    const res = await db
      .prepare(
        `UPDATE tools SET name = ?, description = ?, input_schema = ?, config = ?, updated_at = ?
         WHERE tenant_id = ? AND id = ?`,
      )
      .bind(input.name, input.description, JSON.stringify(input.inputSchema), JSON.stringify(input.config), now, tenantId, id)
      .run();
    if (res.meta.changes === 0) throw new Error("Tool not found");
    return id;
  }
  const newId = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO tools (id, tenant_id, kind, name, description, input_schema, config, created_at, updated_at)
       VALUES (?, ?, 'http', ?, ?, ?, ?, ?, ?)`,
    )
    .bind(newId, tenantId, input.name, input.description, JSON.stringify(input.inputSchema), JSON.stringify(input.config), now, now)
    .run();
  return newId;
}

export async function deleteTool(db: D1Database, tenantId: string, id: string): Promise<boolean> {
  const res = await db.prepare(`DELETE FROM tools WHERE tenant_id = ? AND id = ?`).bind(tenantId, id).run();
  return res.meta.changes > 0;
}

// ---- MCP connections ----

interface ConnectionRow {
  id: string;
  name: string;
  url: string;
  auth_type: Connection["authType"];
  secret_ref: string | null;
  status: Connection["status"];
  last_error: string | null;
  tool_cache: string;
  updated_at: number;
}

const CONN_COLS = `id, name, url, auth_type, secret_ref, status, last_error, tool_cache, updated_at`;

function toConnection(r: ConnectionRow): Connection {
  return {
    id: r.id,
    name: r.name,
    url: r.url,
    authType: r.auth_type,
    secretName: r.secret_ref,
    status: r.status,
    lastError: r.last_error,
    tools: JSON.parse(r.tool_cache),
    updatedAt: r.updated_at,
  };
}

export async function listConnections(db: D1Database, tenantId: string): Promise<Connection[]> {
  const { results } = await db
    .prepare(`SELECT ${CONN_COLS} FROM connections WHERE tenant_id = ? ORDER BY name`)
    .bind(tenantId)
    .all<ConnectionRow>();
  return results.map(toConnection);
}

export async function getConnection(db: D1Database, tenantId: string, id: string): Promise<Connection | null> {
  const r = await db
    .prepare(`SELECT ${CONN_COLS} FROM connections WHERE tenant_id = ? AND id = ?`)
    .bind(tenantId, id)
    .first<ConnectionRow>();
  return r ? toConnection(r) : null;
}

export async function createConnection(
  db: D1Database,
  tenantId: string,
  input: { name: string; url: string; authType: Connection["authType"]; secretName?: string },
): Promise<string> {
  const id = crypto.randomUUID();
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO connections (id, tenant_id, kind, name, url, auth_type, secret_ref, created_at, updated_at)
       VALUES (?, ?, 'mcp', ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, tenantId, input.name, input.url, input.authType, input.secretName ?? null, now, now)
    .run();
  return id;
}

export async function setConnectionStatus(
  db: D1Database,
  tenantId: string,
  id: string,
  patch: { status: Connection["status"]; lastError?: string | null; tools?: Connection["tools"] },
): Promise<void> {
  await db
    .prepare(
      `UPDATE connections SET status = ?, last_error = ?, tool_cache = COALESCE(?, tool_cache), updated_at = ?
       WHERE tenant_id = ? AND id = ?`,
    )
    .bind(patch.status, patch.lastError ?? null, patch.tools ? JSON.stringify(patch.tools) : null, Date.now(), tenantId, id)
    .run();
}

export async function deleteConnection(db: D1Database, tenantId: string, id: string): Promise<boolean> {
  const res = await db.prepare(`DELETE FROM connections WHERE tenant_id = ? AND id = ?`).bind(tenantId, id).run();
  return res.meta.changes > 0;
}

// ---- Knowledge files ----

interface FileRow {
  id: string;
  agent_id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  status: KnowledgeFile["status"];
  error: string | null;
  search_item_id: string | null;
  created_at: number;
}

const FILE_COLS = `id, agent_id, filename, content_type, size_bytes, status, error, search_item_id, created_at`;

function toFile(r: FileRow): KnowledgeFile {
  return {
    id: r.id,
    agentId: r.agent_id,
    filename: r.filename,
    contentType: r.content_type,
    sizeBytes: r.size_bytes,
    status: r.status,
    error: r.error,
    createdAt: r.created_at,
  };
}

export async function listFiles(db: D1Database, tenantId: string, agentId: string): Promise<KnowledgeFile[]> {
  const { results } = await db
    .prepare(`SELECT ${FILE_COLS} FROM files WHERE tenant_id = ? AND agent_id = ? ORDER BY created_at DESC`)
    .bind(tenantId, agentId)
    .all<FileRow>();
  return results.map(toFile);
}

export async function insertFile(
  db: D1Database,
  tenantId: string,
  f: { agentId: string; filename: string; contentType: string; sizeBytes: number; searchItemId: string | null; status: KnowledgeFile["status"]; error: string | null },
): Promise<string> {
  const id = crypto.randomUUID();
  await db
    .prepare(
      `INSERT INTO files (id, tenant_id, agent_id, r2_key, filename, content_type, size_bytes, status, error, search_item_id, created_at)
       VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, tenantId, f.agentId, f.filename, f.contentType, f.sizeBytes, f.status, f.error, f.searchItemId, Date.now())
    .run();
  return id;
}

export async function getFileItemId(db: D1Database, tenantId: string, agentId: string, fileId: string): Promise<{ itemId: string | null } | null> {
  const r = await db
    .prepare(`SELECT search_item_id FROM files WHERE tenant_id = ? AND agent_id = ? AND id = ?`)
    .bind(tenantId, agentId, fileId)
    .first<{ search_item_id: string | null }>();
  return r ? { itemId: r.search_item_id } : null;
}

export async function deleteFile(db: D1Database, tenantId: string, agentId: string, fileId: string): Promise<void> {
  await db.prepare(`DELETE FROM files WHERE tenant_id = ? AND agent_id = ? AND id = ?`).bind(tenantId, agentId, fileId).run();
}

export async function countIndexedFiles(db: D1Database, tenantId: string, agentId: string): Promise<number> {
  const r = await db
    .prepare(`SELECT COUNT(*) AS n FROM files WHERE tenant_id = ? AND agent_id = ? AND status = 'indexed'`)
    .bind(tenantId, agentId)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

/** One AI Search instance per agent, inside the install's namespace. */
export function knowledgeInstanceName(agentId: string): string {
  return `agent-${agentId}`;
}

/** Files still being indexed, with their AI Search item ids, so their status can be refreshed. */
export async function pendingFiles(db: D1Database, tenantId: string, agentId: string): Promise<{ id: string; itemId: string }[]> {
  const { results } = await db
    .prepare(`SELECT id, search_item_id FROM files WHERE tenant_id = ? AND agent_id = ? AND status = 'uploaded' AND search_item_id IS NOT NULL`)
    .bind(tenantId, agentId)
    .all<{ id: string; search_item_id: string }>();
  return results.map((r) => ({ id: r.id, itemId: r.search_item_id }));
}

export async function setFileStatus(db: D1Database, tenantId: string, fileId: string, status: KnowledgeFile["status"], error: string | null): Promise<void> {
  await db.prepare(`UPDATE files SET status = ?, error = ? WHERE tenant_id = ? AND id = ?`).bind(status, error, tenantId, fileId).run();
}
