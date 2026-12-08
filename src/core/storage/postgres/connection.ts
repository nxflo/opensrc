import { createHash } from 'crypto'
import pg from 'pg'
import { EMBEDDING_SCHEMA_SQL } from '../embeddings.js'

const { Pool } = pg
const pgWithTypes = pg as typeof pg & { types: PgTypes }

type PgTypes = {
  setTypeParser: (oid: number, parser: (value: string) => string) => void
}

type PoolWithStats = InstanceType<typeof Pool> & {
  totalCount?: number
  idleCount?: number
  waitingCount?: number
  options?: { max?: number }
}

// Minimal pg client shape — pg has no .d.ts in this repo (existing code
// uses `InstanceType<typeof Pool>` for the same reason). Only the methods
// we rely on for the advisory-lock session are declared here.
export interface DbSessionClient {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }>
  release(err?: boolean | Error): void
}

type ConnectablePool = InstanceType<typeof Pool> & {
  connect: () => Promise<DbSessionClient>
}

type PgSslConfig = { rejectUnauthorized: false } | undefined

// Force pg to return TIMESTAMPTZ (1184) and TIMESTAMP (1114) as ISO strings, not Date objects.
// Without this, every .localeCompare(), .trim(), .startsWith() on a timestamp field crashes.
pgWithTypes.types.setTypeParser(1114, (val: string) => val)  // TIMESTAMP
pgWithTypes.types.setTypeParser(1184, (val: string) => val)  // TIMESTAMPTZ

const SCHEMA_SQL = `
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS nxflo_memory_files (
  client TEXT NOT NULL,
  file_name TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  content TEXT NOT NULL,
  summary TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (client, file_name)
);

CREATE INDEX IF NOT EXISTS idx_nxflo_memory_files_client_updated
  ON nxflo_memory_files (client, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_memory_files_client_type
  ON nxflo_memory_files (client, type);

CREATE TABLE IF NOT EXISTS nxflo_sessions (
  client TEXT NOT NULL,
  session_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_prompt TEXT,
  PRIMARY KEY (client, session_id)
);

CREATE INDEX IF NOT EXISTS idx_nxflo_sessions_client_created
  ON nxflo_sessions (client, created_at DESC);

CREATE TABLE IF NOT EXISTS nxflo_session_entries (
  id BIGSERIAL PRIMARY KEY,
  client TEXT NOT NULL,
  session_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  last_prompt TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nxflo_session_entries_lookup
  ON nxflo_session_entries (client, session_id, id);

CREATE TABLE IF NOT EXISTS nxflo_integration_tokens (
  client TEXT NOT NULL,
  platform TEXT NOT NULL,
  record JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (client, platform)
);

ALTER TABLE nxflo_memory_files
  ADD COLUMN IF NOT EXISTS embedding vector(768),
  ADD COLUMN IF NOT EXISTS embedded_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS nxflo_workspaces (
  token TEXT PRIMARY KEY,
  client TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT,
  password_hash TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  session_version INTEGER NOT NULL DEFAULT 0,
  billing JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nxflo_workspaces_email
  ON nxflo_workspaces (email) WHERE email IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nxflo_workspaces_client
  ON nxflo_workspaces (client);

ALTER TABLE nxflo_workspaces
  ADD COLUMN IF NOT EXISTS monthly_budget_usd NUMERIC(12,2);

-- Pricing tier columns (locked 2026-04-23; see project_pricing_tiers memory)
-- Nullable on existing workspaces so the enforcement layer can opt in gradually.
ALTER TABLE nxflo_workspaces
  ADD COLUMN IF NOT EXISTS tier TEXT,
  ADD COLUMN IF NOT EXISTS inference_provider TEXT,
  ADD COLUMN IF NOT EXISTS inference_endpoint TEXT,
  ADD COLUMN IF NOT EXISTS inference_secret_ref TEXT,
  ADD COLUMN IF NOT EXISTS daily_invocation_cap INTEGER,
  ADD COLUMN IF NOT EXISTS model_tier TEXT,
  ADD COLUMN IF NOT EXISTS cost_multiplier NUMERIC(5,2) NOT NULL DEFAULT 1.00,
  ADD COLUMN IF NOT EXISTS platform_fee_usd NUMERIC(8,2),
  ADD COLUMN IF NOT EXISTS setup_fee_paid_at TIMESTAMPTZ;

-- Super-user role flag: workspace rows with is_superuser=true unlock the
-- /admin operator interface when their session is active. Default false so
-- existing workspaces stay regular seats.
ALTER TABLE nxflo_workspaces
  ADD COLUMN IF NOT EXISTS is_superuser BOOLEAN NOT NULL DEFAULT false;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'nxflo_workspaces_tier_check') THEN
    ALTER TABLE nxflo_workspaces
      ADD CONSTRAINT nxflo_workspaces_tier_check
      CHECK (tier IS NULL OR tier IN ('starter', 'pro-byok', 'pro-concierge', 'scale-local'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'nxflo_workspaces_inference_provider_check') THEN
    ALTER TABLE nxflo_workspaces
      ADD CONSTRAINT nxflo_workspaces_inference_provider_check
      CHECK (inference_provider IS NULL OR inference_provider IN ('vertex-managed', 'anthropic-byok', 'openai-byok', 'claude-max-concierge', 'ollama-local'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'nxflo_workspaces_model_tier_check') THEN
    ALTER TABLE nxflo_workspaces
      ADD CONSTRAINT nxflo_workspaces_model_tier_check
      CHECK (model_tier IS NULL OR model_tier IN ('haiku-only', 'sonnet-allowed', 'any'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_nxflo_workspaces_tier
  ON nxflo_workspaces (tier) WHERE tier IS NOT NULL;

CREATE TABLE IF NOT EXISTS nxflo_auth_sessions (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  client TEXT NOT NULL,
  workspace_token TEXT NOT NULL,
  workspace_session_version INTEGER NOT NULL DEFAULT 0,
  refresh_rotation INTEGER NOT NULL DEFAULT 0,
  ws_ticket_issued_counter INTEGER NOT NULL DEFAULT 0,
  ws_ticket_consumed_counter INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  revocation_reason TEXT,
  last_refresh_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nxflo_auth_sessions_family
  ON nxflo_auth_sessions (family_id);

CREATE INDEX IF NOT EXISTS idx_nxflo_auth_sessions_workspace
  ON nxflo_auth_sessions (workspace_token);

CREATE INDEX IF NOT EXISTS idx_nxflo_auth_sessions_expires
  ON nxflo_auth_sessions (expires_at) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS nxflo_workspace_invites (
  token_hash TEXT PRIMARY KEY,
  workspace_token TEXT NOT NULL,
  client TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_nxflo_workspace_invites_client
  ON nxflo_workspace_invites (client, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_workspace_invites_active
  ON nxflo_workspace_invites (expires_at)
  WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS nxflo_content_library (
  id TEXT PRIMARY KEY,
  client TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  content TEXT NOT NULL,
  notes TEXT,
  saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nxflo_content_library_client
  ON nxflo_content_library (client, saved_at DESC);

CREATE TABLE IF NOT EXISTS nxflo_webhooks (
  id TEXT NOT NULL,
  client TEXT NOT NULL,
  config JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (client, id)
);

CREATE INDEX IF NOT EXISTS idx_nxflo_webhooks_client
  ON nxflo_webhooks (client);

CREATE TABLE IF NOT EXISTS nxflo_capi_events (
  id BIGSERIAL PRIMARY KEY,
  client TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'meta',
  event_name TEXT NOT NULL,
  action_source TEXT NOT NULL DEFAULT 'website',
  event_data JSONB NOT NULL DEFAULT '{}',
  user_data JSONB NOT NULL DEFAULT '{}',
  custom_data JSONB NOT NULL DEFAULT '{}',
  fb_trace_id TEXT,
  success BOOLEAN NOT NULL DEFAULT true,
  error TEXT,
  user_zip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Phase 2 intel: ensure existing deployments get the new column.
ALTER TABLE nxflo_capi_events ADD COLUMN IF NOT EXISTS user_zip TEXT;

CREATE INDEX IF NOT EXISTS idx_nxflo_capi_events_client_created
  ON nxflo_capi_events (client, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_capi_events_client_event
  ON nxflo_capi_events (client, event_name, created_at DESC);

-- Phase 2 intel: zip-bucketed query path for /api/intel/capi/stream
CREATE INDEX IF NOT EXISTS idx_nxflo_capi_events_client_zip_created
  ON nxflo_capi_events (client, user_zip, created_at DESC)
  WHERE user_zip IS NOT NULL;

CREATE TABLE IF NOT EXISTS nxflo_content_calendar (
  id BIGSERIAL PRIMARY KEY,
  client TEXT NOT NULL,
  day INTEGER NOT NULL,
  scheduled_date DATE NOT NULL,
  title TEXT NOT NULL,
  hook TEXT,
  series TEXT NOT NULL,
  platform TEXT NOT NULL,
  post_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  hashtags TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (client, day)
);

CREATE INDEX IF NOT EXISTS idx_nxflo_content_calendar_client_date
  ON nxflo_content_calendar (client, scheduled_date);

CREATE INDEX IF NOT EXISTS idx_nxflo_content_calendar_client_status
  ON nxflo_content_calendar (client, status);

ALTER TABLE nxflo_content_calendar
  ADD COLUMN IF NOT EXISTS body TEXT;

CREATE TABLE IF NOT EXISTS nxflo_error_log (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  request_id TEXT,
  method TEXT,
  route TEXT,
  status INTEGER,
  message TEXT NOT NULL,
  stack TEXT,
  client TEXT,
  workspace_token_hash TEXT,
  extra JSONB
);

CREATE INDEX IF NOT EXISTS idx_nxflo_error_log_created
  ON nxflo_error_log (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_error_log_route_created
  ON nxflo_error_log (route, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_error_log_status_created
  ON nxflo_error_log (status, created_at DESC) WHERE status >= 500;

CREATE TABLE IF NOT EXISTS nxflo_demo_leads (
  id BIGSERIAL PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  name TEXT,
  email TEXT NOT NULL,
  company TEXT,
  role TEXT,
  spend TEXT,
  bottleneck TEXT,
  ip TEXT,
  user_agent TEXT,
  referer TEXT,
  utm JSONB,
  status TEXT NOT NULL DEFAULT 'new',
  notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_nxflo_demo_leads_created
  ON nxflo_demo_leads (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_demo_leads_email
  ON nxflo_demo_leads (email);

-- Lead disposition identifiers below are static schema names. Keep this DDL
-- interpolation-free; request data must only enter later parameterized queries.
CREATE TABLE IF NOT EXISTS nxflo_lead_dispositions (
  id BIGSERIAL PRIMARY KEY,
  client TEXT NOT NULL,
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  submitted_at TIMESTAMPTZ,
  contact_name TEXT,
  first_name TEXT,
  last_name TEXT,
  email TEXT,
  phone TEXT,
  company TEXT,
  service TEXT,
  project_type TEXT,
  address TEXT,
  city TEXT,
  state TEXT,
  zip TEXT,
  message TEXT,
  landing_page TEXT,
  referer TEXT,
  utm JSONB,
  disposition TEXT NOT NULL DEFAULT 'new',
  stage_id TEXT,
  stage_name TEXT,
  pipeline_id TEXT,
  deal_value NUMERIC(12,2),
  currency TEXT,
  raw JSONB NOT NULL DEFAULT '{}',
  metadata JSONB NOT NULL DEFAULT '{}',
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (client, source, source_id)
);

CREATE INDEX IF NOT EXISTS idx_nxflo_lead_dispositions_client_submitted
  ON nxflo_lead_dispositions (client, COALESCE(submitted_at, created_at) DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_lead_dispositions_client_disposition
  ON nxflo_lead_dispositions (client, disposition, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_lead_dispositions_client_email
  ON nxflo_lead_dispositions (client, email) WHERE email IS NOT NULL;

CREATE TABLE IF NOT EXISTS nxflo_memory_facts (
  workspace_id TEXT NOT NULL,
  domain TEXT NOT NULL,
  key TEXT NOT NULL,
  value JSONB NOT NULL,
  confidence NUMERIC,
  source TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (workspace_id, domain, key)
);

CREATE INDEX IF NOT EXISTS nxflo_memory_facts_domain_idx
  ON nxflo_memory_facts (workspace_id, domain);

CREATE INDEX IF NOT EXISTS nxflo_memory_facts_updated_idx
  ON nxflo_memory_facts (workspace_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS nxflo_audit_log (
  id BIGSERIAL PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  payload JSONB NOT NULL DEFAULT '{}',
  ts TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS nxflo_audit_log_workspace_ts_idx
  ON nxflo_audit_log (workspace_id, ts DESC);

CREATE INDEX IF NOT EXISTS nxflo_audit_log_action_idx
  ON nxflo_audit_log (action, ts DESC);

CREATE UNIQUE INDEX IF NOT EXISTS nxflo_audit_log_workspace_ts_uniq
  ON nxflo_audit_log (workspace_id, ts, action);

CREATE TABLE IF NOT EXISTS nxflo_skill_invocations (
  id BIGSERIAL PRIMARY KEY,
  skill_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  session_id TEXT,
  provenance TEXT,
  outcome TEXT NOT NULL,
  turns_used INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER,
  cost_usd NUMERIC(10,6),
  inputs JSONB DEFAULT '{}',
  learnings_hook JSONB DEFAULT '{}',
  failure_reason TEXT,
  started_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS nxflo_skill_invocations_skill_ts_idx
  ON nxflo_skill_invocations (skill_id, completed_at DESC);

CREATE INDEX IF NOT EXISTS nxflo_skill_invocations_workspace_idx
  ON nxflo_skill_invocations (workspace_id, completed_at DESC);

CREATE INDEX IF NOT EXISTS nxflo_skill_invocations_outcome_idx
  ON nxflo_skill_invocations (outcome, completed_at DESC);

CREATE TABLE IF NOT EXISTS nxflo_dream_briefings (
  date DATE NOT NULL,
  workspace_id TEXT NOT NULL,
  outcome TEXT NOT NULL,
  cost_usd NUMERIC(10,6),
  duration_ms INTEGER,
  budget_ceiling_usd NUMERIC(10,6),
  briefing JSONB NOT NULL DEFAULT '{}',
  today_md_path TEXT,
  dream_md_path TEXT,
  errors JSONB DEFAULT '[]',
  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS nxflo_dream_briefings_date_workspace_uniq
  ON nxflo_dream_briefings (date, workspace_id);

CREATE INDEX IF NOT EXISTS nxflo_dream_briefings_date_idx
  ON nxflo_dream_briefings (date DESC);

CREATE TABLE IF NOT EXISTS nxflo_intel_cache (
  cache_key   TEXT PRIMARY KEY,
  scope       TEXT NOT NULL,
  source      TEXT NOT NULL,
  payload     JSONB NOT NULL,
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at  TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nxflo_intel_cache_expires
  ON nxflo_intel_cache (expires_at);

CREATE INDEX IF NOT EXISTS idx_nxflo_intel_cache_scope_source
  ON nxflo_intel_cache (scope, source);

-- Intel pins: per-workspace sales annotations dropped on the Intel map.
-- Five fixed categories (sale/prospect/lost/target/note) so v1 reporting
-- and color coding stays predictable. value_usd is optional — only sales/
-- prospects typically carry a dollar value.
CREATE TABLE IF NOT EXISTS nxflo_intel_pins (
  id           BIGSERIAL PRIMARY KEY,
  client       TEXT NOT NULL,
  market       TEXT NOT NULL,
  vertical     TEXT NOT NULL,
  category     TEXT NOT NULL,
  lat          DOUBLE PRECISION NOT NULL,
  lng          DOUBLE PRECISION NOT NULL,
  label        TEXT NOT NULL,
  value_usd    NUMERIC(12, 2),
  notes        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nxflo_intel_pins_lookup
  ON nxflo_intel_pins (client, market, vertical);

CREATE INDEX IF NOT EXISTS idx_nxflo_intel_pins_category
  ON nxflo_intel_pins (client, category);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'nxflo_intel_pins_category_check') THEN
    ALTER TABLE nxflo_intel_pins
      ADD CONSTRAINT nxflo_intel_pins_category_check
      CHECK (category IN ('sale', 'prospect', 'lost', 'target', 'note'));
  END IF;
END $$;

-- Workflows: n8n-style visual automations. nodes/edges store the React Flow
-- graph; next_run_at is set by the scheduler when a schedule_trigger node exists.
CREATE TABLE IF NOT EXISTS nxflo_workflows (
  id           TEXT PRIMARY KEY,
  client       TEXT NOT NULL,
  name         TEXT NOT NULL,
  description  TEXT,
  nodes        JSONB NOT NULL DEFAULT '[]',
  edges        JSONB NOT NULL DEFAULT '[]',
  enabled      BOOLEAN NOT NULL DEFAULT true,
  next_run_at  TIMESTAMPTZ,
  last_run_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nxflo_workflows_client
  ON nxflo_workflows (client, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_workflows_due
  ON nxflo_workflows (next_run_at)
  WHERE enabled = true AND next_run_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS nxflo_workflow_runs (
  id            TEXT PRIMARY KEY,
  client        TEXT NOT NULL,
  workflow_id   TEXT NOT NULL,
  status        TEXT NOT NULL,           -- queued | running | success | failed
  trigger       TEXT NOT NULL,           -- manual | webhook | schedule
  trigger_data  JSONB NOT NULL DEFAULT '{}',
  node_outputs  JSONB NOT NULL DEFAULT '{}',
  error         TEXT,
  started_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at  TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_nxflo_workflow_runs_workflow
  ON nxflo_workflow_runs (workflow_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_workflow_runs_client
  ON nxflo_workflow_runs (client, started_at DESC);

CREATE TABLE IF NOT EXISTS nxflo_workflow_cost_entries (
  id                 BIGSERIAL PRIMARY KEY,
  client             TEXT NOT NULL,
  workflow_id        TEXT NOT NULL,
  run_id             TEXT NOT NULL,
  node_id            TEXT NOT NULL,
  model              TEXT NOT NULL,
  input_tokens       INTEGER NOT NULL DEFAULT 0,
  output_tokens      INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd           NUMERIC(12,6) NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nxflo_workflow_cost_entries_client_created
  ON nxflo_workflow_cost_entries (client, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_workflow_cost_entries_run
  ON nxflo_workflow_cost_entries (client, run_id, created_at DESC);
`

const QUERY_PERFORMANCE_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_nxflo_session_entries_client_session_event_id
  ON nxflo_session_entries (client, session_id, event_type, id);

CREATE INDEX IF NOT EXISTS idx_nxflo_sessions_session_id
  ON nxflo_sessions (session_id);

CREATE INDEX IF NOT EXISTS idx_nxflo_workflow_runs_client_workflow_started
  ON nxflo_workflow_runs (client, workflow_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_workflows_nodes_gin
  ON nxflo_workflows USING GIN (nodes jsonb_path_ops);

CREATE INDEX IF NOT EXISTS idx_nxflo_capi_events_client_zip_id
  ON nxflo_capi_events (client, user_zip, id)
  WHERE user_zip IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nxflo_lead_dispositions_client_submitted_id
  ON nxflo_lead_dispositions (client, COALESCE(submitted_at, created_at) DESC, id DESC);
`

const AUDIT_FOUNDATION_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_nxflo_audit_log_workspace_action_ts
  ON nxflo_audit_log (workspace_id, action, ts DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_audit_log_target_ts
  ON nxflo_audit_log (target, ts DESC)
  WHERE target IS NOT NULL;
`

const WORKFLOW_POLICY_VERSIONING_SQL = `
ALTER TABLE nxflo_workflows
  ADD COLUMN IF NOT EXISTS last_validated_policy_version TEXT,
  ADD COLUMN IF NOT EXISTS last_policy_validated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_policy_failures JSONB NOT NULL DEFAULT '[]';

ALTER TABLE nxflo_workflow_runs
  ADD COLUMN IF NOT EXISTS policy_version TEXT,
  ADD COLUMN IF NOT EXISTS policy_failures JSONB NOT NULL DEFAULT '[]';
`

const WORKFLOW_NODE_IDEMPOTENCY_SQL = `
CREATE TABLE IF NOT EXISTS nxflo_workflow_node_attempts (
  id BIGSERIAL PRIMARY KEY,
  client TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  node_type TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  input_hash TEXT NOT NULL,
  risk TEXT NOT NULL,
  tool_name TEXT,
  status TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 1,
  output JSONB,
  error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX IF NOT EXISTS idx_nxflo_workflow_node_attempts_run
  ON nxflo_workflow_node_attempts (client, workflow_id, run_id, node_id);

CREATE INDEX IF NOT EXISTS idx_nxflo_workflow_node_attempts_status
  ON nxflo_workflow_node_attempts (status, updated_at DESC);
`

const WORKFLOW_RUN_IDEMPOTENCY_SQL = `
ALTER TABLE nxflo_workflow_runs
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE INDEX IF NOT EXISTS idx_nxflo_workflow_runs_idempotency
  ON nxflo_workflow_runs (client, workflow_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
`

const WORKFLOW_COST_LEDGER_SQL = `
CREATE TABLE IF NOT EXISTS nxflo_workflow_cost_entries (
  id                 BIGSERIAL PRIMARY KEY,
  client             TEXT NOT NULL,
  workflow_id        TEXT NOT NULL,
  run_id             TEXT NOT NULL,
  node_id            TEXT NOT NULL,
  model              TEXT NOT NULL,
  input_tokens       INTEGER NOT NULL DEFAULT 0,
  output_tokens      INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd           NUMERIC(12,6) NOT NULL DEFAULT 0,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nxflo_workflow_cost_entries_client_created
  ON nxflo_workflow_cost_entries (client, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_workflow_cost_entries_run
  ON nxflo_workflow_cost_entries (client, run_id, created_at DESC);
`

const WORKSPACE_RBAC_SQL = `
ALTER TABLE nxflo_workspaces
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'owner';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'nxflo_workspaces_role_check') THEN
    ALTER TABLE nxflo_workspaces
      ADD CONSTRAINT nxflo_workspaces_role_check
      CHECK (role IN ('owner', 'admin', 'operator', 'analyst', 'billing-only'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_nxflo_workspaces_role
  ON nxflo_workspaces (role);
`

const WORKSPACE_SEATS_SQL = `
CREATE TABLE IF NOT EXISTS nxflo_workspace_users (
  id TEXT PRIMARY KEY,
  workspace_token TEXT NOT NULL REFERENCES nxflo_workspaces(token) ON DELETE CASCADE,
  client TEXT NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'analyst',
  status TEXT NOT NULL DEFAULT 'invited',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'nxflo_workspace_users_role_check') THEN
    ALTER TABLE nxflo_workspace_users
      ADD CONSTRAINT nxflo_workspace_users_role_check
      CHECK (role IN ('owner', 'admin', 'operator', 'analyst', 'billing-only'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'nxflo_workspace_users_status_check') THEN
    ALTER TABLE nxflo_workspace_users
      ADD CONSTRAINT nxflo_workspace_users_status_check
      CHECK (status IN ('active', 'invited', 'disabled'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_nxflo_workspace_users_workspace_email
  ON nxflo_workspace_users (workspace_token, lower(email));

CREATE INDEX IF NOT EXISTS idx_nxflo_workspace_users_email_active
  ON nxflo_workspace_users (lower(email))
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_nxflo_workspace_users_client
  ON nxflo_workspace_users (client, created_at DESC);

CREATE TABLE IF NOT EXISTS nxflo_workspace_seat_invites (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES nxflo_workspace_users(id) ON DELETE CASCADE,
  workspace_token TEXT NOT NULL REFERENCES nxflo_workspaces(token) ON DELETE CASCADE,
  client TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_nxflo_workspace_seat_invites_user
  ON nxflo_workspace_seat_invites (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_workspace_seat_invites_client
  ON nxflo_workspace_seat_invites (client, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_workspace_seat_invites_active
  ON nxflo_workspace_seat_invites (expires_at)
  WHERE consumed_at IS NULL;

ALTER TABLE nxflo_auth_sessions
  ADD COLUMN IF NOT EXISTS user_id TEXT;

CREATE INDEX IF NOT EXISTS idx_nxflo_auth_sessions_user
  ON nxflo_auth_sessions (user_id)
  WHERE user_id IS NOT NULL;

INSERT INTO nxflo_workspace_users (
  id, workspace_token, client, email, display_name, password_hash, role, status, created_at, updated_at
)
SELECT
  'legacy-owner-' || substr(md5(w.token || ':' || lower(w.email)), 1, 24),
  w.token,
  w.client,
  lower(w.email),
  w.display_name,
  w.password_hash,
  COALESCE(w.role, 'owner'),
  'active',
  w.created_at,
  NOW()
FROM nxflo_workspaces w
WHERE w.email IS NOT NULL
  AND w.password_hash IS NOT NULL
  AND w.active = true
  AND NOT EXISTS (
    SELECT 1
    FROM nxflo_workspace_users u
    WHERE u.workspace_token = w.token
      AND lower(u.email) = lower(w.email)
  );
`

const CRM_FOUNDATION_SQL = `
CREATE TABLE IF NOT EXISTS nxflo_crm_companies (
  id TEXT PRIMARY KEY,
  client TEXT NOT NULL,
  name TEXT NOT NULL,
  domain TEXT,
  website TEXT,
  phone TEXT,
  address TEXT,
  city TEXT,
  state TEXT,
  zip TEXT,
  country TEXT,
  raw JSONB NOT NULL DEFAULT '{}',
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nxflo_crm_companies_client_name
  ON nxflo_crm_companies (client, lower(name));

CREATE INDEX IF NOT EXISTS idx_nxflo_crm_companies_client_updated
  ON nxflo_crm_companies (client, updated_at DESC);

CREATE TABLE IF NOT EXISTS nxflo_crm_contacts (
  id TEXT PRIMARY KEY,
  client TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  first_name TEXT,
  last_name TEXT,
  display_name TEXT,
  company_id TEXT REFERENCES nxflo_crm_companies(id) ON DELETE SET NULL,
  title TEXT,
  address TEXT,
  city TEXT,
  state TEXT,
  zip TEXT,
  country TEXT,
  source TEXT,
  raw JSONB NOT NULL DEFAULT '{}',
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nxflo_crm_contacts_client_email
  ON nxflo_crm_contacts (client, lower(email))
  WHERE email IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_nxflo_crm_contacts_client_phone
  ON nxflo_crm_contacts (client, phone)
  WHERE phone IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nxflo_crm_contacts_client_updated
  ON nxflo_crm_contacts (client, updated_at DESC);

CREATE TABLE IF NOT EXISTS nxflo_crm_pipelines (
  id TEXT PRIMARY KEY,
  client TEXT NOT NULL,
  name TEXT NOT NULL,
  is_default BOOLEAN NOT NULL DEFAULT false,
  position INTEGER NOT NULL DEFAULT 0,
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nxflo_crm_pipelines_client_name
  ON nxflo_crm_pipelines (client, lower(name));

CREATE UNIQUE INDEX IF NOT EXISTS idx_nxflo_crm_pipelines_client_default
  ON nxflo_crm_pipelines (client)
  WHERE is_default = true;

CREATE TABLE IF NOT EXISTS nxflo_crm_stages (
  id TEXT PRIMARY KEY,
  client TEXT NOT NULL,
  pipeline_id TEXT NOT NULL REFERENCES nxflo_crm_pipelines(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  disposition TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  probability INTEGER NOT NULL DEFAULT 0,
  terminal_status TEXT,
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nxflo_crm_stages_pipeline_key
  ON nxflo_crm_stages (client, pipeline_id, key);

CREATE INDEX IF NOT EXISTS idx_nxflo_crm_stages_pipeline_position
  ON nxflo_crm_stages (client, pipeline_id, position);

CREATE TABLE IF NOT EXISTS nxflo_crm_deals (
  id TEXT PRIMARY KEY,
  client TEXT NOT NULL,
  title TEXT NOT NULL,
  contact_id TEXT REFERENCES nxflo_crm_contacts(id) ON DELETE SET NULL,
  company_id TEXT REFERENCES nxflo_crm_companies(id) ON DELETE SET NULL,
  pipeline_id TEXT NOT NULL REFERENCES nxflo_crm_pipelines(id) ON DELETE RESTRICT,
  stage_id TEXT NOT NULL REFERENCES nxflo_crm_stages(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'open',
  value NUMERIC(12,2),
  currency TEXT,
  source TEXT,
  source_id TEXT,
  submitted_at TIMESTAMPTZ,
  expected_close_at TIMESTAMPTZ,
  notes TEXT,
  raw JSONB NOT NULL DEFAULT '{}',
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (status IN ('open', 'won', 'lost', 'spam'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nxflo_crm_deals_client_source
  ON nxflo_crm_deals (client, source, source_id)
  WHERE source IS NOT NULL AND source_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nxflo_crm_deals_client_stage_updated
  ON nxflo_crm_deals (client, pipeline_id, stage_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_crm_deals_contact
  ON nxflo_crm_deals (client, contact_id)
  WHERE contact_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nxflo_crm_deals_company
  ON nxflo_crm_deals (client, company_id)
  WHERE company_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS nxflo_crm_activities (
  id BIGSERIAL PRIMARY KEY,
  client TEXT NOT NULL,
  contact_id TEXT REFERENCES nxflo_crm_contacts(id) ON DELETE SET NULL,
  company_id TEXT REFERENCES nxflo_crm_companies(id) ON DELETE SET NULL,
  deal_id TEXT REFERENCES nxflo_crm_deals(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  due_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  source TEXT,
  source_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nxflo_crm_activities_client_due
  ON nxflo_crm_activities (client, due_at NULLS LAST, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_crm_activities_deal
  ON nxflo_crm_activities (client, deal_id, created_at DESC)
  WHERE deal_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS nxflo_crm_timeline_events (
  id BIGSERIAL PRIMARY KEY,
  client TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}',
  source TEXT,
  source_id TEXT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nxflo_crm_timeline_entity
  ON nxflo_crm_timeline_events (client, entity_type, entity_id, occurred_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nxflo_crm_timeline_source_event
  ON nxflo_crm_timeline_events (client, source, source_id, event_type)
  WHERE source IS NOT NULL AND source_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS nxflo_crm_external_links (
  id BIGSERIAL PRIMARY KEY,
  client TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  external_id TEXT NOT NULL,
  external_url TEXT,
  metadata JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT nxflo_crm_external_links_provider_entity_uniq
    UNIQUE (client, provider, external_id, entity_type)
);

CREATE INDEX IF NOT EXISTS idx_nxflo_crm_external_links_entity
  ON nxflo_crm_external_links (client, entity_type, entity_id);

CREATE TABLE IF NOT EXISTS nxflo_crm_sync_cursors (
  client TEXT NOT NULL,
  provider TEXT NOT NULL,
  cursor_key TEXT NOT NULL,
  cursor_value TEXT,
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  metadata JSONB NOT NULL DEFAULT '{}',
  PRIMARY KEY (client, provider, cursor_key)
);
`

const CRM_OWNER_CUSTOM_FIELDS_SQL = `
ALTER TABLE nxflo_crm_contacts
  ADD COLUMN IF NOT EXISTS owner_user_id TEXT,
  ADD COLUMN IF NOT EXISTS custom_fields JSONB NOT NULL DEFAULT '{}';

ALTER TABLE nxflo_crm_deals
  ADD COLUMN IF NOT EXISTS owner_user_id TEXT,
  ADD COLUMN IF NOT EXISTS custom_fields JSONB NOT NULL DEFAULT '{}';

DO $$ BEGIN
  ALTER TABLE nxflo_crm_contacts
    ADD CONSTRAINT nxflo_crm_contacts_owner_user_fk
    FOREIGN KEY (owner_user_id) REFERENCES nxflo_workspace_users(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE nxflo_crm_deals
    ADD CONSTRAINT nxflo_crm_deals_owner_user_fk
    FOREIGN KEY (owner_user_id) REFERENCES nxflo_workspace_users(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE nxflo_crm_contacts
    ADD CONSTRAINT nxflo_crm_contacts_custom_fields_object
    CHECK (jsonb_typeof(custom_fields) = 'object');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE nxflo_crm_deals
    ADD CONSTRAINT nxflo_crm_deals_custom_fields_object
    CHECK (jsonb_typeof(custom_fields) = 'object');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_nxflo_crm_contacts_client_owner
  ON nxflo_crm_contacts (client, owner_user_id)
  WHERE owner_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nxflo_crm_deals_client_owner
  ON nxflo_crm_deals (client, owner_user_id)
  WHERE owner_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nxflo_crm_contacts_custom_fields_gin
  ON nxflo_crm_contacts USING GIN (custom_fields jsonb_path_ops);

CREATE INDEX IF NOT EXISTS idx_nxflo_crm_deals_custom_fields_gin
  ON nxflo_crm_deals USING GIN (custom_fields jsonb_path_ops);
`

const META_ADS_WRITE_REQUESTS_SQL = `
CREATE TABLE IF NOT EXISTS nxflo_meta_ads_write_requests (
  workspace_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'claimed',
  provider_id TEXT,
  response JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT nxflo_meta_ads_write_requests_pk
    PRIMARY KEY (workspace_id, operation, idempotency_key)
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'nxflo_meta_ads_write_requests_status_check') THEN
    ALTER TABLE nxflo_meta_ads_write_requests
      ADD CONSTRAINT nxflo_meta_ads_write_requests_status_check
      CHECK (status IN ('claimed', 'succeeded', 'failed'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_nxflo_meta_ads_write_requests_workspace_updated
  ON nxflo_meta_ads_write_requests (workspace_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_meta_ads_write_requests_provider
  ON nxflo_meta_ads_write_requests (provider_id)
  WHERE provider_id IS NOT NULL;
`

const MEMORY_LIST_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_nxflo_memory_files_client_type_updated
  ON nxflo_memory_files (client, type, updated_at DESC, file_name);
`

const LANDING_PAGE_ANALYTICS_SQL = `
CREATE TABLE IF NOT EXISTS nxflo_landing_page_views (
  id BIGSERIAL PRIMARY KEY,
  client TEXT NOT NULL,
  page_url TEXT,
  page_path TEXT NOT NULL,
  page_title TEXT,
  source_id_prefix TEXT,
  visitor_hash TEXT,
  session_hash TEXT,
  ip_hash TEXT,
  user_agent_hash TEXT,
  referer TEXT,
  utm JSONB NOT NULL DEFAULT '{}',
  metadata JSONB NOT NULL DEFAULT '{}',
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_nxflo_landing_page_views_client_occurred
  ON nxflo_landing_page_views (client, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_landing_page_views_client_page_occurred
  ON nxflo_landing_page_views (client, page_path, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_landing_page_views_client_source_occurred
  ON nxflo_landing_page_views (client, source_id_prefix, occurred_at DESC)
  WHERE source_id_prefix IS NOT NULL;
`

const INTEGRATION_TOKEN_STATUS_SQL = `
ALTER TABLE nxflo_integration_tokens
  ADD COLUMN IF NOT EXISTS connection_status TEXT NOT NULL DEFAULT 'unknown',
  ADD COLUMN IF NOT EXISTS last_checked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_error TEXT;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'nxflo_integration_tokens_status_check'
  ) THEN
    ALTER TABLE nxflo_integration_tokens
      ADD CONSTRAINT nxflo_integration_tokens_status_check
      CHECK (connection_status IN ('healthy','needs_reauth','revoked','unknown'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_nxflo_integration_tokens_status
  ON nxflo_integration_tokens (connection_status)
  WHERE connection_status IN ('needs_reauth','revoked');
`

// Durable record of every chat/workflow-spawned sub-agent invocation. Hooks
// in src/core/agents/defaultHooks.ts populate this on every onAgentComplete
// so the orchestrator gains cross-session memory of past specialist findings
// and operators can audit confirmedWrite usage + roll up cost by agent_type.
const AGENT_INVOCATIONS_SQL = `
CREATE TABLE IF NOT EXISTS nxflo_agent_invocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id TEXT NOT NULL,
  session_id TEXT,
  workflow_run_id UUID,
  parent_id UUID,
  kind TEXT NOT NULL,
  agent_type TEXT,
  team_id TEXT,
  description TEXT NOT NULL,
  prompt_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  turns_used INTEGER,
  cost_usd NUMERIC(10, 4),
  confirmed_write BOOLEAN DEFAULT FALSE,
  user_confirmation_quote TEXT,
  outcome_text TEXT,
  outcome_data JSONB,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_nxflo_agent_invocations_workspace
  ON nxflo_agent_invocations (workspace_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_agent_invocations_session
  ON nxflo_agent_invocations (session_id, started_at DESC) WHERE session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nxflo_agent_invocations_parent
  ON nxflo_agent_invocations (parent_id) WHERE parent_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nxflo_agent_invocations_agent_type
  ON nxflo_agent_invocations (workspace_id, agent_type, started_at DESC) WHERE agent_type IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_nxflo_agent_invocations_prompt_hash
  ON nxflo_agent_invocations (workspace_id, agent_type, prompt_hash, ended_at DESC) WHERE status = 'final';
`

// Cross-instance live-session coordination (D-033). A single lease row per
// session does triple duty: (1) cross-instance single-flight — a conditional
// INSERT/UPDATE succeeds unless a DIFFERENT instance holds a fresh lease, so
// two Cloud Run instances can't race the same session; (2) ownership — the
// owning instance heartbeats expires_at while it streams; (3) cancel routing —
// cancel_requested is the durable, pollable source of truth for "interrupt this
// session" (robust to dropped messages, unlike pub/sub). TTL'd via expires_at
// and self-healing on crash — no held connection, no LISTEN/NOTIFY.
const STATEFUL_COORDINATION_SQL = `
CREATE TABLE IF NOT EXISTS nxflo_session_leases (
  session_id       TEXT PRIMARY KEY,
  owner_instance   TEXT NOT NULL,
  client           TEXT,
  cancel_requested BOOLEAN NOT NULL DEFAULT FALSE,
  leased_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at       TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_nxflo_session_leases_expires
  ON nxflo_session_leases (expires_at);
`

// Booking system-of-record. nxflo owns the customer journey (status lifecycle,
// automations, attribution, CRM/CAPI fan-out); Booqable stays system-of-record
// for inventory/availability and money (deposit holds + charges flow through the
// client's own connected Stripe via Booqable Payments — nxflo only MIRRORS the
// resulting payment state). Every table is workspace-scoped via `client`.
// Money is stored as integer cents (BIGINT) to match Booqable's *_in_cents API
// surface and keep deposit arithmetic exact; the CRM deal mirror still writes
// NUMERIC(12,2) via the existing lead-disposition `/100` path.
const BOOKING_FOUNDATION_SQL = `
CREATE TABLE IF NOT EXISTS nxflo_bookings (
  id                       TEXT PRIMARY KEY,
  client                   TEXT NOT NULL,
  provider                 TEXT NOT NULL DEFAULT 'booqable',
  external_id              TEXT,
  order_number             TEXT,
  status                   TEXT NOT NULL DEFAULT 'draft',
  payment_status           TEXT NOT NULL DEFAULT 'none',
  customer_email           TEXT,
  customer_phone           TEXT,
  customer_first_name      TEXT,
  customer_last_name       TEXT,
  customer_name            TEXT,
  product_id               TEXT,
  package_slug             TEXT,
  captain                  TEXT,
  guest_count              INTEGER,
  starts_at                TIMESTAMPTZ,
  stops_at                 TIMESTAMPTZ,
  currency                 TEXT,
  grand_total_cents        BIGINT,
  deposit_cents            BIGINT,
  conversion_value_cents   BIGINT,
  amount_paid_cents        BIGINT NOT NULL DEFAULT 0,
  amount_refunded_cents    BIGINT NOT NULL DEFAULT 0,
  stripe_payment_intent_id TEXT,
  stripe_charge_id         TEXT,
  crm_deal_id              TEXT,
  crm_contact_id           TEXT,
  source                   TEXT,
  landing_page             TEXT,
  utm                      JSONB NOT NULL DEFAULT '{}',
  reserved_at              TIMESTAMPTZ,
  confirmed_at             TIMESTAMPTZ,
  completed_at             TIMESTAMPTZ,
  cancelled_at             TIMESTAMPTZ,
  raw                      JSONB NOT NULL DEFAULT '{}',
  metadata                 JSONB NOT NULL DEFAULT '{}',
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT nxflo_bookings_status_check
    CHECK (status IN ('draft','reserved','confirmed','started','completed','cancelled','refunded')),
  CONSTRAINT nxflo_bookings_payment_status_check
    CHECK (payment_status IN ('none','deposit_held','deposit_released','paid','partially_refunded','refunded','failed'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nxflo_bookings_client_provider_external
  ON nxflo_bookings (client, provider, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_nxflo_bookings_client_starts
  ON nxflo_bookings (client, starts_at);
CREATE INDEX IF NOT EXISTS idx_nxflo_bookings_client_status_starts
  ON nxflo_bookings (client, status, starts_at);
CREATE INDEX IF NOT EXISTS idx_nxflo_bookings_client_updated
  ON nxflo_bookings (client, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_nxflo_bookings_client_email
  ON nxflo_bookings (client, lower(customer_email)) WHERE customer_email IS NOT NULL;

-- Event timeline + the webhook IDEMPOTENCY guard (unique external_event_id per
-- client/provider). The same Booqable webhook delivery cannot double-process.
CREATE TABLE IF NOT EXISTS nxflo_booking_events (
  id                BIGSERIAL PRIMARY KEY,
  client            TEXT NOT NULL,
  booking_id        TEXT NOT NULL REFERENCES nxflo_bookings(id) ON DELETE CASCADE,
  provider          TEXT NOT NULL DEFAULT 'booqable',
  event_type        TEXT NOT NULL,
  external_event_id TEXT,
  payload           JSONB NOT NULL DEFAULT '{}',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nxflo_booking_events_idempotency
  ON nxflo_booking_events (client, provider, external_event_id) WHERE external_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_nxflo_booking_events_booking
  ON nxflo_booking_events (client, booking_id, created_at DESC);

-- Durable, time-relative fan-out queue. A tick worker claims due rows with
-- FOR UPDATE SKIP LOCKED (mirrors the workflow scheduler) so multiple Cloud Run
-- instances never double-send. dedupe_key makes scheduling idempotent across
-- duplicate webhooks.
CREATE TABLE IF NOT EXISTS nxflo_booking_automations (
  id          BIGSERIAL PRIMARY KEY,
  client      TEXT NOT NULL,
  booking_id  TEXT NOT NULL REFERENCES nxflo_bookings(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  channel     TEXT NOT NULL DEFAULT 'email',
  status      TEXT NOT NULL DEFAULT 'scheduled',
  run_at      TIMESTAMPTZ NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_error  TEXT,
  sent_at     TIMESTAMPTZ,
  dedupe_key  TEXT NOT NULL,
  payload     JSONB NOT NULL DEFAULT '{}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT nxflo_booking_automations_kind_check
    CHECK (kind IN ('confirmation','reminder_24h','review_request','deposit_release_reminder','owner_notification')),
  CONSTRAINT nxflo_booking_automations_channel_check
    CHECK (channel IN ('email','sms')),
  CONSTRAINT nxflo_booking_automations_status_check
    CHECK (status IN ('scheduled','sent','skipped','failed','cancelled'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nxflo_booking_automations_dedupe
  ON nxflo_booking_automations (client, dedupe_key);
CREATE INDEX IF NOT EXISTS idx_nxflo_booking_automations_due
  ON nxflo_booking_automations (run_at) WHERE status = 'scheduled';
`

// User feedback on assistant outputs (thumbs up/down + optional comment).
// Keyed (client, session, message index) so re-voting updates in place. Read by
// the telemetry pulse; written by POST /api/workspace/feedback.
const AGENT_FEEDBACK_SQL = `
CREATE TABLE IF NOT EXISTS nxflo_agent_feedback (
  client        TEXT NOT NULL,
  session_id    TEXT NOT NULL,
  message_index INTEGER NOT NULL,
  rating        SMALLINT NOT NULL,
  comment       TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (client, session_id, message_index),
  CONSTRAINT nxflo_agent_feedback_rating_check CHECK (rating IN (-1, 1))
);

CREATE INDEX IF NOT EXISTS idx_nxflo_agent_feedback_client_created
  ON nxflo_agent_feedback (client, created_at DESC);
`

// Telemetry pulse findings: deduped alert rows, one daily synthesis row, and
// queued postmortem tasks. Written by the pulse tick (src/core/telemetry/);
// client='__global__' for route-level findings that aren't workspace-scoped.
const TELEMETRY_PULSE_SQL = `
CREATE TABLE IF NOT EXISTS nxflo_telemetry_pulse (
  id           BIGSERIAL PRIMARY KEY,
  client       TEXT NOT NULL,
  kind         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'open',
  dedupe_key   TEXT NOT NULL,
  summary      TEXT NOT NULL,
  metrics      JSONB NOT NULL DEFAULT '{}',
  period_start TIMESTAMPTZ NOT NULL,
  period_end   TIMESTAMPTZ NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT nxflo_telemetry_pulse_kind_check
    CHECK (kind IN ('alert','daily','postmortem_task')),
  CONSTRAINT nxflo_telemetry_pulse_status_check
    CHECK (status IN ('open','notified','done','dismissed'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nxflo_telemetry_pulse_dedupe
  ON nxflo_telemetry_pulse (client, dedupe_key);
CREATE INDEX IF NOT EXISTS idx_nxflo_telemetry_pulse_open
  ON nxflo_telemetry_pulse (status, created_at DESC) WHERE status = 'open';
`

// Per-tenant website chat-widget config (opt-in enabled flag, instructions/
// guardrails, appearance). Additive + nullable; existing workspaces stay off.
const WORKSPACE_WIDGET_SQL = `
ALTER TABLE nxflo_workspaces
  ADD COLUMN IF NOT EXISTS widget JSONB;
`

// First-party behavioral pixel. Deliberately its own wide table (not folded
// into nxflo_capi_events): the pixel is high-volume raw telemetry with an
// explicit ~80-column analytical spine, while capi_events is a low-volume
// send-log. PII policy: email/phone arrive ALREADY SHA-256 hashed from the
// browser; the server stores the raw IP (inet — geo/fraud, retention-managed)
// plus its SHA-256 for stable pseudonymous joins after the raw IP is purged.
const PIXEL_EVENTS_SQL = `
CREATE TABLE IF NOT EXISTS nxflo_pixel_events (
  id BIGSERIAL PRIMARY KEY,
  -- identity
  event_id TEXT NOT NULL,
  client TEXT NOT NULL,
  site TEXT,
  visitor_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  page_view_id TEXT,
  seq INTEGER,
  occurred_at TIMESTAMPTZ NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- event
  event_type TEXT NOT NULL,
  event_name TEXT,
  event_value DOUBLE PRECISION,
  event_props JSONB NOT NULL DEFAULT '{}',
  -- page
  page_url TEXT,
  page_path TEXT,
  page_title TEXT,
  page_hostname TEXT,
  referrer TEXT,
  referrer_hostname TEXT,
  landing_page TEXT,
  gathered_from TEXT,
  -- attribution
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_content TEXT,
  utm_term TEXT,
  gclid TEXT,
  gbraid TEXT,
  wbraid TEXT,
  fbclid TEXT,
  msclkid TEXT,
  ttclid TEXT,
  li_fat_id TEXT,
  first_touch JSONB,
  -- network + hashed identity
  ip INET,
  ip_sha256 TEXT,
  email_sha256 TEXT,
  phone_sha256 TEXT,
  external_id TEXT,
  user_agent TEXT,
  -- device / platform
  platform TEXT,
  os TEXT,
  os_version TEXT,
  browser TEXT,
  browser_version TEXT,
  device_type TEXT,
  screen_w INTEGER,
  screen_h INTEGER,
  viewport_w INTEGER,
  viewport_h INTEGER,
  pixel_ratio DOUBLE PRECISION,
  touch_support BOOLEAN,
  language TEXT,
  languages TEXT,
  timezone TEXT,
  connection_type TEXT,
  device_memory DOUBLE PRECISION,
  hardware_concurrency INTEGER,
  -- engagement
  time_on_page_ms INTEGER,
  active_time_ms INTEGER,
  scroll_depth_pct INTEGER,
  max_scroll_px INTEGER,
  clicks_count INTEGER,
  rage_clicks INTEGER,
  form_starts INTEGER,
  form_field_focuses INTEGER,
  form_submits INTEGER,
  copy_events INTEGER,
  visibility_changes INTEGER,
  exit_intent BOOLEAN,
  -- performance
  ttfb_ms INTEGER,
  dom_ready_ms INTEGER,
  load_ms INTEGER,
  fcp_ms INTEGER,
  lcp_ms INTEGER,
  cls DOUBLE PRECISION,
  inp_ms INTEGER,
  -- consent / meta
  consent_state TEXT,
  do_not_track BOOLEAN,
  bot_suspect BOOLEAN,
  sdk_version TEXT
);

CREATE INDEX IF NOT EXISTS idx_nxflo_pixel_events_client_time
  ON nxflo_pixel_events (client, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_pixel_events_visitor
  ON nxflo_pixel_events (client, visitor_id, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_nxflo_pixel_events_session
  ON nxflo_pixel_events (client, session_id, occurred_at);

CREATE INDEX IF NOT EXISTS idx_nxflo_pixel_events_type
  ON nxflo_pixel_events (client, event_type, occurred_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nxflo_pixel_events_event_id
  ON nxflo_pixel_events (client, event_id);
`

// Per-workspace file store index (nxflo v3 Phase 1a). Bytes live on the
// `~/.nxflo/clients/<client>/files/` mount; this table serves every listing and
// caches text content so the editor never waits on FUSE. `version` is the
// optimistic-concurrency token the editor sends back as `baseVersion`.
const WORKSPACE_FILES_SQL = `
CREATE TABLE IF NOT EXISTS nxflo_workspace_files (
  client        TEXT NOT NULL,
  path          TEXT NOT NULL,
  name          TEXT NOT NULL,
  dir           TEXT NOT NULL DEFAULT '',
  kind          TEXT NOT NULL CHECK (kind IN ('file', 'dir')),
  size_bytes    BIGINT NOT NULL DEFAULT 0,
  sha256        TEXT,
  mime          TEXT,
  is_text       BOOLEAN NOT NULL DEFAULT FALSE,
  text_content  TEXT,
  version       INTEGER NOT NULL DEFAULT 1,
  updated_by    TEXT,
  source_repo   TEXT,
  source_ref    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (client, path)
);

CREATE INDEX IF NOT EXISTS idx_nxflo_workspace_files_dir
  ON nxflo_workspace_files (client, dir, name);

CREATE INDEX IF NOT EXISTS idx_nxflo_workspace_files_updated
  ON nxflo_workspace_files (client, updated_at DESC);
`

export interface PostgresSchemaMigration {
  id: string
  name: string
  sql: string
  rollback: string
  /**
   * Checksums of earlier wordings of this migration that ran the same
   * statements (a comment changed, nothing else). A database that recorded
   * one of them is up to date.
   */
  priorChecksums?: readonly string[]
}

export interface PostgresMigrationApplyResult {
  applied: Array<{ id: string; name: string; checksum: string; executionMs: number }>
  skipped: Array<{ id: string; name: string; checksum: string }>
  pending: Array<{ id: string; name: string; checksum: string }>
}

export interface PostgresMigrationStatus {
  tableReady: boolean
  latestMigrationId: string | null
  latestAppliedAt: string | null
  applied: Array<{ id: string; name: string; checksum: string; appliedAt: string }>
  pending: Array<{ id: string; name: string; checksum: string }>
}

export const POSTGRES_SCHEMA_MIGRATIONS: PostgresSchemaMigration[] = [
  {
    id: '0001',
    name: 'baseline_schema_20260513',
    sql: SCHEMA_SQL,
    rollback: 'No automatic rollback. This baseline is additive/idempotent. Roll back app code first, then manually drop only newly introduced objects after confirming no production data is needed.',
    priorChecksums: ['4a2f44d134d28f7d20d83a18ac5422683fe10f820f49e881f51eea305fad858a'],
  },
  {
    id: '0002',
    name: 'query_performance_indexes_20260513',
    sql: QUERY_PERFORMANCE_INDEXES_SQL,
    rollback: 'Drop the indexes from this migration if needed: idx_nxflo_session_entries_client_session_event_id, idx_nxflo_sessions_session_id, idx_nxflo_workflow_runs_client_workflow_started, idx_nxflo_workflows_nodes_gin, idx_nxflo_capi_events_client_zip_id, idx_nxflo_lead_dispositions_client_submitted_id.',
  },
  {
    id: '0003',
    name: 'audit_foundation_indexes_20260513',
    sql: AUDIT_FOUNDATION_INDEXES_SQL,
    rollback: 'Drop the indexes from this migration if needed: idx_nxflo_audit_log_workspace_action_ts, idx_nxflo_audit_log_target_ts.',
  },
  {
    id: '0004',
    name: 'workflow_policy_versioning_20260513',
    sql: WORKFLOW_POLICY_VERSIONING_SQL,
    rollback: 'Drop the columns from this migration if needed after confirming workflow policy history is no longer needed: nxflo_workflows.last_validated_policy_version, nxflo_workflows.last_policy_validated_at, nxflo_workflows.last_policy_failures, nxflo_workflow_runs.policy_version, nxflo_workflow_runs.policy_failures.',
  },
  {
    id: '0005',
    name: 'workflow_node_idempotency_20260513',
    sql: WORKFLOW_NODE_IDEMPOTENCY_SQL,
    rollback: 'Drop the workflow node attempt table if needed after confirming no idempotency history is required: nxflo_workflow_node_attempts.',
  },
  {
    id: '0006',
    name: 'workflow_run_idempotency_20260513',
    sql: WORKFLOW_RUN_IDEMPOTENCY_SQL,
    rollback: 'Drop the index and column from this migration if needed after confirming workflow retry dedupe history is no longer needed: idx_nxflo_workflow_runs_idempotency, nxflo_workflow_runs.idempotency_key.',
  },
  {
    id: '0007',
    name: 'workspace_rbac_20260513',
    sql: WORKSPACE_RBAC_SQL,
    rollback: 'Drop the workspace role index, check constraint, and column only after confirming no role assignments are needed: idx_nxflo_workspaces_role, nxflo_workspaces_role_check, nxflo_workspaces.role.',
  },
  {
    id: '0008',
    name: 'workflow_cost_ledger_20260513',
    sql: WORKFLOW_COST_LEDGER_SQL,
    rollback: 'Drop the workflow cost ledger table after exporting any needed spend history: nxflo_workflow_cost_entries.',
  },
  {
    id: '0009',
    name: 'workspace_seats_20260514',
    sql: WORKSPACE_SEATS_SQL,
    rollback: 'Drop workspace seat invite/user tables and auth session user index/column only after exporting any needed team identity history: nxflo_workspace_seat_invites, nxflo_workspace_users, idx_nxflo_auth_sessions_user, nxflo_auth_sessions.user_id.',
  },
  {
    id: '0010',
    name: 'crm_foundation_20260514',
    sql: CRM_FOUNDATION_SQL,
    rollback: 'Drop CRM foundation tables only after exporting customer relationship data: nxflo_crm_sync_cursors, nxflo_crm_external_links, nxflo_crm_timeline_events, nxflo_crm_activities, nxflo_crm_deals, nxflo_crm_stages, nxflo_crm_pipelines, nxflo_crm_contacts, nxflo_crm_companies.',
  },
  {
    id: '0011',
    name: 'crm_owner_custom_fields_20260514',
    sql: CRM_OWNER_CUSTOM_FIELDS_SQL,
    rollback: 'Drop CRM owner/custom-field indexes, constraints, and columns only after confirming no customer CRM owner/custom-field data is needed: idx_nxflo_crm_contacts_client_owner, idx_nxflo_crm_deals_client_owner, idx_nxflo_crm_contacts_custom_fields_gin, idx_nxflo_crm_deals_custom_fields_gin, nxflo_crm_contacts.owner_user_id, nxflo_crm_contacts.custom_fields, nxflo_crm_deals.owner_user_id, nxflo_crm_deals.custom_fields.',
  },
  {
    id: '0012',
    name: 'meta_ads_write_idempotency_20260514',
    sql: META_ADS_WRITE_REQUESTS_SQL,
    rollback: 'Drop Meta Ads write idempotency rows only after confirming no create-campaign retry history is needed: nxflo_meta_ads_write_requests.',
  },
  {
    id: '0013',
    name: 'memory_list_indexes_20260515',
    sql: MEMORY_LIST_INDEXES_SQL,
    rollback: 'Drop the memory list index if needed: idx_nxflo_memory_files_client_type_updated.',
  },
  {
    id: '0014',
    name: 'landing_page_analytics_20260518',
    sql: LANDING_PAGE_ANALYTICS_SQL,
    rollback: 'Drop landing page analytics only after exporting pageview history: nxflo_landing_page_views.',
  },
  {
    id: '0015',
    name: 'integration_token_status_20260519',
    sql: INTEGRATION_TOKEN_STATUS_SQL,
    rollback: 'Drop the integration health columns and index: ALTER TABLE nxflo_integration_tokens DROP COLUMN connection_status, DROP COLUMN last_checked_at, DROP COLUMN last_error; DROP INDEX idx_nxflo_integration_tokens_status.',
  },
  {
    id: '0016',
    name: 'agent_invocations_20260522',
    sql: AGENT_INVOCATIONS_SQL,
    rollback: 'Drop the agent invocation table and its 5 supporting indexes only after exporting cross-session specialist recall history: DROP TABLE nxflo_agent_invocations CASCADE.',
  },
  {
    id: '0017',
    name: 'stateful_coordination_20260602',
    sql: STATEFUL_COORDINATION_SQL,
    rollback: 'Drop the session-lease table only after confirming no instances are running with NXFLO_STATEFUL_COORDINATION enabled: DROP TABLE nxflo_session_leases. It is ephemeral runtime state (TTL-bounded) — no durable data is lost.',
  },
  {
    id: '0018',
    name: 'booking_foundation_20260612',
    sql: BOOKING_FOUNDATION_SQL,
    rollback: 'Drop booking tables only after exporting booking + automation history: DROP TABLE nxflo_booking_automations, nxflo_booking_events, nxflo_bookings CASCADE. Additive — no existing tables are altered.',
  },
  {
    id: '0019',
    name: 'agent_feedback_20260612',
    sql: AGENT_FEEDBACK_SQL,
    rollback: 'Drop the feedback table only after exporting any needed agent-quality history: DROP TABLE nxflo_agent_feedback. Additive — no existing tables are altered.',
  },
  {
    id: '0020',
    name: 'telemetry_pulse_20260612',
    sql: TELEMETRY_PULSE_SQL,
    rollback: 'Drop the pulse table only after exporting any open postmortem tasks: DROP TABLE nxflo_telemetry_pulse. Additive — no existing tables are altered.',
  },
  {
    id: '0021',
    name: 'workspace_widget_config_20260617',
    sql: WORKSPACE_WIDGET_SQL,
    rollback: 'Drop the column from this migration if needed after confirming no tenant widget config is needed: nxflo_workspaces.widget. Additive, nullable — existing rows are unaffected.',
  },
  {
    id: '0022',
    name: 'pixel_events_20260901',
    sql: PIXEL_EVENTS_SQL,
    rollback: 'Drop the pixel table only after exporting any behavioral data still needed: DROP TABLE nxflo_pixel_events. Additive — no existing tables are altered.',
  },
  {
    id: '0023',
    name: 'pixel_events_identity_geo_20260902',
    sql: `
ALTER TABLE nxflo_pixel_events ADD COLUMN IF NOT EXISTS contact_name TEXT;
ALTER TABLE nxflo_pixel_events ADD COLUMN IF NOT EXISTS contact_phone TEXT;
ALTER TABLE nxflo_pixel_events ADD COLUMN IF NOT EXISTS geo_country TEXT;
ALTER TABLE nxflo_pixel_events ADD COLUMN IF NOT EXISTS geo_region TEXT;
ALTER TABLE nxflo_pixel_events ADD COLUMN IF NOT EXISTS geo_city TEXT;
ALTER TABLE nxflo_pixel_events ADD COLUMN IF NOT EXISTS geo_lat DOUBLE PRECISION;
ALTER TABLE nxflo_pixel_events ADD COLUMN IF NOT EXISTS geo_lng DOUBLE PRECISION;
`,
    rollback: 'ALTER TABLE nxflo_pixel_events DROP COLUMN contact_name/contact_phone/geo_country/geo_region/geo_city/geo_lat/geo_lng. Additive, nullable — existing rows are unaffected.',
  },
  {
    id: '0024',
    name: 'memory_embedding_ann_index_20260902',
    sql: EMBEDDING_SCHEMA_SQL,
    rollback: 'Drop the ANN index if needed (semantic search falls back to sequential scan): DROP INDEX idx_nxflo_memory_embedding. The embedding/embedded_at columns predate this migration and stay.',
  },
  {
    id: '0025',
    name: 'workspace_files_20260908',
    sql: WORKSPACE_FILES_SQL,
    rollback: 'The index only mirrors bytes that stay on the files/ mount; rebuild it any time with POST /api/files/reindex. To roll back: DROP TABLE nxflo_workspace_files. Cached text_content is a copy of what is on disk — nothing is lost.',
  },
]

let pool: InstanceType<typeof Pool> | null = null
let schemaReady = false

export interface PostgresPoolStats {
  enabled: boolean
  initialized: boolean
  totalCount: number
  idleCount: number
  waitingCount: number
  max: number
}

export interface PostgresHealthResult {
  enabled: boolean
  ok: boolean
  latencyMs: number
  error?: string
  migrations?: PostgresMigrationStatus
}

export interface DbMemoryFile {
  fileName: string
  name: string
  type: string
  content: string
  summary: string | null
  updatedAt: string
}

export interface DbSessionMeta {
  id: string
  createdAt: string
  lastPrompt: string | null
}

export interface DbCostTotals {
  totalCostUsd: number
  byModel: Record<string, number>
}

export function isPostgresStorageEnabled(): boolean {
  if (Boolean(process.env.NXFLO_PG_DSN || process.env.DATABASE_URL)) return true
  return Boolean(process.env.PGHOST && process.env.PGDATABASE)
}

function parseHostFromConnectionString(connectionString: string): string | undefined {
  try {
    const parsed = new URL(connectionString)
    const hostParam = parsed.searchParams.get('host')?.trim()
    if (hostParam) return hostParam
    if (parsed.hostname) return parsed.hostname
  } catch {
    // Ignore parse failures for non-URL DSN formats.
  }
  return undefined
}

function isLocalPgHost(host: string): boolean {
  const normalized = host.trim().toLowerCase()
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1' || normalized === '[::1]'
}

function isUnixSocketHost(host: string): boolean {
  return host.trim().startsWith('/')
}

function shouldRequirePgSsl(host: string | undefined): boolean {
  if (!host) return process.env.NODE_ENV === 'production'
  if (isUnixSocketHost(host)) return false
  return !isLocalPgHost(host)
}

function resolvePgSslConfig(connectionString: string | undefined, hostHint: string | undefined): { ssl: PgSslConfig; enabled: boolean } {
  const explicit = process.env.NXFLO_PG_SSL?.trim()
  if (explicit === '1') return { ssl: { rejectUnauthorized: false }, enabled: true }
  if (explicit === '0') return { ssl: undefined, enabled: false }

  if (connectionString) {
    if (/sslmode=(require|verify-ca|verify-full)/i.test(connectionString)) {
      return { ssl: { rejectUnauthorized: false }, enabled: true }
    }
    if (/sslmode=(disable|allow|prefer)/i.test(connectionString)) {
      return { ssl: undefined, enabled: false }
    }
  }

  if (process.env.NODE_ENV === 'production' && shouldRequirePgSsl(hostHint)) {
    return { ssl: { rejectUnauthorized: false }, enabled: true }
  }
  return { ssl: undefined, enabled: false }
}

function assertSecurePgConfig(sslEnabled: boolean, hostHint: string | undefined): void {
  if (process.env.NODE_ENV !== 'production') return
  if (sslEnabled) return
  if (!shouldRequirePgSsl(hostHint)) return
  if (process.env.NXFLO_ALLOW_INSECURE_PG === '1') return
  throw new Error('Refusing insecure PostgreSQL connection in production. Enable TLS via NXFLO_PG_SSL=1, add sslmode=require to DSN, or set NXFLO_ALLOW_INSECURE_PG=1 to bypass.')
}

// Conservative default: db-f1-micro caps total connections at ~25 (and reserves
// ~3 for superuser → ~22 usable), shared across up to 3 Cloud Run instances. pg
// defaults to 10/process silently, which can saturate the server under
// multi-instance load. 6/process × 3 instances = 18, leaving real headroom under
// 22 even during a connection-heavy cold start (migration init + background
// loops + SSE pollers). Override via PGMAX when running on a larger instance.
const DEFAULT_PG_POOL_MAX = 6

export function resolvePgPoolMax(): number {
  const raw = process.env.PGMAX
  if (raw === undefined || raw.trim() === '') return DEFAULT_PG_POOL_MAX
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_PG_POOL_MAX
  return Math.floor(parsed)
}

function getPool(): InstanceType<typeof Pool> {
  if (!pool) {
    if (process.env.NXFLO_PG_DSN || process.env.DATABASE_URL) {
      const connectionString = process.env.NXFLO_PG_DSN || process.env.DATABASE_URL
      if (!connectionString) {
        throw new Error('Postgres enabled but no connection string was provided.')
      }
      const hostHint = parseHostFromConnectionString(connectionString)
      const sslConfig = resolvePgSslConfig(connectionString, hostHint)
      assertSecurePgConfig(sslConfig.enabled, hostHint)
      pool = new Pool({
        connectionString,
        ssl: sslConfig.ssl,
        max: resolvePgPoolMax(),
        connectionTimeoutMillis: 10000,
        // Kill a runaway query (e.g. a wedged SSE poll) so it can't pin a scarce
        // db-f1-micro connection forever. Schema DDL is exempted via SET LOCAL in
        // applyPostgresSchemaMigrations, so a slow migration isn't affected.
        statement_timeout: 15000,
        // Reap idle clients so a scale-out burst's connections return to the DB
        // instead of squatting scarce db-f1-micro slots.
        idleTimeoutMillis: 30000,
        // Free a connection (and any locks it holds) if a transaction is left
        // idle-in-transaction. 60s is generous enough never to abort a real
        // migration (which runs statements back-to-back, not idle).
        idle_in_transaction_session_timeout: 60000,
      })
      return pool
    }

    const host = process.env.PGHOST
    if (!host) {
      throw new Error('Postgres enabled but PGHOST was not provided.')
    }
    const sslConfig = resolvePgSslConfig(undefined, host)
    assertSecurePgConfig(sslConfig.enabled, host)
    pool = new Pool({
      host,
      port: Number(process.env.PGPORT || '5432'),
      database: process.env.PGDATABASE || 'postgres',
      user: process.env.PGUSER || process.env.USER || 'postgres',
      password: process.env.PGPASSWORD,
      ssl: sslConfig.ssl,
      max: resolvePgPoolMax(),
      connectionTimeoutMillis: 10000,
      // See the DSN branch above — bound runaway queries, reap idle clients, and
      // bound stuck txns so scarce db-f1-micro connections don't get squatted.
      statement_timeout: 15000,
      idleTimeoutMillis: 30000,
      idle_in_transaction_session_timeout: 60000,
    })
  }
  return pool
}

/**
 * Gracefully close the connection pool on shutdown so Cloud SQL connections are
 * released cleanly (rather than orphaned when the instance is SIGKILLed on
 * scale-in). Idempotent: a no-op when no pool has been created. Resets the
 * schema-ready flag so a subsequent getPool() re-initializes from scratch.
 */
export async function closePool(): Promise<void> {
  if (!pool) return
  const closing = pool
  pool = null
  schemaReady = false
  schemaReadyPromise = null
  await closing.end()
}

function checksumSql(sql: string): string {
  return createHash('sha256').update(sql).digest('hex')
}

async function ensureMigrationsTable(client: DbSessionClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS nxflo_schema_migrations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      execution_ms INTEGER NOT NULL DEFAULT 0
    );
  `)
}

function pendingMigrations(applied: Map<string, string>): PostgresMigrationApplyResult['pending'] {
  return POSTGRES_SCHEMA_MIGRATIONS
    .filter((migration) => !applied.has(migration.id))
    .map((migration) => ({
      id: migration.id,
      name: migration.name,
      checksum: checksumSql(migration.sql),
    }))
}

export async function applyPostgresSchemaMigrations(
  client: DbSessionClient,
  opts?: { dryRun?: boolean },
): Promise<PostgresMigrationApplyResult> {
  // Exempt schema DDL from the pool-wide statement_timeout — a migration can
  // legitimately run far longer than a normal query. Keep it bounded on lock
  // acquisition (lock_timeout) so a migration can't hang the boot forever behind
  // a long-running query. SET LOCAL scopes to the surrounding transaction only;
  // both callers (ensureSchema, runPostgresSchemaMigrations) hold the advisory
  // lock BEFORE this runs, so lock_timeout never affects cross-instance
  // serialization. Outside a transaction this is a harmless no-op (a warning).
  await client.query("SET LOCAL statement_timeout = '0'; SET LOCAL lock_timeout = '3s'")
  await ensureMigrationsTable(client)
  const existing = await client.query<{ id: string; name: string; checksum: string }>(
    'SELECT id, name, checksum FROM nxflo_schema_migrations ORDER BY id',
  )
  const appliedChecksums = new Map(existing.rows.map((row) => [row.id, row.checksum]))
  const applied: PostgresMigrationApplyResult['applied'] = []
  const skipped: PostgresMigrationApplyResult['skipped'] = []

  for (const migration of POSTGRES_SCHEMA_MIGRATIONS) {
    const checksum = checksumSql(migration.sql)
    const existingChecksum = appliedChecksums.get(migration.id)
    if (existingChecksum) {
      if (existingChecksum !== checksum && !migration.priorChecksums?.includes(existingChecksum)) {
        throw new Error(`Postgres schema migration ${migration.id} checksum mismatch. Create a new migration instead of editing an applied one.`)
      }
      skipped.push({ id: migration.id, name: migration.name, checksum })
      continue
    }

    if (opts?.dryRun) continue
    const startedAt = Date.now()
    await client.query(migration.sql)
    const executionMs = Date.now() - startedAt
    await client.query(
      'INSERT INTO nxflo_schema_migrations (id, name, checksum, execution_ms) VALUES ($1, $2, $3, $4)',
      [migration.id, migration.name, checksum, executionMs],
    )
    applied.push({ id: migration.id, name: migration.name, checksum, executionMs })
    appliedChecksums.set(migration.id, checksum)
  }

  return {
    applied,
    skipped,
    pending: pendingMigrations(appliedChecksums),
  }
}

export async function runPostgresSchemaMigrations(opts?: { dryRun?: boolean }): Promise<PostgresMigrationApplyResult> {
  const client = await (getPool() as ConnectablePool).connect()
  try {
    await client.query('BEGIN')
    try {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('nxflo-schema'))")
      const result = await applyPostgresSchemaMigrations(client, opts)
      await client.query(opts?.dryRun ? 'ROLLBACK' : 'COMMIT')
      return result
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw err
    }
  } finally {
    client.release()
  }
}

export async function getPostgresMigrationStatus(): Promise<PostgresMigrationStatus> {
  const db = getPool()
  const table = await db.query<{ exists: string | null }>(
    "SELECT to_regclass('public.nxflo_schema_migrations')::text AS exists",
  )
  if (!table.rows[0]?.exists) {
    return {
      tableReady: false,
      latestMigrationId: null,
      latestAppliedAt: null,
      applied: [],
      pending: POSTGRES_SCHEMA_MIGRATIONS.map((migration) => ({
        id: migration.id,
        name: migration.name,
        checksum: checksumSql(migration.sql),
      })),
    }
  }

  const rows = await db.query<{ id: string; name: string; checksum: string; applied_at: string }>(
    'SELECT id, name, checksum, applied_at FROM nxflo_schema_migrations ORDER BY id',
  )
  const applied = rows.rows.map((row) => ({
    id: row.id,
    name: row.name,
    checksum: row.checksum,
    appliedAt: row.applied_at,
  }))
  const appliedChecksums = new Map(applied.map((row) => [row.id, row.checksum]))
  const latest = applied.at(-1)
  return {
    tableReady: true,
    latestMigrationId: latest?.id ?? null,
    latestAppliedAt: latest?.appliedAt ?? null,
    applied,
    pending: pendingMigrations(appliedChecksums),
  }
}

export function getPostgresPoolStats(): PostgresPoolStats {
  if (!isPostgresStorageEnabled()) {
    return {
      enabled: false,
      initialized: false,
      totalCount: 0,
      idleCount: 0,
      waitingCount: 0,
      max: 0,
    }
  }
  if (!pool) {
    return {
      enabled: true,
      initialized: false,
      totalCount: 0,
      idleCount: 0,
      waitingCount: 0,
      max: resolvePgPoolMax(),
    }
  }
  const stats = pool as PoolWithStats
  return {
    enabled: true,
    initialized: true,
    totalCount: stats.totalCount ?? 0,
    idleCount: stats.idleCount ?? 0,
    waitingCount: stats.waitingCount ?? 0,
    max: typeof stats.options?.max === 'number' ? stats.options.max : 0,
  }
}

export async function checkPostgresHealth(): Promise<PostgresHealthResult> {
  const enabled = isPostgresStorageEnabled()
  const startedAt = Date.now()
  if (!enabled) {
    return {
      enabled: false,
      ok: false,
      latencyMs: 0,
      error: 'Postgres storage is disabled.',
    }
  }
  try {
    const db = getPool()
    await db.query('SELECT 1')
    const migrations = await getPostgresMigrationStatus().catch((err) => ({
      tableReady: false,
      latestMigrationId: null,
      latestAppliedAt: null,
      applied: [],
      pending: POSTGRES_SCHEMA_MIGRATIONS.map((migration) => ({
        id: migration.id,
        name: migration.name,
        checksum: checksumSql(migration.sql),
      })),
      error: err instanceof Error ? err.message : 'Migration status check failed.',
    }))
    return {
      enabled: true,
      ok: true,
      latencyMs: Date.now() - startedAt,
      migrations,
    }
  } catch (err) {
    return {
      enabled: true,
      ok: false,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : 'Postgres health check failed.',
    }
  }
}

let schemaReadyPromise: Promise<void> | null = null

async function ensureSchema(): Promise<void> {
  if (schemaReady) return
  // Single-flight: concurrent first callers share the same DDL run. Without this
  // every new connection racing for `withDbClient` during cold start would fire
  // its own CREATE TABLE / ALTER TABLE batch, which has caused ALTER-table
  // deadlocks (40P01) in the past.
  if (schemaReadyPromise) return schemaReadyPromise
  schemaReadyPromise = (async () => {
    // Use a dedicated physical connection — advisory locks and BEGIN/COMMIT
    // only work correctly within a single session. Pool.query() may route
    // successive calls to different backends.
    const client = await (getPool() as ConnectablePool).connect()
    try {
      // pg_advisory_xact_lock serializes DDL across *processes* (different
      // daemon instances, Cloud Run cold starts landing on the same DB).
      // Released automatically when the transaction commits or rolls back.
      await client.query('BEGIN')
      try {
        await client.query("SELECT pg_advisory_xact_lock(hashtext('nxflo-schema'))")
        await applyPostgresSchemaMigrations(client)
        await client.query('COMMIT')
        schemaReady = true
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        throw err
      }
    } finally {
      client.release()
    }
  })()
  try {
    await schemaReadyPromise
  } finally {
    schemaReadyPromise = null
  }
}

export async function withDbClient<T>(fn: (db: InstanceType<typeof Pool>) => Promise<T>): Promise<T> {
  const db = getPool()
  await ensureSchema()
  return fn(db)
}

/**
 * Holds a single physical connection for the entire callback. Required when
 * the body relies on per-connection state — e.g., pg advisory locks (acquired
 * via `pg_try_advisory_lock` are released only by the same connection or when
 * it closes). `withDbClient` uses the pool and can hand out different physical
 * connections across queries, which would silently fail to release a lock.
 */
export async function withDbSession<T>(
  fn: (client: DbSessionClient) => Promise<T>,
  opts?: { skipSchema?: boolean },
): Promise<T> {
  if (!opts?.skipSchema) await ensureSchema()
  const client = await (getPool() as ConnectablePool).connect()
  try {
    return await fn(client)
  } finally {
    client.release()
  }
}

export function normalizeClientKey(client: string): string {
  return client.trim().toLowerCase()
}

export async function getClientsFromDb(): Promise<string[]> {
  return withDbClient(async (db) => {
    const result = await db.query<{ client: string }>(
      'SELECT DISTINCT client FROM nxflo_sessions UNION SELECT DISTINCT client FROM nxflo_memory_files UNION SELECT DISTINCT client FROM nxflo_integration_tokens ORDER BY 1',
    )
    return result.rows.map(r => r.client)
  })
}
