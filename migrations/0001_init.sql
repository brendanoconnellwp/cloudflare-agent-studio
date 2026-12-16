-- Agent Studio schema. Every table carries tenant_id so a hosted multi-tenant
-- mode later is a switch, not a rewrite. Single-tenant installs use 'default'.

-- An agent is identity only. Everything that changes behaviour lives in an
-- immutable, numbered agent_versions row.
CREATE TABLE agents (
  id                   TEXT PRIMARY KEY,
  tenant_id            TEXT NOT NULL DEFAULT 'default',
  slug                 TEXT NOT NULL,
  name                 TEXT NOT NULL,
  description          TEXT NOT NULL DEFAULT '',
  latest_version_id    TEXT,
  published_version_id TEXT,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL,
  archived_at          INTEGER,
  UNIQUE (tenant_id, slug)
);

CREATE TABLE agent_versions (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL DEFAULT 'default',
  agent_id   TEXT NOT NULL REFERENCES agents(id),
  version    INTEGER NOT NULL,
  config     TEXT NOT NULL, -- JSON, validated by AgentConfig in packages/schema
  note       TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE (agent_id, version)
);
CREATE INDEX agent_versions_agent ON agent_versions (tenant_id, agent_id, version DESC);

-- Phase 2+: declared now so tenant_id and naming are settled up front.
CREATE TABLE tools (
  id           TEXT PRIMARY KEY,
  tenant_id    TEXT NOT NULL DEFAULT 'default',
  kind         TEXT NOT NULL,          -- builtin | http | service
  name         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  input_schema TEXT NOT NULL DEFAULT '{}', -- JSON Schema
  config       TEXT NOT NULL DEFAULT '{}', -- JSON (url, method, headers, binding...)
  requires_approval INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (tenant_id, name)
);

CREATE TABLE connections (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL DEFAULT 'default',
  kind        TEXT NOT NULL DEFAULT 'mcp',
  name        TEXT NOT NULL,
  url         TEXT NOT NULL,
  auth_type   TEXT NOT NULL DEFAULT 'none', -- none | bearer | oauth
  secret_ref  TEXT,                         -- name in secrets_ref, never the value
  enabled_tools TEXT NOT NULL DEFAULT '[]', -- JSON string[]; empty = all
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE triggers (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL DEFAULT 'default',
  agent_id    TEXT NOT NULL REFERENCES agents(id),
  kind        TEXT NOT NULL,          -- cron | webhook | email | queue | widget
  config      TEXT NOT NULL DEFAULT '{}',
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE files (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL DEFAULT 'default',
  agent_id    TEXT REFERENCES agents(id),
  r2_key      TEXT NOT NULL,
  filename    TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes  INTEGER NOT NULL,
  status      TEXT NOT NULL DEFAULT 'uploaded', -- uploaded | indexed | failed
  created_at  INTEGER NOT NULL
);

-- Pointers to secrets held in Secrets Store / Worker secrets. Never values.
CREATE TABLE secrets_ref (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL DEFAULT 'default',
  name        TEXT NOT NULL,
  store       TEXT NOT NULL DEFAULT 'secrets_store',
  store_key   TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  UNIQUE (tenant_id, name)
);
