# Architecture Decisions

This file captures the decision-making trail behind the safety-first architecture work. Use it during PR review, future refactors, and incident response to understand why a choice was made, what it affects upstream and downstream, and when it should be revisited.

## How To Use

- Keep this file focused on architectural decisions, not implementation logs.
- Add a new note when a change affects security posture, data shape, route contracts, workflow execution, customer access, billing, or retention.
- Never renumber. A withdrawn decision keeps its id with a one-line note, so references to later ids stay valid.
- [SAFETY_ARCHITECTURE.md](SAFETY_ARCHITECTURE.md) is the narrative of the safety pass these decisions came from.

## Decision Index

| ID | Decision | Status |
| --- | --- | --- |
| D-001 | Safety layer before product polish | Accepted |
| D-002 | Additive Postgres migrations before schema-dependent work | Accepted |
| D-003 | Workflow external-write and destructive nodes remain blocked | Accepted |
| D-004 | Atomic scheduler claims through Postgres row locks | Accepted |
| D-005 | One-time invite links replace durable workspace-token links | Accepted |
| D-006 | Preserve existing route paths while splitting handlers | Accepted |
| D-007 | Keep `isSuperuser` separate from workspace RBAC roles | Accepted |
| D-008 | Default unknown workspace roles to `owner` during migration | Accepted |
| D-009 | Revalidate live WebSocket sessions against auth/session state | Accepted |
| D-010 | Retention cleanup is dry-run first and explicit apply only | Accepted |
| D-011 | Query performance starts with additive indexes | Accepted |
| D-012 | Browser journey tests are the next proof layer | Accepted |
| D-013 | Lint starts as a changed-code gate | Accepted |
| D-014 | Scheduled agents start with workflow-safe tool modes | Accepted |
| D-015 | Autonomous workflow agents require per-run budget ceilings | Accepted |
| D-016 | Workflow agent cost ledger counts toward monthly budgets | Accepted |
| D-017 | Workspace seats become first-party auth identity | Accepted |
| D-018 | Scheduled agent results need a read-only inbox | Accepted |
| D-019 | Retention scheduling stays dry-run only | Accepted |
| D-020 | CRM becomes first-party Postgres data | Accepted |
| D-021 | CRM writes land locally before external writes | Accepted |
| D-022 | CRM automation targets local records first | Accepted |
| D-023 | CRM ownership and custom fields stay local-first | Accepted |
| D-024 | Meta Ads writes are manual and idempotent first | Accepted |
| D-025 | NXFLO is the ADCP cockpit, not the ADCP monolith | Accepted |
| D-026 | Orchestrator delegates harnessed sub-agent pathways | Accepted |
| D-027 | Withdrawn | Withdrawn |
| D-028 | Launch validation starts with correctness under concurrency | Accepted |
| D-029 | Provision durable infra before runtime cutover | Accepted |
| D-030 | Production React build is the browser QA contract | Accepted |
| D-031 | Haiku orchestrator + Opus on-demand oracle | Accepted |
| D-032 | Connector writes in routines (reversal of the scheduled-write hard boundary) | Accepted; supersedes part of D-014 to D-016 |
| D-033 | Cross-instance live-session coordination (Postgres lease, poll-not-push) | Accepted; behind a flag, off by default |

## D-001: Safety Layer Before Product Polish

Decision: Build workflow safety, auth hardening, invite replacement, RBAC, lifecycle controls, auditability, and retention before deeper UI polish.

Why: NXFLO is becoming customer-facing SaaS. Customer-facing automation needs guardrails before the product invites more usage. A polished interface around unsafe automation would create operational and security risk.

Upstream effects:

- Requires policy metadata on tools and workflow nodes.
- Requires audit logs, metrics, and tests before enabling riskier workflow behavior.
- Requires auth/session controls to be reliable before browser journeys are expanded.

Downstream effects:

- Product surfaces can safely expose workflows and integrations.
- Future PRs can reason from a stable safety model instead of ad hoc route checks.
- Customer support has an explanation trail for blocked or revoked actions.

Revisit when:

- External-write workflows need to become a paid customer feature.
- Customer seat management exists and permission boundaries become per-user instead of per-workspace.

## D-002: Additive Postgres Migrations Before Schema-Dependent Work

Decision: Track schema evolution in immutable migration entries, starting with `nxflo_schema_migrations`, while leaving boot-time schema creation as a safety net.

Why: Workflow safety, invite records, audit logs, RBAC, idempotency, and retention all rely on durable database state. Runtime table creation alone is too implicit for production rollout and rollback.

Upstream effects:

- Every new schema change needs a new migration id and rollback note.
- Deploy order matters: migrate before deploying code that requires the new column or table.

Downstream effects:

- Fresh and existing environments can converge predictably.
- `/health` can report migration status for operations.
- Rollback conversations are concrete instead of guesswork.

Revisit when:

- The repo adopts Drizzle migrations or another formal migration engine end to end.

## D-003: Workflow External-Write And Destructive Nodes Remain Blocked

Decision: Scheduled and webhook workflows may run only read-safe nodes. Manual UI runs may run `workspace_write` nodes after explicit confirmation. `external_write` and `destructive` nodes remain blocked in workflows.

Why: Silent email sends, sheet writes, webhook fires, GTM changes, calendar mutations, ad changes, and deletions are high-risk until idempotency, audit, confirmation, and observability are mature.

Upstream effects:

- Tool registry and node catalog must expose policy metadata.
- Runner must enforce policy server-side, not only in the UI.
- Builder UI must explain disabled nodes and policy failures.

Downstream effects:

- Workflow automation is safe enough to productize incrementally.
- Unsafe future tools can be cataloged without accidentally becoming executable.
- Policy changes can be versioned and explained.

Revisit when:

- External-write tools have idempotency support and a customer-visible approval model.

## D-004: Atomic Scheduler Claims Through Postgres Row Locks

Decision: Replace due-workflow polling plus mark-ran behavior with an atomic Postgres claim using `FOR UPDATE SKIP LOCKED`, while retaining a process-local memory fallback.

Why: A deployment can run multiple daemon instances. Non-atomic due-workflow selection can double-fire scheduled workflows across instances.

Upstream effects:

- Scheduler claims need to run on one physical Postgres session.
- Due-workflow reads and next-run updates are coupled.

Downstream effects:

- Scheduled workflows avoid duplicate dispatch across instances.
- Scheduler metrics can distinguish claimed, dispatched, and failed work.

Revisit when:

- Workflows move to a durable queue or a managed scheduler with lease semantics.

## D-005: One-Time Invite Links Replace Durable Workspace-Token Links

Decision: New invite links use random hashed invite tokens with expiry and one-time consumption. Legacy `/login#token=...` remains compatibility-only.

Why: Long-lived workspace tokens in email create a durable credential leak. Invite links should be bootstrap credentials, not reusable workspace access.

Upstream effects:

- Admin workspace creation, Stripe provisioning, login exchange, and docs must use `/login#invite=...`.
- Auth exchange must accept both `inviteToken` and transitional `workspaceToken`.

Downstream effects:

- Leaked invite emails expire and cannot be reused after consumption.
- Legacy links can be retired after the transition window.

Revisit when:

- Existing legacy invite emails have expired or been rotated.

## D-006: Preserve Existing Route Paths While Splitting Handlers

Decision: Extract daemon route groups into focused handlers while preserving paths, methods, auth behavior, status codes, and response shapes.

Why: The route monolith is hard to review, but route extraction is only safe if customers and clients see the same public contract.

Upstream effects:

- Shared middleware and helpers remain centralized.
- Route order must be tested during extraction.
- Contract tests need to grow before further splits.

Downstream effects:

- Backend changes become easier to review.
- Security review can focus by route group.
- Contributor onboarding gets less intimidating.

Implementation:

- Focused handlers now cover auth, admin, billing, public demo capture, system health/metrics/robots routes, WordPress, AdSense, factory-backed ad platforms, Google Ads briefs, Google Apps, Google Cloud, Meta Pages custom routes, Meta Ads, static serving, workflows, WebSocket upgrade, public/generic webhooks, Intel, workspace data/content/session routes, workspace switcher routes, and workspace utility routes.
- Login, signup, exchange, refresh, revoke, revoke-all, and public Google OAuth routes were extracted into `src/apps/daemon/routes/auth.ts`.
- WordPress routes were extracted into `src/apps/daemon/routes/integrationsWordpress.ts`.
- Google AdSense routes were extracted into `src/apps/daemon/routes/integrationsGoogleAdSense.ts`.
- Factory-backed ad-platform status/connect/callback/disconnect wiring was extracted into `src/apps/daemon/routes/integrationsAdPlatforms.ts`.
- Google Ads brief list/detail/apply routes were extracted into `src/apps/daemon/routes/integrationsGoogleAdsBriefs.ts`.
- Google Apps and Calendar routes were extracted into `src/apps/daemon/routes/integrationsGoogleApps.ts`.
- Google Cloud routes were extracted into `src/apps/daemon/routes/integrationsGoogleCloud.ts`.
- Meta Pages custom active-page and publish routes were extracted into `src/apps/daemon/routes/integrationsMetaPagesCustom.ts`.
- Meta Ads status, metrics, OAuth, realtime, disconnect, and data-deletion routes were extracted into `src/apps/daemon/routes/integrationsMetaAds.ts`.
- Static asset serving and SPA fallback behavior were extracted into `src/apps/daemon/routes/static.ts`.
- System health, metrics, and robots behavior was extracted into `src/apps/daemon/routes/system.ts`.
- Public demo lead-capture behavior was extracted into `src/apps/daemon/routes/demo.ts`.
- Meta and Notion public webhook verification/event behavior was extracted into `src/apps/daemon/routes/webhooks.ts`.
- Generic inbound webhook workflow dispatch is now injected by `webServer.ts`, keeping tenant-secret validation and acknowledgement contracts testable without executing workflows.
- Workspace memory, content calendar, content library, lead disposition, and session-delete behavior were extracted into `src/apps/daemon/routes/workspaceData.ts`.
- Workspace availability and workspace-switch session issuance behavior were extracted into `src/apps/daemon/routes/workspaceSwitcher.ts`.
- Workspace status, budget, WebSocket ticket, tool approval, onboarding, and self-serve credential behavior was extracted into `src/apps/daemon/routes/workspaceUtilities.ts`.
- Intel and Workflow auth/CSRF guards now live with their route modules instead of inline inside `webServer.ts`, so superuser checks, workflow permissions, and cookie CSRF contracts can be tested at the handler boundary.
- Ordered route dispatch now goes through `src/apps/daemon/routeDispatcher.ts`; tests prove fallthrough behavior, first-match wins, and Bun-owned WebSocket upgrades where `undefined` is a successful match.
- The route-order manifest is centralized in `DAEMON_ROUTE_STEP_NAMES`, and `test/routeDispatcher.test.ts` verifies the manifest still matches `src/apps/daemon/routeSteps.ts` factory order.
- Pre-dispatch helpers now own canonical app redirects, method-guard responses, and API/WebSocket rate-limit path detection so those decisions are tested without starting Bun.
- Route step construction now lives in `src/apps/daemon/routeSteps.ts`; `webServer.ts` injects runtime dependencies while the factory owns route ordering and handler selection.
- Integration route dependency construction now lives in `src/apps/daemon/integrationRouteDeps.ts`, covering mutation guards, WordPress, Google, ad platform, Meta Pages, and Meta Ads handlers.
- Webhook route dependency construction now lives in `src/apps/daemon/webhookRouteDeps.ts`, covering public Meta/Notion webhooks, Stripe, Pipedrive, and generic inbound workflow webhooks.
- Workspace route dependency construction now lives in `src/apps/daemon/workspaceRouteDeps.ts`, covering workspace utility, workspace switching, and workspace data/content/session routes.
- Core route dependency construction now lives in `src/apps/daemon/coreRouteDeps.ts`, covering metrics, WebSocket upgrade, admin, demo, auth, billing, data-export guard, Intel, Workflow, API-not-found, and static serving dependencies.
- WebSocket lifecycle state now lives in `src/apps/daemon/websocketLifecycle.ts`, covering socket state, per-connection/workspace rate buckets, session revalidation, safe client overrides, client/session close helpers, message dispatch, and WebSocket metrics.
- Success-path contracts now cover workspace utility response shapes and system metrics snapshots where dependencies are injectable.
- Auth login and exchange now inject credential, invite, legacy-token, and session issuance dependencies so one-time invite behavior can be contract-tested without durable storage.
- Workspace switch contracts now prove same-owner filtering and session issuance without relying on auth-session storage.
- Workspace data routes now inject storage/session dependencies so content, lead disposition, and session-delete mutation contracts can run without durable Postgres or session files.
- Static asset MIME and cache headers are exposed through a small pure helper so response-header contracts do not depend on built files.
- Google Apps and Google Cloud routes now inject OAuth provider operations so connect/callback success contracts can run without real Google configuration or token exchange.
- Generic inbound webhook contracts now cover missing secrets, invalid tenant secrets, tenant validation ordering, and mocked workflow payload dispatch.
- WordPress routes now inject provider operations so credential save/status/pages/audit/disconnect contracts can run without real WordPress credentials or network calls.
- Factory-backed ad-platform routes now accept injectable route definitions, allowing OAuth connect/callback/disconnect contracts to run against mocked providers while preserving production route slugs.
- Meta Ads and Meta Pages custom routes now inject provider operations so status, metrics, OAuth, realtime CAPI sanitization, active-page, publish, and disconnect contracts can run without real Meta credentials or Graph API calls.
- Demo lead capture now accepts a background-task runner so tests can await Meta CAPI and notification email side effects while production keeps fire-and-forget behavior.
- Admin bootstrap validation now lives in `src/apps/daemon/bootstrap.ts`, keeping token-source precedence and production lockout behavior covered by direct tests instead of hidden inside `webServer.ts`.
- Route contract tests cover allowed methods, unauthorized/forbidden behavior, CSRF short-circuiting, and static fallback classification for the extracted path set.

Revisit when:

- Remaining `webServer.ts` request lifecycle, HTTP rate-limit, auth-context, cookie, CORS, and CSP orchestration has focused helpers separate from Bun server startup.

## D-007: Keep `isSuperuser` Separate From Workspace RBAC Roles

Decision: Workspace roles model customer entitlements. `isSuperuser` remains a separate operator flag, and `admin_impersonation` is granted only through that flag.

Why: Customer roles and internal operator powers are different dimensions. Mixing them would make it too easy to accidentally grant internal admin behavior to a customer workspace.

Upstream effects:

- RBAC helpers must include superuser-derived permissions separately.
- Admin and Intel surfaces still need explicit superuser checks.

Downstream effects:

- Customer role expansion does not automatically expand operator privileges.
- Support and admin behavior remains isolated from normal navigation.

Revisit when:

- The product has true user accounts and a separate internal identity provider.

## D-008: Default Unknown Workspace Roles To `owner` During Migration

Decision: Existing workspaces and unknown role values normalize to `owner`.

Why: This avoids locking out current customers during migration. It is safer to preserve existing access first, then tighten roles intentionally.

Upstream effects:

- Workspace storage and session status normalize roles.
- Tests pin the fallback behavior.

Downstream effects:

- No customer loses access just because the role column is new.
- Operators can later downgrade or split roles intentionally.

Revisit when:

- Every active workspace has an explicit reviewed role assignment.

## D-009: Revalidate Live WebSocket Sessions Against Auth State

Decision: WebSocket upgrades consume a one-time ticket and store auth session context. Each client message revalidates that session id against the auth session record, workspace active flag, and session version.

Why: A socket that authenticated once should not keep working indefinitely after logout, revoke-all, impersonation exit, or workspace deactivation.

Upstream effects:

- WebSocket ticket consumption returns session context, not just workspace data.
- Revoke-all, deactivation, and impersonation exit paths close sockets and abort live turns.
- WebSocket lifecycle state, rate limits, close helpers, message dispatch, and metrics are isolated from route composition in `websocketLifecycle.ts`.

Downstream effects:

- Revoked sessions cannot keep using chat or agent execution through an already-open socket.
- Deactivated workspaces lose API and WebSocket access consistently.
- WebSocket behavior can be tested without starting Bun or walking through route dispatch.

Revisit when:

- Production telemetry shows long-lived idle sockets need periodic auth rechecks even without messages.

## D-010: Retention Cleanup Is Dry-Run First And Explicit Apply Only

Decision: Retention cleanup is operator-triggered, dry-run by default, writes a JSON report, and requires `--apply --yes` to delete data.

Why: Retention policy is privacy-positive, but deletion is irreversible. Operators should see exactly what will be minimized or deleted before applying it.

Upstream effects:

- Retention policy is implemented as deterministic statements with cutoffs.
- Docs and runbooks must explain retention windows and apply behavior.

Downstream effects:

- Sensitive workflow payloads can be minimized before run records are deleted.
- Compliance and support can review retention reports before execution.

Revisit when:

- Cleanup is scheduled through Cloud Scheduler or another recurring operator job.
- Per-workspace retention settings exist.

## D-011: Query Performance Starts With Additive Indexes

Decision: Improve known hot paths with additive indexes before larger query rewrites.

Why: Additive indexes are lower-risk, easy to roll forward, and useful immediately for session history, workflow run history, CAPI streams, and lead disposition lists.

Upstream effects:

- Index changes are captured in schema migrations.
- Future query rewrites should be validated against production-like data.

Downstream effects:

- Common reads get better latency without changing response contracts.
- A later query-plan pass has clearer baselines.

Revisit when:

- Production metrics identify slow queries after the new indexes are live.

## D-012: Browser Journey Tests Are The Next Proof Layer

Decision: Add browser journey smoke coverage next for login, onboarding gate, chat render, settings, navigation permissions, revoke-all, and superuser guards.

Why: Unit and route tests prove internal contracts. The next risk is whether the real browser journey still works after shell routing, RBAC, auth cookies, and WebSocket lifecycle changes.

Upstream effects:

- Requires stable test workspace setup and cookie-auth login flow.
- May require a local dev server during test execution.

Downstream effects:

- Product shell changes become safer.
- RBAC navigation and auth lifecycle behavior are verified from the user perspective.

Revisit when:

- Browser journey tests are green in CI or a repeatable local command.

Implementation:

- Added `bun run smoke:browser`, backed by Playwright.
- The smoke server seeds temporary filesystem-only workspaces and starts the real daemon.
- Coverage includes login, onboarding gate, chat render, settings, permission-aware navigation, revoke-all, and superuser guards.

## D-013: Lint Starts As A Changed-Code Gate

Decision: Add Biome linting now, but run it against changed code files first.

Why: The repo has legacy lint debt. Turning on whole-repo lint in one pass would either force a noisy cleanup unrelated to the architecture roadmap or make lint unusable. Changed-code lint gives us an enforceable gate for current work while leaving the legacy cleanup as an explicit future task.

Upstream effects:

- `bun run lint` depends on Git state and checks modified plus untracked code files.
- Formatting is disabled to avoid repo-wide style churn.
- Flat-code rules are now encoded in `biome.json`.

Downstream effects:

- New architecture work must avoid nested ternaries, useless `else` blocks, and deeply nested callbacks.
- Full-repo lint can be tightened later after legacy code is cleaned or migrated behind focused handlers.

Revisit when:

- The daemon route extraction reduces monolithic handler complexity enough to make whole-repo lint practical.

## D-014: Scheduled Agents Start With Workflow-Safe Tool Modes

Decision: Expose scheduled agent jobs through `/api/workflows/scheduled-agent`, but only in explicit workflow-safe tool modes: `read_only` or `none`. Existing/default full-tool agent calls remain blocked by workflow policy until sandboxing, approvals, budgets, and idempotent write controls exist.

Why: Users should be able to schedule useful cron agents now, but scheduled jobs must not silently run shell commands, write to external systems, send emails, mutate ad platforms, or call broad agent/skill runtimes.

Upstream effects:

- Agent execution accepts a `toolMode` so workflow callers can clamp tool access.
- Workflow policy treats `agent_call` as read-safe only when `toolMode` is `read_only` or `none`.
- The builder and templates must include `toolMode` on agent nodes.

Downstream effects:

- Customers can create recurring research, monitoring, brief, and analysis jobs.
- Full agent autonomy remains a later product tier with separate security controls.
- Existing unsafe agent workflow data fails closed instead of becoming silently executable.

Revisit when:

- User-owned sandboxes, per-tool approval queues, and write idempotency controls are implemented.

## D-015: Autonomous Workflow Agents Require Per-Run Budget Ceilings

Decision: Scheduled and webhook agent workflow nodes require `budgetCeilingUsd`; scheduled-agent creation defaults to a conservative ceiling, and the agent runner stops additional turns once the ceiling is crossed.

Why: Recurring agent jobs can run without a person watching the token meter. A per-run ceiling limits blast radius from bad prompts, loops, provider pricing changes, or unexpectedly large tool context.

Upstream effects:

- Workflow agent nodes must carry explicit budget metadata.
- Agent execution must track model spend per turn.
- Save-time workflow policy must reject autonomous agent runs without a valid ceiling.

Downstream effects:

- Scheduled agents can be productized without unbounded model spend.
- Higher-autonomy tool modes can build on the same budget primitive.
- Run history can expose both actual cost and the configured ceiling.

Revisit when:

- Budget policy becomes per-workflow or per-agent instead of only workspace-level plus per-run ceilings.

## D-016: Workflow Agent Cost Ledger Counts Toward Monthly Budgets

Decision: Persist workflow agent model spend into `nxflo_workflow_cost_entries` as each model turn completes, and include that ledger in `monthlyCostForClient`.

Why: A per-run ceiling limits one execution, but recurring jobs also need to count against the workspace monthly cap. Cost must be recorded even when a later turn fails or a budget ceiling aborts the run.

Upstream effects:

- Workflow agent execution records cost rows from the agent runner `onCost` callback.
- Postgres schema gains an additive workflow cost ledger table and indexes.
- Retention cleanup includes workflow cost rows under a financial review window.

Downstream effects:

- Scheduled agents cannot avoid monthly budget enforcement.
- Admin budget views include workflow spend alongside chat/session spend.
- Failed or budget-aborted workflow runs still leave spend evidence.

Revisit when:

- Billing moves to a dedicated usage ledger shared by chat, workflows, skills, and operator automations.

## D-017: Workspace Seats Become First-Party Auth Identity

Decision: Add first-party workspace users and one-time seat invites in Postgres, while keeping legacy workspace email/password login as a compatibility fallback.

Why: Workspace-level RBAC is not enough for customer SaaS. Seat identity lets NXFLO manage teammates, roles, disabled users, and per-session effective role without adopting an external identity provider yet.

Upstream effects:

- Postgres migration `0009` adds `nxflo_workspace_users`, `nxflo_workspace_seat_invites`, and optional `nxflo_auth_sessions.user_id`.
- Login checks active seats first, then falls back to the legacy workspace email/password record and seeds an owner seat.
- `/api/auth/exchange` accepts `seatInviteToken` plus a password for one-time seat activation.
- `/api/workspace/seats` and `/api/workspace/seats/:id` expose owner/admin team management.

Downstream effects:

- Session auth context now carries `user` and `effectiveRole`.
- Role changes and disabled seats affect subsequent session validation instead of only future logins.
- Settings can manage team seats without exposing durable workspace tokens.

Revisit when:

- External identity providers, SSO, or SCIM become product requirements.

## D-018: Scheduled Agent Results Need A Read-Only Inbox

Decision: Add `GET /api/workflows/results` as a read-only scheduled-run aggregate, and render a Workflows results inbox outside the builder.

Why: Scheduled agents run without a person sitting in the builder. Their output must be reviewable from the product shell, but exposing raw run payloads would leak trigger data, tokens, provider responses, or oversized traces.

Upstream effects:

- Workflow run storage now has a sanitized read model for scheduled runs.
- The endpoint filters by run status and returns workflow name, status, timestamps, compact trace summary, error, and sanitized agent output.
- Sensitive output keys such as tokens, secrets, passwords, cookies, and API keys are redacted before the response leaves the backend.

Downstream effects:

- Customers can review recurring agent work from `/workflows` without opening a workflow graph.
- Builder run history remains available for per-workflow debugging.
- External-write and destructive workflow execution remain blocked; this is an observability/productization step, not a write-approval step.

Revisit when:

- Approval queues, per-result notifications, or email/slack delivery of scheduled results become product requirements.

## D-019: Retention Scheduling Stays Dry-Run Only

Decision: Schedule only retention dry runs, store their JSON reports, and leave `ops:retention:apply` as an explicit manual operator action.

Why: Retention is destructive once applied. Before deleting customer operational history automatically, NXFLO needs a reviewable stream of reports and evidence that the policy selects the expected rows.

Upstream effects:

- A scheduler of the operator's choice runs `bun run ops:retention:dry-run -- --json --report` daily and keeps the timestamped JSON reports. The scheduler setup itself is deployment-specific and not part of this repository.
- The scheduled job needs only read access and the Postgres connection settings; it never receives the apply flags.

Downstream effects:

- Operators can review daily retention impact without granting the scheduler a destructive path.
- The scheduler's own logs become the failure notification path for dry-run scheduling.
- Destructive apply remains gated by `--apply --yes` and is never part of the scheduled job.

Revisit when:

- Report review has proven stable, alerting expectations are clear, and the team explicitly decides whether automated apply is acceptable.

## D-020: CRM Becomes First-Party Postgres Data

Decision: Add normalized first-party CRM tables for companies, contacts, pipelines, stages, deals, activities, timeline events, external links, and sync cursors. Keep `nxflo_lead_dispositions` as the compatibility intake/backfill table during the transition.

Why: The product needs real CRM behavior: columns/stages, rows/deals, contacts, company relationships, activities, and provider sync references. A single lead-disposition table can drive an early board, but it cannot carry the domain model needed for Pipedrive-style updates, local automations, and future customer-owned CRM workflows.

Upstream effects:

- Postgres migration `0010` adds the CRM foundation tables and indexes.
- Pipedrive sync/webhook and lead-disposition updates mirror into CRM records.
- Workspace data routes gain `/api/crm/pipeline`, `/api/crm/contacts`, `/api/crm/deals`, `/api/crm/activities`, and `/api/crm/backfill`.

Downstream effects:

- The Data surface can move from compatibility lead rows to normalized CRM board data.
- Future local automations can operate on first-party contacts/deals instead of pushing everything through external CRM APIs.
- External providers become links/sync sources, not the source of truth.

Revisit when:

- CRM write APIs, custom fields, owner assignment, activity creation, or bidirectional provider sync become product requirements.

## D-021: CRM Writes Land Locally Before External Writes

Decision: Move the Data CRM board to the normalized `/api/crm/pipeline` read model and allow authenticated workspace users with `data_write` to create contacts/deals, move deals between stages, edit deal fields, and add local activities/notes. Keep Pipedrive sync/backfill as an intake path and keep external-write workflow policy blocked.

Why: Customer users need a real CRM surface, but the safest next step is local Postgres mutation. Local CRM writes are reversible and auditable inside NXFLO; provider writes need idempotency, permissions, and review before they can run silently.

Upstream effects:

- Workspace RBAC gains `data_write` for owner/admin/operator roles.
- Workspace data routes gain local CRM mutation contracts for contacts, deals, and activities.
- The Data UI uses `/api/crm/pipeline` as primary state and keeps lead dispositions as a compatibility fallback.

Downstream effects:

- CRM automations can target NXFLO-owned records before touching external systems.
- Analysts can keep read-only access through `data_export` without getting mutation rights.
- External providers remain sync/link endpoints instead of being treated as the primary CRM source of truth.

Revisit when:

- Bidirectional provider sync, custom field editing, owner assignment, or write-capable workflow tools are approved.

## D-022: CRM Automation Targets Local Records First

Decision: Add native CRM tools for pipeline/deal/contact reads plus local contact, deal, deal-update, and activity writes. Read tools are workflow-safe. Write tools are `workspace_write`, so they can run in chat and in manually confirmed workflows, but not from scheduled or webhook workflows.

Why: Users should be able to ask NXFLO agents to operate the CRM, but the first automation target should be NXFLO-owned Postgres data. This gives customers useful CRM automation without silently mutating Pipedrive, email, calendars, ad platforms, or other external systems.

Upstream effects:

- Tool registry gains `crm_pipeline`, `crm_list_deals`, `crm_list_contacts`, `crm_create_contact`, `crm_create_deal`, `crm_update_deal`, and `crm_create_activity`.
- Lifecycle and RevOps agents can read CRM context; lifecycle agents can create local CRM records during interactive agent runs.
- Workflow policy inherits read versus workspace-write classification from each tool.

Downstream effects:

- Local CRM updates become automatable without reopening external-write workflow policy.
- Manual workflows can use CRM write nodes only after explicit confirmation.
- Scheduled CRM reporting can use read tools while scheduled CRM mutation stays blocked.

Revisit when:

- The product adds an approval queue for scheduled writes, custom CRM fields, owner assignment, or bidirectional provider sync.

## D-023: CRM Ownership And Custom Fields Stay Local-First

Decision: Add owner assignment and bounded custom fields directly to NXFLO CRM contacts and deals. Owners reference first-party workspace seats. Custom fields are stored as flat JSON with bounded keys and scalar values. Provider custom-field sync remains out of scope for this pass.

Why: A usable CRM needs real assignment and customer-specific fields, but those capabilities should not reopen external-write risk. Keeping ownership and custom fields in NXFLO Postgres lets customers organize work, lets agents read and update local context, and avoids treating Pipedrive or another provider as the primary source of truth before sync semantics are designed.

Upstream effects:

- Postgres migration `0011` adds owner and custom-field columns plus lookup indexes to contacts and deals.
- Workspace data routes expose active workspace seats as CRM owners and accept owner/custom-field values on local CRM writes.
- The Data CRM UI gains owner selectors and custom-field controls without changing external provider behavior.

Downstream effects:

- Teams can assign leads, contacts, and deals to real workspace users.
- Local CRM automation can eventually use owner and custom-field filters while scheduled external writes stay blocked.
- Future provider sync can map from a bounded first-party model instead of ingesting arbitrary provider payloads as product state.

Revisit when:

- The product needs custom-field definitions, typed field schemas, field-level permissions, provider custom-field mapping, or scheduled owner-based automation.

## D-024: Meta Ads Writes Are Manual And Idempotent First

Decision: Add Meta Ads campaign write capability only through explicit user-approved tools and confirmed integration routes. Campaign create always creates a paused campaign and requires an idempotency key. Campaign update and pause are external writes. All Meta Ads write tools remain blocked in scheduled and webhook workflows.

Why: Users need agents that can operate ad platforms, but ad writes can spend money or disrupt live acquisition. The first safe step is manual execution with approval, audit logging, and retry protection for campaign creation. Silent scheduled ad writes need a separate approval queue and delivery controls.

Upstream effects:

- Meta OAuth now requests `ads_management` in addition to read scopes.
- Tool approval policy includes `meta_ads_create_campaign`, `meta_ads_update_campaign`, and `meta_ads_pause_campaign`.
- Postgres migration `0012` adds `nxflo_meta_ads_write_requests` as a create-campaign idempotency ledger.
- Meta Ads integration routes gain confirmed campaign create/update/pause endpoints while preserving existing status, metrics, realtime, OAuth, deletion, and disconnect routes.
- Workflow policy explicitly classifies Meta write tools as `external_write`.

Downstream effects:

- Chat users can create paused campaigns, update campaigns, and pause campaigns after approval.
- REST callers must send `confirm: true` for Meta campaign writes and pass route CSRF/auth/permission gates.
- Scheduled and webhook workflows still cannot mutate Meta Ads.
- Existing Meta connections may need reconnecting so the stored token includes `ads_management`.

Revisit when:

- NXFLO adds a durable approval queue for scheduled external writes, per-account spend limits, provider-side idempotency guarantees, ad set/ad creative creation, or two-person review for high-risk campaign changes.

## D-025: NXFLO Is The ADCP Cockpit, Not The ADCP Monolith

Decision: Integrate the separate ADCP services (buyer, DSP, seller, creative, signals and reporting engines) through a focused ADCP bridge instead of merging them into the main app. NXFLO should connect to the buyer service first (`ADCP_BUYER_URL`, read in `src/core/integrations/adcp.ts`), expose seller/product discovery and delivery reporting as read tools, and keep draft or live media-buy mutations gated by workflow policy, approval, budget, idempotency, and audit controls.

Why: The ADCP services already exist as separate engines. NXFLO's strongest product role is the customer-facing cockpit: identity, CRM context, workflows, chat, approvals, integrations, and reporting. Keeping ADCP services separate preserves deployment boundaries while letting NXFLO market an ADCP-compatible advertising orchestration layer sooner.

Upstream effects:

- Integrations gains an ADCP connection/status surface.
- Tool registry gains ADCP wrappers for seller discovery, product lookup, media-plan drafting, draft media-buy creation, and delivery reporting.
- The `media_buyer` agent gains safe ADCP tools.
- Workflow policy must classify ADCP reads separately from draft/live media-buy writes.

Downstream effects:

- NXFLO can launch with ADCP-aware positioning without promising that all ADCP services are embedded in the app.
- Customers can review cross-seller opportunities and delivery data inside NXFLO.
- Future spend-changing ADCP actions inherit the same approval, budget, idempotency, and audit controls used for Meta and other ad-platform writes.

Revisit when:

- Draft media buys are stable enough to activate.
- Budget ceilings, approval queues, and audit reviews are ready for live media-buy spend changes.
- The ADCP services need shared auth/session or data-retention guarantees with the main NXFLO app.

## D-026: Orchestrator Delegates Harnessed Sub-Agent Pathways

Decision: The orchestrator owns planning, sequencing, synthesis, approvals, and final execution. Team sub-agents receive deterministic task slices inside a harness: read-only or no-tool access, bounded budgets, dependency context, and expected handoff output. They do not get full agent execution authority and they do not save, send, publish, deploy, or mutate systems directly.

Why: Sub-agents are useful when parallel work can produce bounded artifacts, but letting each worker execute as a full autonomous agent makes approval, budget, safety, and debugging harder. Keeping final execution in the orchestrator gives users multi-agent leverage without silently multiplying side effects.

Upstream effects:

- `Team` defaults sub-agent tasks to `read_only` tool mode and a per-task budget ceiling.
- Team prompts include a harness contract that tells workers to return artifacts or proposed actions instead of performing writes.
- Task definitions may specify `toolMode`, `budgetCeilingUsd`, and `expectedOutput`, but tool mode stays limited to `read_only` or `none`.
- Direct chat agent requests use the same harness contract, read-only tool mode, and budget ceiling as team task slices.
- The customer-facing agent command is framed as a request for a harnessed artifact, not a full worker execution.

Downstream effects:

- Research, drafting, review, analysis, and A/B variant work can run in parallel safely.
- Writes remain centralized in chat approvals, confirmed workflow nodes, or explicit app routes.
- Team runs become easier to test because each worker has a small, deterministic contract.

Revisit when:

- NXFLO has a durable approval queue, per-action idempotency, tool-level capability grants, and replayable audit traces for autonomous worker writes.

## D-027: Withdrawn

This decision was withdrawn. The id is kept so later decisions keep their numbers.

## D-028: Launch Validation Starts With Correctness Under Concurrency

Decision: Treat launch concurrency tests as part of the safety layer, starting with one-time invite consumption and workflow scheduler claiming. Load and latency tests come next, but correctness races that can duplicate access, duplicate work, or violate one-time semantics are launch blockers.

Why: A system can look healthy in sequential tests while failing under customer bursts or multiple daemon instances. The first concurrency checks should prove that security and automation invariants hold when requests overlap.

Upstream effects:

- Workspace seat invite consumption now has a process-local claim in the memory fallback, while the Postgres path continues to use atomic `consumed_at IS NULL` updates.
- Process-local workflow scheduler fallback now claims due workflows synchronously before returning, matching the single-claim behavior expected from the Postgres `FOR UPDATE SKIP LOCKED` path.
- Tests cover parallel seat-invite consumption and parallel memory scheduler claims.

Downstream effects:

- Local/dev fallback behavior better matches production correctness expectations.
- Launch smoke can focus on browser and load behavior without relying on sequential-only guarantees.
- Silent external-write workflows remain blocked; concurrency hardening is not a reason to widen workflow capability.

Revisit when:

- A staging Postgres load harness exists for multi-worker scheduler claims, active WebSocket revocation under stream load, CRM concurrent edits, and tool-approval races.

## D-029: Provision Durable Infra Before Runtime Cutover

Decision: Provision durable production primitives (task queues, a cache, private networking, and database backups with point-in-time recovery and deletion protection) before any runtime code depends on them. The app keeps its current in-process and Postgres-only paths until queue or cache code lands and can be verified behind explicit env wiring.

Why: Switching runtime dependencies before the code reads them creates risk without benefit. Provisioning first lets an operator validate resource availability, permissions, network shape and secret storage while the customer path stays unchanged. Database backups and point-in-time recovery improve safety immediately, independent of any code change.

Upstream effects:

- No application code reads queue or cache settings yet. Workflow dispatch, notifications, webhook processing and approval delivery still run in-process with Postgres as the durable store.

Downstream effects:

- Moving one of those paths to a durable queue becomes a controlled implementation pass, not an infrastructure project.
- Cache-backed session or coordination work (for example the pub/sub wake-up noted in D-033) can be added without another provisioning delay.

Revisit when:

- Queue producer/consumer code is ready for one of the paths above.
- Cache-backed runtime code is added and needs private network access.
- Load justifies a larger database tier.

## D-030: Production React Build Is The Browser QA Contract

Decision: Browser review, local preview, smoke tests, Docker builds, and production deploys all use the compiled `dist/web` React bundle built with Bun `--production`. Source-file browser URLs such as `file://src/apps/web/index.html` are not valid visual proof for the customer app.

Why: The app can look different when React dev transforms, source HTML, stale assets, or non-daemon routing are involved. Production-grade React means the same static assets, server route handling, cache headers, and `NODE_ENV=production` assumptions are exercised before screenshots or deploy confidence count.

Upstream effects:

- `build:web` uses `--production`, which sets `NODE_ENV=production` and keeps minification.
- Docker builds the web bundle with the same production React flag.
- Browser smoke boots the local daemon with `NODE_ENV=production`.
- `bun run verify:web:prod` fails if required `dist/web` assets are missing or if the bundle still contains React dev-runtime markers.
- `bun run preview:web` gives designers and engineers a daemon-served production bundle for local review.

Downstream effects:

- Visual QA now matches the customer-serving path instead of a source/dev approximation.
- React development-only output cannot silently ship through browser smoke.
- The black/flash/wordmark class of UI regressions has a clearer verification path.
- Future platform surfaces should plug into the same production bundle contract before being treated as launch-ready.

Revisit when:

- Web assets become content-hashed and `index.html` references generated manifest filenames.
- A mobile shell or native wrapper serves the web app through a different build artifact.
- The repo moves from Bun bundling to Vite, Next.js, or another production bundler.

## D-031: Haiku Orchestrator + Opus On-Demand Oracle

Decision: The production orchestrator (web chat, `coordinator: true`) runs on Claude Haiku 4.5. Opus 4.7 is reserved for the `consult_oracle` tool, called on-demand for four decision classes only (routing, synthesis, write_confirmation, planning) with a 5-call-per-session budget. The orchestrator's tool surface is restricted to a small allowlist (today a core set plus keyword-selected domain bundles) — domain work must be delegated through the `agent`, `team`, or `skill` tools. The copywriter specialist is pinned to Sonnet 4.6 via `sonnetAgentModel()`; the other specialists run on the subagent model, Haiku 4.5 by default.

Shipped: 2026-05-22 (release v1.19.4), together with the prompt and allowlist iterations in `agents/configs/orchestrator.md` and `src/core/tools/index.ts`.

Why: At the time of the decision, Opus orchestration cost about $0.19 per chat turn against about $0.013 on Haiku. Even with roughly one turn in ten escalating to Opus, the inversion is far cheaper. Without it, Opus would be paid for every routing decision, every confirmation, every greeting.

Evidence: a 20-case orchestrator routing grade run on 2026-05-23 (grader: `scripts/grade-orchestrator-routing.ts`).

- Route accuracy: 16/20 strict (80%) / 20/20 lenient when multi-turn plans and pre-agent context loads are treated as valid.
- Oracle appropriateness: 19/20 (95%).
- Ambiguous prompts: 5/5 — every short/vague user input fired `consult_oracle` with `decision_type='routing'`.
- Write-confirmation prompts: 2/2 — every "ok" / "yes do it" after an assistant proposal triggered `consult_oracle` with `decision_type='write_confirmation'`.
- Multi-specialist DAGs: 3/3.
- Trivial direct queries: 5/5 — greetings and "what are you" answered in plain text with no tool calls.
- Total grading cost: $0.23 across all 20 cases.
- Tool distribution shifted dramatically vs the unrestricted-tool baseline: plain-text replies dropped from 9/20 to 5/20, `request_clarification` went from 0 to 1, `consult_oracle` was used responsibly on the ambiguous and write-confirmation cases.

Upstream effects:

- The code default for `NXFLO_MODEL_PRIMARY` is Haiku 4.5 on every provider (`src/shared/config/constants.ts`); production on OpenRouter uses `anthropic/claude-haiku-4.5`.
- `src/core/agents/builtin/copywriter.ts` uses `sonnetAgentModel()` instead of `defaultAgentModel()`.
- `src/core/tools/index.ts` exports the orchestrator allowlist and `getOrchestratorTools()`. It has since become `ORCHESTRATOR_CORE_TOOL_NAMES` plus `ORCHESTRATOR_DOMAIN_BUNDLES` chosen by a keyword scan of recent user messages.
- `src/apps/daemon/agentRunner.ts` resolves `coordinator: true` turns through `getOrchestratorTools()` and adds the `consult_oracle` dispatcher (Opus one-shot call, 4096 max tokens, no tool access, per-session budget of 5 calls).
- `agents/configs/orchestrator.md` documents the four oracle escalation classes plus positive-trigger heuristics that force structured tool calls instead of plain-text clarification.

Downstream effects:

- Routing decisions for vague prompts now flow through Opus via `consult_oracle` instead of being guessed by the cheaper model.
- `confirmedWrite: true` dispatches no longer rely on Haiku's own judgment — every write confirmation passes through Opus first. The `confirmed_write_dispatch` structured log event from D-026's persistence work cross-checks against `user_confirmation_quote` for hallucinated confirmations.
- Specialists with high judgment requirements get the right model: Sonnet for copywriter tone, Haiku for the rest, Opus for the orchestrator's hard decisions only.
- Domain tools (`meta_ads_create_campaign`, `wordpress_update_page`, `google_gmail_send_message`, etc.) are no longer reachable from the orchestrator directly — they must be dispatched via a specialist, which preserves the harness/budget/post-condition contract.

Accepted tradeoffs and known gaps:

- Strict grading shows 4/20 cases where Haiku takes a defensible-but-not-expected first action: status checks before data pulls, brand-voice loads before copywriter dispatch, oracle ratification of already-known routing decisions, `request_clarification` instead of guessing. None of these damage user output; they cost extra tokens.
- Oracle "ratification" pattern (case sp4) is the cost-killer to watch — Haiku sometimes calls `consult_oracle` even when its own `context` block has already articulated the answer. Each such call burns ~$0.20 on Opus for a confirmation the model didn't need. Follow-up: add a prompt rule that the oracle is not for ratification, and instrument an alert if oracle is called when the `question` and the eventual decision are textually similar.
- The 5/session oracle budget is a guess. Real production traffic patterns may need looser or tighter limits.
- Oracle invocations don't currently land in `nxflo_agent_invocations` (only the structured log event). Cost rollups by `kind='oracle'` need a small follow-up before per-model accounting is complete.
- The grading harness measures only the first tool call per case. Multi-turn plans where Haiku correctly gathers context and then delegates are graded by their first step only. A multi-turn grader would be fairer but is not blocking.

Reversibility: setting `NXFLO_MODEL_PRIMARY` to an Opus model id (for example `anthropic/claude-opus-4.7` on OpenRouter) and restarting restores the Opus orchestrator. No code change is needed.

Watch metrics:

- Structured log event `oracle_consult`. Target ratio: 5-15% of orchestrator turns. Below 5% means Haiku is under-escalating and quality may suffer; above 30% means the cost savings are evaporating.
- Cross-check query against `nxflo_agent_invocations` for `confirmed_write=true` rows where `user_confirmation_quote IS NULL` — the orchestrator-hallucinated-confirmation risk made queryable.
- Per-session `oracle_consult` count distribution. If the median session hits the 5-call cap, increase or rethink the budget.
- Specialist quality benchmarks via the standing eval suite (`bun run eval`).

Revisit when:

- Oracle invocation rate climbs above 30% of orchestrator turns or below 3% in real production traffic for two consecutive weeks.
- Cost dashboards show Opus spend exceeding 15% of total LLM cost — the cost-effective inversion is no longer holding.
- A real user complaint maps cleanly to an orchestrator routing failure that the eval suite did not catch.
- Opus becomes available on the Vertex path. Today the oracle falls back to Sonnet on Vertex (`oracleModelForProvider()` in `src/apps/daemon/agentRunner.ts`), so CLI/MCP turns do not get the same oracle.

## D-032: Connector Writes In Routines (Reversal Of The Scheduled-Write Hard Boundary)

Decision: A routine (workflow with a single `agent_call`) may invoke its granted connectors' `external_write` tools on **manual and scheduled** triggers, reversing the D-014–D-016 "scheduled/automated runs are read-only; external_write is blocked" boundary — but only under a stack of guardrails, all of which must hold:

1. **Kill switch.** `NXFLO_ROUTINE_EXTERNAL_WRITES` (default OFF in code; a deployment opts in). Off → routines are read-only exactly as before.
2. **Per-routine connector grant.** The `agent_call` node carries `connectors: string[]`. An empty/absent grant means read-only regardless of `toolMode`. The agent's tools are scoped to exactly those connectors' write tools (`writeToolsForConnectors` in `core/integrations/manifest.ts`); no other write tools are reachable.
3. **`data_write` permission.** Creating/updating a write-granting routine requires `data_write` in addition to `workflow_edit` (enforced in `routes/workflows.ts`). The editor also requires an explicit acknowledgment checkbox.
4. **Budget ceiling.** Every routine agent run is capped by `budgetCeilingUsd` (existing).
5. **Audit.** `routine.write.allowed` (per run, with connectors + tool allowlist) and `routine.write.executed` (per write tool dispatched) land in `nxflo_audit_log`.
6. **Destructive stays blocked, absolutely.** Deletes/disconnects (`*_disconnect`, `webhook_delete`, `gtm_delete_tag`) never appear in a routine's tool allowlist and remain denied by policy with no exception. Webhook-triggered external_write also stays blocked (only manual/schedule are reversed).

Why: The product target is parity with the Claude-desktop "Routines" capability — a scheduled agent that actually *does* things (send a digest, pause an over-spending campaign) rather than only drafting for review. The owner explicitly authorized scheduled connector writes knowing the unattended-action implication. The reversal is bounded so a single bad routine can't silently exfiltrate or overspend: a write needs the flag, an explicit connector grant, a privileged seat, a budget cap, and leaves an audit trail.

Mechanics: `core/workflows/policy.ts` (`CURRENT_WORKFLOW_POLICY_VERSION` → `2026-05-29.workflow-safety.v2`) maps `agent_call` `toolMode` to risk and allows `external_write` only when flag + `allowExternalWrites` (manual/schedule) + non-empty connector grant. `core/workflows/runner.ts` re-evaluates the node policy at execution, builds the connector-scoped, non-destructive write allowlist, passes it to `runAgent` via `extraAllowedTools`, and audits. `core/agents/runner.ts` unions `extraAllowedTools` onto the base read-only set and fires `onToolUse` for the audit hook.

Shipped: 2026-05-29 (R2). Builds on R1 (the Routines editor + `/api/workspace/connectors`, v1.39.0).

Reversibility: set `NXFLO_ROUTINE_EXTERNAL_WRITES=0` and restart — every routine instantly reverts to read-only; existing write grants stay stored but inert. No data migration (the grant lives in the agent node's JSON `data`).

Supersedes the absolute reading of: the 2026-05-16 "Workflow Safety Remains The Hard Boundary" note and D-014–D-016 for the **external_write-on-routines** case only. `workspace_write` (still manual + confirm), `destructive` (still blocked), and webhook-triggered writes are unchanged.

## D-033: Cross-Instance Live-Session Coordination (Postgres Lease, Poll-Not-Push)

Decision: Make the daemon's live-session runtime correct across multiple daemon instances using a single Postgres lease row per session, polled (not pushed). The row does triple duty — cross-instance single-flight, ownership, and a durable cancel flag — and replaces the in-RAM-only model where `interrupt` aborted only the local `AbortController` (so an interrupt that landed on the wrong instance silently failed). Gated behind `NXFLO_STATEFUL_COORDINATION` (default OFF); when OFF or Postgres is disabled, behavior is byte-for-byte identical to before.

Why: When a deployment runs more than one instance (session affinity, where the platform offers it, is best-effort), a "stop generation" control message can arrive on an instance that isn't running the stream. Durable session history already lets any instance rehydrate any session; what was missing was a coordination layer to route the cancel, prevent two instances racing the same session, and track ownership.

Two design choices deviate from the original plan, both driven by an architecture review against practitioner sources (Stack Overflow / Reddit / GCP docs / postmortems):

1. **Poll a durable flag, not LISTEN/NOTIFY pub/sub.** Cancel is idempotent and edge-triggered to a terminal state, so the robust mechanism is a flag the owner polls — it tolerates dropped messages. Pub/sub (Redis *or* `LISTEN/NOTIFY`) is at-most-once and loses the message exactly when a worker is mid-chunk. Additionally, a held `LISTEN` connection to a small shared-core Cloud SQL instance over the `/cloudsql` unix socket is documented to be silently killed (libpq TCP keepalives don't apply over the socket), to leak zombie slots toward the ~25-connection cap, and `LISTEN/NOTIFY` has been observed to stop delivering with no error on this exact stack. Every coordination call here is a short pooled query — no held connection.
2. **One lease table, not separate lease + turn-lock tables.** Two tables created a TTL/ownership-clobber interaction (same-instance concurrent turns share an `owner_instance`; the two TTLs fight during crash recovery). A single conditional `INSERT … ON CONFLICT … WHERE expires_at < NOW() OR owner_instance = EXCLUDED.owner_instance` is itself the single-flight gate: a fresh lease owned by a *different* instance blocks acquisition; the same instance always re-acquires (so rapid sequential turns never spuriously collide).

Mechanics:
- New module `src/core/coordination/`: `signalBus.ts` (the `SignalBus` interface + `getSignalBus()` factory swap-seam + `isCoordinationActive()` + `LEASE_TTL_SECONDS=30`/`COORD_POLL_INTERVAL_MS=2000`), `pgSignalBus.ts` (pooled-query impl, fail-open), `inMemorySignalBus.ts` (single-process fallback = current behavior), `instanceIdentity.ts` (`K_REVISION`-prefixed UUID owner id).
- Migration `0017` (`stateful_coordination_20260602`) creates `nxflo_session_leases` (`session_id` PK, `owner_instance`, `cancel_requested`, `expires_at`). No durable data — TTL-bounded runtime state.
- `agentRunner.ts` `runAgentTurn`: acquire the lease before registering/appending (reject with a new `session_busy` protocol message if a different instance owns it); a `setInterval` heartbeats the lease + reads the cancel flag every 2s and `abort()`s on cancel-or-lease-loss; `finally` clears the timer and releases the lease.
- `server.ts` interrupt handler: local `interruptSession` fast path first (covers ~all interrupts under affinity, instant); cross-instance fallback sets the cancel flag via `requestCancel` (tenancy-checked with `sessionBelongsToClient`).
- **Fail-open:** every PG coordination call returns a safe default on error (assume owner, assume not cancelled) so a DB blip can never break chat. TTL is the backstop.
- **SIGTERM:** the existing `shutdown()` already aborts all live sessions, which now triggers each turn's `finally` → `releaseLease`, so another instance can reclaim immediately; TTL (≤30s) backstops an ungraceful kill. No `index.ts` change needed.

Shipped with the flag off by default. Single-instance behavior is unchanged.

Reversibility: leave `NXFLO_STATEFUL_COORDINATION` unset (the default) — the coordination paths are skipped entirely and the daemon runs exactly as before. Migration `0017` is inert when the flag is off. No data migration to undo.

Known gaps / revisit when:
- **Use a database tier with enough connections before enabling it in production.** Shared-core Cloud SQL tiers are not SLA-covered, restart on maintenance (dropping connections), and cap connections at about 25; that cap plus zombie-slot accumulation is the realistic outage trigger.
- **Redis pub/sub wake-up** is the future latency optimization on the same `SignalBus` seam — flips the in-memory cancel flag instantly instead of waiting for the ≤2s poll. Lands with the deferred private-network work (D-029). The poll stays the source of truth.
- **Streaming resume** (replay a partial turn after a mid-stream WS drop / SIGTERM) is deferred; today a dropped turn is lost and the user reconnects + rehydrates history.
- An ungraceful crash blocks re-running *that one session* for up to the lease TTL (≤30s); graceful SIGTERM releases immediately.
- The PG cross-instance tests (`test/coordination.test.ts`) skip unless `NXFLO_PG_DSN`/`DATABASE_URL` is set; the in-memory tests cover the semantics in CI.
