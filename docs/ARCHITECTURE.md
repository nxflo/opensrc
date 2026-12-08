# Architecture

nxflo is a marketing AI agent platform written in TypeScript for Bun. It has four entry points:

- **Daemon** (`src/apps/daemon/run.ts`) — the core runtime. It serves the HTTP API, the chat WebSocket and the web app, and a Unix socket for the CLI.
- **CLI** (`src/apps/cli/index.ts`, the `nxflo` binary) — terminal chat and local workspace utilities.
- **MCP server** (`src/apps/mcp/index.ts`) — exposes the tool registry, brand memory and prompts to MCP clients over stdio.
- **Web app** (`src/apps/web/main.tsx`) — a React single-page app served by the daemon.

For the reasons behind the safety model, read [DECISIONS.md](DECISIONS.md) and [SAFETY_ARCHITECTURE.md](SAFETY_ARCHITECTURE.md).

## Commands

```bash
bun run dev              # Run the CLI from src/ (src/apps/cli/index.ts)
bun run dev:daemon       # Run the daemon from src/ (src/apps/daemon/run.ts)
bun run dev:mcp          # Run the MCP server from src/ (src/apps/mcp/index.ts); needs NXFLO_TOKEN
bun run build            # Build all: web → dist/web/, CLI → dist/cli/, daemon → dist/daemon/, MCP → dist/mcp/
bun run build:web        # Build the React app only → dist/web/ (includes Tailwind). The daemon serves dist/web.
bun run verify:web:prod  # Assert dist/web is production React, not dev-runtime output
bun run audit:web:bundle # Check the initial bundle size budget and that the Dockerfile uses the same split build
bun run preview:web      # Build and serve the production bundle locally through the daemon
bun run docker:local     # Build and run the production Docker image locally
bun run smoke:browser    # Production-bundle browser journeys through Playwright
bun run typecheck        # tsc --noEmit
bun run lint             # Biome on changed files
bun run lint:fix         # Biome with auto-fix on changed files
bun run test             # Run tests (bun test via scripts/test-runner.sh; log at .nxflo-test/latest.log)
bun test test/<name>.test.ts   # Run a single test file
bun run test:watch       # Watch mode for tests
bun run test:tail        # Tail the latest test log
bun run verify:widget    # Focused tests for the public chat widget
bun run skills:validate  # Codex skill export + skills-corpus drift and tool-grant checks
bun run skills:export    # Export Codex skills to ~/.codex/skills
bun run smoke:skills     # Assert markdown skills load from src/core/skills/vault-skills
bun run eval             # Agent eval harness (eval/harness/run.ts); defaults to USE_OPENROUTER=1
bun run eval:case        # Single eval case (--case <id>)
bun run eval:baseline    # Refresh eval/baseline.json
bun run scripts/rag-ingest.ts [--apply]   # Knowledge index ingest; plans by default
bun run scripts/rag-eval.ts               # Retrieval eval against eval/rag-retrieval.json (gate ≥85%)
```

All `dist/` output uses `--target bun` (CLI, daemon, MCP) or `--target browser` (web). The CLI, daemon and MCP server require Bun to run.

### Data and operations scripts

```bash
bun run migrate:postgres-schema    # Apply Postgres schema migrations (--status, --dry-run)
bun run migrate:postgres-storage   # Copy filesystem data into Postgres (--verify, --dry-run)
bun run ops:retention:dry-run      # Preview retention cleanup (see docs/DATA_RETENTION.md)
bun run ops:retention:apply -- --yes   # Execute retention cleanup
bun run ops:verify:lead-crm        # Check that a website lead reached a workspace CRM
bun run ops:verify:booqable        # Verify the Booqable booking pipeline (simulated by default)
bun run ops:set-meta-ad-account    # Store a workspace's preferred Meta ad account
bun run errors:tail                # Recent rows from nxflo_error_log (errors:watch to follow)
bun run security:scan              # Scan the repo for committed credentials
bun run security:smoke             # Auth/security route checks against NXFLO_SMOKE_BASE_URL
bun run security:review-diff       # LLM-backed security review of the uncommitted diff
bun run hooks:install              # Install the commit-msg hook (Conventional Commits)
bun run release                    # Bump version from Conventional Commits, write CHANGELOG, tag
bun run pr <slug>                  # Cut a branch from origin/main for a pull request
```

## Project Structure

```text
src/
  apps/           # Entry points — each is a separate runtime surface
    cli/          # Commander.js CLI
    daemon/       # Bun.serve daemon (HTTP + WebSocket) and Unix socket server
    mcp/          # MCP server — exposes tools, memory resources, and prompts
    web/          # React SPA (browser target, served by the daemon)
    ui/           # Ink/React terminal UI (used by the CLI)
  core/           # Business logic — the marketing agent domain
    agent/        # System prompt builder and prompt cache
    agents/       # 16 agent type definitions + multi-turn runner
    auth/         # Workspace tokens, OAuth state, passwords, session tokens, invites, seats, RBAC
    bookings/     # Booking automations (transactional email)
    briefing/     # Optional briefing loaded from a markdown vault
    context/      # Context compaction
    coordination/ # Cross-instance session leases (behind a flag)
    files/        # Per-workspace file store
    geo/          # IP geo lookup
    integrations/ # Ad platforms, Google apps, CAPI (Meta/GA4), GTM, Stripe, email, WordPress, Pipedrive, Booqable, ADCP, ElevenLabs, webhooks
    intel/        # Geo intel surface — Overpass/Census/ORS proxies, cache, snapshots, market/vertical configs
    knowledge/    # Knowledge retrieval (Pinecone)
    mcp/          # MCP client — external server config, connection, tool registration
    memory/       # Client memory (brand voice, personas, offers, competitors) + taxonomy
    observability/ # Safety metrics
    pricing/      # Tier and budget policy
    privacy/      # Retention policy and cleanup
    session/      # Session storage (JSONL), cost tracking, budgets, export
    skills/       # Skill registry — builtin/ (TypeScript), vault-skills/ (markdown), markdownLoader, postConditions
    storage/      # PostgreSQL backend (postgres/) + filesystem fallback policy
    teams/        # Multi-agent orchestration — task queue, agent pool, message bus, shared memory
    telemetry/    # Telemetry pulse
    tools/        # Tool registry, executor, 144 tools
    workflows/    # Workflow engine — types, runner, scheduler, policy, node catalog, idempotency, durability
  shared/         # Generic utilities — no business logic
    config/       # Constants, paths, feature flags, deployment settings, API key management
    utils/        # Retry with exponential backoff, client IP
```

Repo root surfaces beyond `src/`:

- `agents/` — `configs/orchestrator.md` is the live orchestrator persona, loaded by `loadOrchestratorPromptBody()` in `src/core/agents/orchestratorPrompt.ts`. `ROUTING.md` is the routing table. See [agents/README.md](../agents/README.md).
- `skills/nxflo-search-schema/` — a Codex/Claude-format skill for schema and AEO work. The daemon does not load it.
- `skills-corpus/` — canonical source for the operating skills; `bun run skills:corpus:export` copies them to `src/core/skills/vault-skills/`.
- `eval/` — agent eval harness (`cases/`, `harness/`, `baseline.json`) and the retrieval golden set (`rag-retrieval.json`).
- `smoke/browser/` — Playwright production-bundle browser smoke suite.
- `cloud-functions/google-calendar-sync/` — optional Cloud Function for Google Calendar sync.
- `cloud/monitoring/` — log-based metrics, dashboard and alert definitions, applied with `scripts/apply-monitoring.sh`.
- `scripts/` — development, migration, smoke and release scripts.

`src/` is the blueprint. Anything outside `src/` is either explicitly loaded by something in `src/` (today: `agents/configs/orchestrator.md`) or is documentation, tooling or scratch. Before adding a config file outside `src/`, prove there is a code path that reads it.

**Layer rules:**

- `shared/` imports nothing from `core/` or `apps/`
- `core/` imports from `shared/` and other `core/` modules
- `apps/` imports from `core/` and `shared/`

## Runtime

### Daemon

[src/apps/daemon/index.ts](../src/apps/daemon/index.ts) registers default agent hooks and loads markdown skills, then starts two servers:

1. **Unix socket server** ([src/apps/daemon/server.ts](../src/apps/daemon/server.ts)) — newline-delimited JSON over `/tmp/nxflo-daemon.sock` (`NXFLO_SOCKET_PATH`). Used by the CLI. It has no authentication; it relies on local file permissions.
2. **HTTP server** ([src/apps/daemon/webServer.ts](../src/apps/daemon/webServer.ts)) — Bun.serve on `PORT` (default 3001). WebSocket chat, REST API, and static serving of `dist/web`. Route logic lives in 33 modules under `src/apps/daemon/routes/`; `webServer.ts` composes them, and `routeDispatcher.ts` / `routeSteps.ts` fix their order.

It also connects any external MCP servers configured in `$NXFLO_HOME/mcp.json` (see `mcp.example.json`) and writes its PID to `/tmp/nxflo-daemon.pid` (`NXFLO_PID_PATH`).

`handleMessage()` in `server.ts` dispatches `ping`, `chat`, `create_session`, `list_sessions`, `load_session` and `interrupt`. [src/apps/daemon/sessions.ts](../src/apps/daemon/sessions.ts) tracks live sessions with an `AbortController` each and evicts sessions idle for more than 2 hours.

The message protocol is in [src/apps/daemon/protocol.ts](../src/apps/daemon/protocol.ts).

### MCP server

[src/apps/mcp/index.ts](../src/apps/mcp/index.ts) is a standalone MCP server scoped to one workspace by `NXFLO_TOKEN`. It publishes every registry tool except the five orchestration tools (`agent`, `skill`, `team`, `consult_oracle`, `request_clarification`) and the three superuser-only cloud tools (`src/apps/mcp/skipTools.ts`), two memory resources (`nxflo://memory`, `nxflo://memory/{file}`), and four prompts (`campaign`, `audit`, `onboard`, `seo-index`). See [integrations/mcp/setup.md](integrations/mcp/setup.md).

[src/core/mcp/](../src/core/mcp/) is the MCP client side: `config.ts` loads `mcp.json` (stdio, `sse` or `http` transports), `client.ts` wraps a connection, and `manager.ts` makes external MCP tools appear alongside native tools. Setting `SYNTER_API_KEY` adds a built-in Synter server.

## Agent System

**System prompt** ([src/core/agent/systemPrompt.ts](../src/core/agent/systemPrompt.ts)) — built per request from client memory plus a connected-integrations manifest ([src/core/integrations/manifest.ts](../src/core/integrations/manifest.ts)), so the model knows which tools will succeed.

**Agent loop** ([src/apps/daemon/agentRunner.ts](../src/apps/daemon/agentRunner.ts)):

1. Check the kill switch (`NXFLO_API_DISABLED`) and the workspace's monthly budget cap.
2. Resolve or create the session and load its history.
3. Compact when the conversation approaches 80% of the 200K-token context window.
4. Stream the response and dispatch tool calls through `executeToolBatch()`.
5. Loop until the model stops asking for tools. The orchestrator stops at `NXFLO_ORCHESTRATOR_MAX_TURNS` (default 24) and saves a recovery note to client memory.

**Orchestrator** — web chat turns run as an orchestrator with a small tool set: a core set (`agent`, `team`, `consult_oracle`, `request_clarification`, `skill`, `get_brand_voice`, `get_personas`, `retrieve_knowledge`) plus domain bundles picked by a keyword scan of the last three user messages (`ORCHESTRATOR_CORE_TOOL_NAMES` and `ORCHESTRATOR_DOMAIN_BUNDLES` in `src/core/tools/index.ts`). Domain work is delegated to specialists. For hard decisions it can call `consult_oracle`, a one-shot Opus call limited to 4096 tokens and 5 calls per session (`NXFLO_ORACLE_MAX_TOKENS`, `NXFLO_ORACLE_MAX_CALLS_PER_SESSION`). See D-031.

**Agent types** ([src/core/agents/](../src/core/agents/)):

- `AgentDefinition` has `agentType`, `whenToUse`, `tools` (allowlist), `model` and `maxTurns`.
- 16 built-in types in `src/core/agents/builtin/`: `general`, `researcher`, `copywriter`, `analyst`, `media_buyer`, `content_strategist`, `ops_engineer`, `integrations_manager`, `workspace_ops`, `seo_specialist`, `lifecycle_manager`, `product_marketer`, `social_manager`, `pr_specialist`, `brand_guardian`, `revops_analyst`. Most allow 5 turns; `integrations_manager` allows 8 and `workspace_ops` 6. The list is `AGENT_TYPE_NAMES` in `src/core/agents/types.ts`; the definitions map is in `src/core/agents/runner.ts`.
- The copywriter runs on Sonnet (`sonnetAgentModel()`); the others use the subagent model.

**Teams** ([src/core/teams/](../src/core/teams/)) — the `Team` class runs a dependency-aware task graph with an agent pool, message bus, task queue and shared memory. Limits: `NXFLO_TEAM_MAX_CONCURRENT` (default 6) and `NXFLO_TEAM_MAX_API_CALLS` (default 120).

**Tool system** ([src/core/tools/](../src/core/tools/)):

- `MarketingTool<T>` with Zod input validation, `isConcurrencySafe()` and `isReadOnly()`.
- `ToolRegistry` with `register()`, `dispatch()` and `getAnthropicTools()`. `registerTools()` in `src/core/tools/index.ts` registers 144 tools.
- `executeToolBatch()` runs concurrency-safe tools in parallel (up to 10) and the rest serially.
- `defineTool()` generates the Anthropic tool schema from the Zod schema.
- In web chat, the orchestrator's own call to a tool in `APPROVAL_REQUIRED_TOOLS` (`src/apps/daemon/toolApprovals.ts`: external writes such as Gmail send, GTM publish, Meta campaign writes and CAPI sends) is refused. An `agent` dispatch, or a `skill` dispatch other than a prompt-only skill, goes ahead only by using up a write approval that the server recorded from the second model's verdict (`src/apps/daemon/oracleApprovals.ts`: one use, 60 seconds). A slash command that runs one of those tools directly waits for a human approval, which expires after 10 minutes. Role checks map some tools to workspace permissions (`TOOL_PERMISSION_MAP` in `src/core/auth/rbac.ts`). Terminal chat and MCP calls go through neither the approvals nor the role checks (see [integrations/mcp/setup.md](integrations/mcp/setup.md)).
- Example creative tool: `narrate` ([src/core/tools/narrate.ts](../src/core/tools/narrate.ts)) generates MP3 voiceovers through ElevenLabs with voice presets (`nova`, `rachel`, `adam`, `bella`, `antoni`, `josh`) or a raw `voice_id`.

**Skills** ([src/core/skills/](../src/core/skills/)):

- `SkillRegistry` (`registry.ts`) with `register()`, `resolve()` and `list()`.
- Two sources: 10 TypeScript skills in `builtin/` (campaign builder, ad audit, A/B test, brand onboard, SEO index, full funnel, launch playbook, performance review, content engine, crisis response) and markdown skills in `vault-skills/`, loaded at daemon start by `markdownLoader.ts`.
- A markdown skill can grant read-only tools to a specialist for one message (`src/core/tools/skillToolGrants.ts`).
- `postConditions.ts` holds optional post-execution assertions a skill can declare.

## Workflows

A visual workflow engine for no-code automation ([src/core/workflows/](../src/core/workflows/)):

- **Node kinds:** `webhook_trigger`, `schedule_trigger`, `manual_trigger`, `tool`, `filter`, `branch`, `loop`, `agent_call`.
- **Risk levels** (`WorkflowNodeRisk`): `read`, `workspace_write`, `external_write`, `destructive`, `blocked`. The server enforces policy: `workspace_write` nodes need a manual run with explicit confirmation; `destructive` and `blocked` never run. A routine (a workflow with one `agent_call`) may use its granted connectors' write tools on manual and scheduled runs only when `NXFLO_ROUTINE_EXTERNAL_WRITES` is on (D-032).
- **Runner** (`runner.ts`) executes the graph and records a per-step trace in `nxflo_workflow_runs` and `nxflo_workflow_node_attempts`.
- **Scheduler** (`scheduler.ts`) computes the next run from a cron expression. With Postgres, due runs are claimed with `FOR UPDATE SKIP LOCKED`, so several instances do not double-fire.
- **Idempotency and durability** (`idempotency.ts`, `durability.ts`) guard against duplicate execution across retries and restarts.
- **Policy** (`policy.ts`) validates a workflow against `CURRENT_WORKFLOW_POLICY_VERSION` before it is saved or run.
- REST API: `src/apps/daemon/routes/workflows.ts` (CRUD, runs, results inbox, node catalog).
- Storage: `src/core/storage/postgres/workflows.ts`. Without Postgres, workflows live in memory only.

## LLM Provider

The provider is chosen per turn in [src/apps/daemon/agentRunner.ts](../src/apps/daemon/agentRunner.ts):

- `USE_OPENROUTER=1` and a web-client turn → `@anthropic-ai/sdk` pointed at `OPENROUTER_BASE_URL` (default `https://openrouter.ai/api`), with `OPENROUTER_API_KEY`. CLI, MCP and background turns never use OpenRouter.
- `USE_VERTEX=1` → `@anthropic-ai/vertex-sdk` with `VERTEX_PROJECT` (required) and `VERTEX_REGION` (default `us-east5`). Also the fallback for non-client turns when OpenRouter is on.
- Otherwise → `@anthropic-ai/sdk` with `ANTHROPIC_API_KEY`, or a key saved by `nxflo auth` in `$NXFLO_HOME/config.json`.

Model slots are in [src/shared/config/constants.ts](../src/shared/config/constants.ts):

| Slot | Env var | Default |
| --- | --- | --- |
| `primary` (orchestrator / main chat) | `NXFLO_MODEL_PRIMARY`, else `NXFLO_MODEL` | `claude-haiku-4-5` (`claude-haiku-4-5@20251001` on Vertex, `anthropic/claude-haiku-4.5` on OpenRouter) |
| `subagent` (specialists) | `NXFLO_MODEL_SUBAGENT` only; it does not fall back to `NXFLO_MODEL` | same as above |
| `compact` (context compaction) | `NXFLO_MODEL_COMPACT` | same as above |

The copywriter uses `claude-sonnet-4-6` (`anthropic/claude-sonnet-4.6` on OpenRouter). The oracle uses `claude-opus-4-7` (`anthropic/claude-opus-4.7` on OpenRouter; Sonnet on Vertex). Max output is 8,096 tokens.

## Auth and Workspaces

**Workspaces** ([src/core/auth/workspaces.ts](../src/core/auth/workspaces.ts)) — 64-character hex workspace tokens mapped to a client. Stored in Postgres (`nxflo_workspaces`) when enabled, with `$NXFLO_HOME/workspaces/<token>.json` as the filesystem fallback.

**Session tokens** ([src/core/auth/sessionTokens.ts](../src/core/auth/sessionTokens.ts)) — opaque access/refresh token pairs with server-side session records. Access tokens are short-lived; refresh tokens rotate on use, and a replayed refresh token revokes its whole session family. Records are Postgres-first (`nxflo_auth_sessions`) with `$NXFLO_HOME/sessions/` as the fallback. Browsers use HttpOnly cookies (`nxflo_at`, `nxflo_rt`) plus a CSRF header; see [SECURITY_BASELINE.md](SECURITY_BASELINE.md).

Login and account creation:

- Email and password (bcrypt via `Bun.password`, cost 12). `POST /api/auth/signup` creates a workspace with an owner seat.
- Google login (`/api/auth/google` → consent → `/api/auth/google/callback`), only when `NXFLO_ENABLE_PUBLIC_GOOGLE_LOGIN=1`.
- Stripe checkout (`/api/webhooks/stripe` → `provisionWorkspaceFromCheckoutSession()` in [src/core/auth/provisionFromCheckout.ts](../src/core/auth/provisionFromCheckout.ts)) creates a workspace, merges the billing record and sends a welcome email.
- One-time invite links (`/login#invite=...`) for admin- and Stripe-created workspaces, and seat invites (`/login#seatInvite=...`). Legacy `/login#token=...` links work only while `NXFLO_LEGACY_WORKSPACE_TOKEN_EXCHANGE` is on.

**Admin** — `/api/admin/*` accepts either the admin token (`NXFLO_ADMIN_TOKEN`, or the one stored by `POST /api/admin/setup`) as a bearer token, or a session from an owner/admin seat in a workspace flagged `isSuperuser`. No API sets `isSuperuser`; set it on the workspace record. The bootstrap rules are in [SECURITY_BASELINE.md](SECURITY_BASELINE.md).

**RBAC** ([src/core/auth/rbac.ts](../src/core/auth/rbac.ts)) — roles `owner`, `admin`, `operator`, `analyst`, `billing-only`; permissions `workflow_edit`, `workflow_run`, `integration_connect`, `billing_access`, `invite_issue`, `seat_manage`, `admin_impersonation`, `data_export`, `data_write`. Superuser powers apply only to owner and admin seats.

**Rate limits** — 200 REST requests per minute per IP (`LIMITS.restRateMaxReqs`), 30 WebSocket messages per minute per connection and 60 per workspace (`websocketLifecycle.ts`), 5 login attempts per minute, 5 signups per minute per IP. Other protections: CSP and the other security headers on every response (`withHeaders()`), HSTS when `NODE_ENV=production`, probe-path blocking, constant-time token comparison.

**Budgets** — a workspace can carry `monthlyBudgetUsd`. Before each model call the runner refuses to start when the client's month-to-date spend reaches the cap (`assertWithinBudget()` in `src/core/session/budget.ts`). Public widget spend is tracked separately.

## Persistence

Dual storage: the filesystem under `$NXFLO_HOME` (default `~/.nxflo`) and PostgreSQL. When Postgres is enabled, reads and writes are DB-first with filesystem fallback (`withStorageFallback()` in `src/core/storage/storagePolicy.ts`; `NXFLO_STORAGE_STRICT=1` turns fallback off).

**Filesystem layout:**

```text
$NXFLO_HOME/                           # default ~/.nxflo
├── config.json                        # API key + admin token (mode 0o600)
├── mcp.json                           # External MCP servers (optional)
├── workspaces/<token>.json            # Workspace auth records
├── sessions/<id>.json                 # Auth session records
├── invites/                           # One-time invite records
├── security/auth_anomalies.jsonl      # Refresh-replay anomalies
└── clients/<name>/
    ├── memory/
    │   ├── MEMORY.md                  # Index (loaded into the system prompt)
    │   └── *.md                       # Brand voice, personas, offers, etc.
    ├── sessions/<uuid>.jsonl          # Append-only: session_start, message, cost entries
    ├── integrations/<platform>.json   # OAuth tokens (google_apps.json, *_ads.json)
    ├── files/                         # Per-workspace file store
    └── library/                       # Saved campaigns/assets
```

**PostgreSQL** ([src/core/storage/postgres/](../src/core/storage/postgres/)):

- Enabled when `NXFLO_PG_DSN`, `DATABASE_URL`, or both `PGHOST` and `PGDATABASE` are set. Requires the `pgvector` extension.
- 47 tables, all prefixed `nxflo_`: memory, sessions, integration tokens, workspaces, seats and invites, auth sessions, content library, webhooks, CAPI events, CRM, workflows, audit log, intel cache, bookings, and more.
- 25 versioned migrations defined in `connection.ts`, applied at boot under an advisory lock and by `bun run migrate:postgres-schema`.
- `withDbClient()` handles pool management and schema initialization. The pool defaults to 6 connections per process (`PGMAX`).
- Postgres-only features: the CRM, the landing-page tracker, durable workflows, audit logs, retention cleanup and semantic memory search.
- See [cloud-sql-postgresql-migration.md](cloud-sql-postgresql-migration.md).

## Product Surfaces

### CRM

First-party CRM in Postgres: tools `crm_pipeline`, `crm_list_deals`, `crm_list_contacts`, `crm_create_contact`, `crm_create_deal`, `crm_update_deal`, `crm_create_activity` (`src/core/tools/crm.ts`) and routes `/api/crm/{pipeline,contacts,deals,activities,owners,backfill}` (`src/apps/daemon/routes/workspaceData.ts`). Leads arrive from the website form endpoint, the hosted tracker ([tracking-architecture.md](tracking-architecture.md)) and the Pipedrive webhook. Writes stay local; nothing is written back to external CRMs (D-020 to D-023).

### Real-time Meta Ads

- `GET /api/integrations/meta/realtime` — one-shot JSON: live campaign objects, today's insights, and the CAPI event log from Postgres.
- `GET /api/integrations/meta/realtime/stream` — SSE stream that pushes updates every 60 s (`?interval=` between 60 and 300 seconds).

Live campaign reads avoid Meta's insights processing delay. CAPI events are logged to `nxflo_capi_events` on every send, with PII hashed (SHA-256). The SPA route `/analytics/meta` (`src/apps/web/MetaRealtimeDashboard.tsx`) shows today's metrics, campaign status and the conversion event feed.

### Intel (geo dashboard)

A superuser-only geo dashboard at `/intel/:vertical/:market` ([src/apps/web/intel/IntelPage.tsx](../src/apps/web/intel/IntelPage.tsx)), driven by config in [src/core/intel/config/](../src/core/intel/config/) (`markets.ts`, `verticals.ts`). The bundled config has one market (`sioux-falls`) and two verticals (`auto`, `healthcare`); `/intel` redirects to `/intel/auto/sioux-falls`. Adding a market is a config entry plus a static GeoJSON pair under `src/apps/web/intel/data/<market>/`.

Backend routes under `/api/intel/*` ([src/apps/daemon/routes/intel.ts](../src/apps/daemon/routes/intel.ts)) include `markets`, `dealers` (Overpass), `census` (Census ACS), `drive-time-matrix` / `isochrones` / `directions` (openrouteservice), `snapshots`, `pins`, `geocode` and `health`. The cache ([src/core/intel/cache.ts](../src/core/intel/cache.ts)) uses `nxflo_intel_cache` with Postgres and an in-memory map otherwise.

Env: `ORS_API_KEY` for the openrouteservice routes (they return 501 without it); `CENSUS_API_KEY` is optional; `OVERPASS_URL` overrides the Overpass endpoint.

### Public widget and bookings

- `POST /api/widget/chat` (`src/apps/daemon/routes/widgetChat.ts`) is an embeddable chat widget, opt-in per workspace (`widget.enabled`, off by default). The bot answers only about the workspace's own business. After 10 consecutive off-topic messages from one visitor it enters a 30-minute cooldown. Cost defenses: per-IP and per-client rate limits, a per-message budget ceiling, and a per-client monthly widget cap (`NXFLO_WIDGET_DEFAULT_MONTHLY_CAP_USD`, default $25). Tests: `bun run verify:widget`.
- `/api/widget/booking`, `/api/bookings/availability` and `/api/bookings/order` drive bookings through the Booqable integration (`src/core/integrations/booqable.ts`); booking automations send transactional email (`src/core/bookings/`).

### Workspace files

`/api/files/{tree,index,file,upload,mkdir,rename,reindex,usage}` (`src/apps/daemon/routes/workspaceFiles.ts`) serve a per-workspace file store. Bytes live under `$NXFLO_HOME/clients/<client>/files/`; Postgres (`nxflo_workspace_files`) indexes them. Paths are validated (`src/core/files/paths.ts`), writes need `data_write`, and every write is audited.

### Knowledge retrieval

`retrieve_knowledge` and `POST /api/knowledge/retrieve` (off unless `NXFLO_KNOWLEDGE_ENDPOINT=1`) query a Pinecone index (`PINECONE_API_KEY`, `PINECONE_INDEX`) with Vertex embeddings. `scripts/rag-ingest.ts` builds the index; `scripts/rag-eval.ts` checks retrieval quality.

### Web app

React 19, React Router v7, Tailwind v4 and Recharts. Dark theme only.

Main routes: `/login`, `/onboarding`, `/chat`, `/analytics` (alias `/dashboard`), `/analytics/meta`, `/analytics/content`, `/data`, `/workflows`, `/library`, `/integrations`, `/memory`, `/pricing`, `/settings`, `/systems`, `/admin`, `/admin/monitoring`, `/intel/:vertical/:market`.

Observability endpoints, used by `/systems` (which polls every 8 seconds):

- `GET /health` — status, uptime, Postgres health including pending migrations, and the feature-flag snapshot.
- `GET /api/metrics` — request counts, latency, errors, WebSocket activity, safety counters. Admin only.

API calls use `credentials: 'include'` and the CSRF header (`X-NXFLO-CSRF: 1`). The WebSocket connects with a one-time ticket.

## Deployment

The `Dockerfile` is a multi-stage Bun build that serves the daemon. In a container, set `PUBLIC_URL` to your public origin, point `NXFLO_HOME` at persistent storage (or use Postgres for everything it supports), and pass secrets as environment variables. [SECURITY_BASELINE.md](SECURITY_BASELINE.md) lists what production needs. If you run more than one instance, use Postgres so scheduler claims and session coordination work across instances.

### Webhooks

Inbound webhook receiver at `/api/webhooks/:id` ([src/apps/daemon/routes/webhooks.ts](../src/apps/daemon/routes/webhooks.ts)). It validates the `X-Webhook-Secret` header against the stored config, logs the call, and dispatches any workflows with a matching webhook trigger. The same module handles Meta and Notion verification routes. Webhook configs are stored per client in Postgres (`nxflo_webhooks`) with filesystem fallback, in both directions (inbound and outbound).

### Stripe webhook and billing

`/api/webhooks/stripe` ([src/apps/daemon/routes/stripeWebhook.ts](../src/apps/daemon/routes/stripeWebhook.ts)) verifies signatures with `STRIPE_WEBHOOK_SECRET`, derives a billing patch from the event, provisions a workspace on `checkout.session.completed`, and sends the welcome email. Test locally with `bun run scripts/test-stripe-webhook.ts`. Billing state lives on the workspace record via `mergeWorkspaceBilling()` ([src/core/integrations/stripeBilling.ts](../src/core/integrations/stripeBilling.ts)).

### Email (Resend)

Transactional email goes through Resend ([src/core/integrations/email.ts](../src/core/integrations/email.ts)) with `RESEND_API_KEY`. `NXFLO_EMAIL_FROM` overrides the sender and `NXFLO_EMAIL_REPLY_TO` sets a reply-to. Templates live in [src/core/integrations/emails/](../src/core/integrations/emails/): welcome, lead notification, booking emails and the pulse digest. Without a key, sends are no-ops.

## Contributing Notes

- **Feature flags** live in `src/shared/config/featureFlags.ts`. Each reads an env var with a boolean default. On by default: `NXFLO_WORKFLOW_POLICY_ENFORCEMENT`, `NXFLO_WORKFLOW_WORKSPACE_WRITE_CONFIRMATION`, `NXFLO_ONE_TIME_INVITES`, `NXFLO_LEGACY_WORKSPACE_TOKEN_EXCHANGE`. Off by default: `NXFLO_ROUTINE_EXTERNAL_WRITES`, `NXFLO_STATEFUL_COORDINATION`, `NXFLO_FEEDBACK_CAPTURE`, `NXFLO_TELEMETRY_PULSE`, `NXFLO_TRAJECTORY_ROUTING`, `NXFLO_AUTO_POSTMORTEM`, `NXFLO_PIXEL_CLIENT_ENFORCEMENT`, `NXFLO_NL_MULTI_NODE_WORKFLOWS`, `NXFLO_KNOWLEDGE_ENDPOINT`. `/health` reports the current values.
- Zod v4 validates tool inputs via `defineTool()`.
- Context compaction estimates about 4 characters per token.
- Session JSONL loading removes orphaned `tool_use` blocks (`stripOrphanedToolUse()` in `src/core/session/storage.ts`).
- `NXFLO_API_DISABLED=1` is a kill switch for model calls.
- Meta API tokens are sent in the `Authorization: Bearer` header, not query strings.
- CAPI event logging is fire-and-forget and never blocks conversion delivery.
- SSE streams chain `setTimeout` (not `setInterval`) so slow ticks never overlap.
- All daemon responses should go through `withHeaders()` for security headers.
- **If the web app looks broken** (blank page, login loop, odd console errors), check the bundle first: `curl -s <origin>/main.js | node --check`. The build uses `--splitting`, which once emitted a duplicate export; CI now checks the built bundle for that. Keep the build flags in `package.json` and `Dockerfile` in step (`bun run audit:web:bundle` checks the Dockerfile side).
- **macOS:** `nxflo daemon start` installs a LaunchAgent (`com.nxflo.daemon`). An `EnvironmentVariables` block in an existing plist is preserved when the plist is regenerated.
- **Optional vault briefing:** set `VAULT_ROOT` (or `NXFLO_VAULT_DIR`) to a markdown folder; the briefing loader reads `_daemon/Today.md` from it. Without it the fallback is `~/.nxflo/vault`, and missing files are skipped.

## Commits and releases

- Conventional Commits, enforced by the commit-msg hook (`bun run hooks:install`). Format: `<type>(<scope>): <subject>`. Types: `feat`, `fix`, `chore`, `refactor`, `docs`, `test`, `sec`, `perf`, `build`, `ci`. Scopes: `agent`, `web`, `daemon`, `cli`, `mcp`, `auth`, `integrations`, `core`, `deploy`, `ops`, `sec`, `docs`, `root`. A `!` after the scope, or a `BREAKING CHANGE:` footer, marks a breaking change.
- `bun run release` (`scripts/release.sh`) owns the version and the changelog: breaking changes bump major, `feat` bumps minor, everything else patch. Do not hand-edit the `package.json` version.
- `bun run pr <slug>` cuts `<your user>/<slug>` from `origin/main`. `bash scripts/wt.sh new <slug>` does the same in a separate worktree.
- Run `bun run typecheck`, `bun run lint`, `bun run test` and `bun run security:scan` before opening a pull request. CI runs typecheck, the web build, the bundle check, the security scan, the tests, and the security smoke against a local daemon.
