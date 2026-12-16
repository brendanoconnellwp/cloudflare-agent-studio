-- Phase 3: run history, triggers.

-- One row per agent turn, whatever started it (playground, cron, webhook, email, queue).
-- Tokens come from the model response; cost is estimated from the model catalog prices.
CREATE TABLE runs (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL DEFAULT 'default',
  agent_id      TEXT NOT NULL,
  version_id    TEXT,
  version       INTEGER,
  session_id    TEXT NOT NULL,
  source        TEXT NOT NULL,          -- playground | cron | webhook | email | queue
  trigger_id    TEXT,
  status        TEXT NOT NULL,          -- running | completed | waiting_approval | error | aborted
  input         TEXT NOT NULL DEFAULT '',
  output        TEXT NOT NULL DEFAULT '',
  model         TEXT,
  input_tokens  INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd      REAL,                   -- NULL when the model has no catalog price
  steps         INTEGER NOT NULL DEFAULT 0,
  tool_calls    TEXT NOT NULL DEFAULT '[]', -- JSON string[] of tool names, in call order
  error         TEXT,
  started_at    INTEGER NOT NULL,
  ended_at      INTEGER
);
CREATE INDEX runs_started ON runs (tenant_id, started_at DESC);
CREATE INDEX runs_agent ON runs (tenant_id, agent_id, started_at DESC);
CREATE INDEX runs_trigger ON runs (tenant_id, trigger_id, started_at DESC);

-- Triggers table was declared in 0001; add what the scheduler and webhooks need.
ALTER TABLE triggers ADD COLUMN name TEXT NOT NULL DEFAULT '';
ALTER TABLE triggers ADD COLUMN secret_hash TEXT;      -- webhook token, SHA-256 hex (token shown once)
ALTER TABLE triggers ADD COLUMN next_run_at INTEGER;   -- cron only
ALTER TABLE triggers ADD COLUMN last_run_at INTEGER;
ALTER TABLE triggers ADD COLUMN last_status TEXT;
ALTER TABLE triggers ADD COLUMN last_error TEXT;
CREATE INDEX triggers_agent ON triggers (tenant_id, agent_id);
CREATE INDEX triggers_due ON triggers (kind, enabled, next_run_at);
