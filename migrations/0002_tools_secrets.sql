-- Phase 2: custom tools, MCP connections, knowledge files, encrypted secrets.

-- Secret values, AES-GCM encrypted with the SECRETS_KEY Worker secret.
-- Referenced from tool headers and MCP connections as {{secret.NAME}} / by name.
-- Values are write-only through the API: never returned to the browser.
DROP TABLE secrets_ref;
CREATE TABLE secrets (
  id          TEXT PRIMARY KEY,
  tenant_id   TEXT NOT NULL DEFAULT 'default',
  name        TEXT NOT NULL,
  ciphertext  TEXT NOT NULL,
  iv          TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE (tenant_id, name)
);

-- MCP connection state, mirrored from the McpConnection Durable Object.
ALTER TABLE connections ADD COLUMN status TEXT NOT NULL DEFAULT 'new'; -- new | authorizing | ready | failed
ALTER TABLE connections ADD COLUMN last_error TEXT;
ALTER TABLE connections ADD COLUMN tool_cache TEXT NOT NULL DEFAULT '[]'; -- JSON [{name, description}]

-- Knowledge files: original in R2, indexed copy in the agent's AI Search instance.
ALTER TABLE files ADD COLUMN search_item_id TEXT;
ALTER TABLE files ADD COLUMN error TEXT;
CREATE INDEX files_agent ON files (tenant_id, agent_id);
