# Safety Architecture

Status: historical record of the safety-first architecture pass. It explains why the current controls exist; verify current behavior in code before relying on a detail.

## Purpose

This document explains what we changed in NXFLO, why we changed it, what upstream and downstream effects we were protecting, and what remains. It is the narrative companion to the decision log, [DECISIONS.md](DECISIONS.md).

The short version: we moved NXFLO from a powerful internal-style operator console toward a safer customer-facing SaaS architecture. The priority was not polish first. It was safety, persistence, route stability, authorization, observability, and repeatable verification.

## Executive Summary

We implemented the safety-first architecture pass in this order:

1. Workflow safety and scheduler correctness.
2. Product shell consolidation.
3. Daemon route split with route contract protection.
4. One-time invite links.
5. Navigation simplification and RBAC baseline.
6. Postgres migration discipline and query performance indexes.
7. Audit logs, metrics, policy versioning, idempotency, and workflow durability.
8. Session and WebSocket lifecycle hardening.
9. Retention dry-run foundation.
10. Browser journey smoke tests.
11. Changed-code lint and no-nesting guardrails.

The core safety architecture is now in place. The main remaining architecture work is continued daemon route extraction for non-integration routes, followed by product maturity work around role and seat management and production retention scheduling.

## Why We Did This

NXFLO is being shaped as customer-facing SaaS, not only an internal command center. That changes the bar.

Before this pass, the application had powerful automation and integrations, but several risks were too high for broader customer exposure:

- Workflows could become a silent execution surface for writes, emails, webhooks, GTM changes, ad operations, or destructive actions.
- Scheduled workflows needed cross-instance safety so multiple daemon instances could not double-fire jobs.
- Long-lived workspace-token invite links were durable credentials if leaked.
- The app had modern routing mixed with legacy shell behavior.
- The daemon had too much route logic in one large file, making security review and route-order changes risky.
- Session, impersonation, and WebSocket behavior needed clearer revocation semantics.
- Schema changes needed migration discipline before more production state accumulated.
- Tests existed, but did not fully prove real browser journeys or route contracts.
- There was no lint command enforcing the "flat code unless nesting is needed" direction.

The goal was to reduce blast radius before adding more product surface area.

## Guiding Principles

### Safety Before Product Polish

We prioritized the operating layer first. A better-looking product around unsafe automation would make the risk harder to see and easier to trigger.

### Additive Migrations First

Schema work is additive and tracked through immutable migration ids. Existing customers should not lose access during rollout.

### Preserve Public Interfaces

Existing route paths and response shapes remain stable. New metadata and storage are additive. This lets us refactor internals without breaking current customers.

### Block Risky Automation By Default

Workflow automation now defaults to safe read-only behavior for scheduled and webhook triggers. Manual workspace writes require explicit confirmation. External writes and destructive actions remain blocked in workflows for this pass.

### Test The Contracts Before Splitting More Code

The daemon split is only safe if route method, auth, status, and response contracts are pinned first. We expanded tests before continuing deeper extraction.

## What We Implemented

## 1. Workflow Safety

### What Changed

Workflow nodes now carry explicit policy metadata:

- `read`
- `workspace_write`
- `external_write`
- `destructive`
- `blocked`

The policy starts from tool read-only metadata and then applies explicit overrides for risky tools. `/api/workflows/nodes` exposes policy metadata so the UI can explain locked nodes and show why something is blocked.

Execution rules now enforce:

- Scheduled workflows: `read` nodes only.
- Webhook workflows: `read` nodes only.
- Manual UI runs: `read` plus `workspace_write` only after explicit confirmation.
- `external_write`, `destructive`, and `blocked` nodes: blocked in workflows for this pass.

### Why

Workflows are an automation surface. If unsafe tools can run silently, NXFLO could accidentally send emails, write sheets, fire webhooks, change GTM, mutate ad campaigns, or delete data without a person clearly approving it.

### Upstream Effects

- Tool metadata became security-relevant.
- Workflow catalog responses gained policy fields.
- Workflow runner must validate before execution.
- Builder UI needs policy display and disabled-node behavior.
- Tests need policy matrix coverage.

### Downstream Effects

- Workflows are safe enough to expose more broadly.
- Product can distinguish "unavailable because unsafe" from "broken".
- Future external-write support has a clear prerequisite: idempotency and permission coverage.

## 2. Atomic Scheduler Claiming

### What Changed

The scheduler moved from a fetch-then-mark model to atomic Postgres claiming with row-level locking:

- Due workflows are claimed with `FOR UPDATE SKIP LOCKED`.
- Claimed workflows are rescheduled inside the same transaction.
- The memory fallback remains process-local for non-Postgres environments.
- The due-claim transaction uses a single physical Postgres session.

### Why

A deployment can run multiple daemon instances. If two instances read the same due workflow before either marks it complete, the workflow can double-fire. That is acceptable for no-op reads, but dangerous for future writes.

### Upstream Effects

- Scheduler storage needs Postgres transaction semantics.
- Workflow schema needs next-run state.
- Tests must prove duplicate claims do not occur.

### Downstream Effects

- Scheduled workflows cannot double-fire across daemon instances.
- Future writes are less likely to duplicate from scheduler race conditions.

## 3. Product Shell Consolidation

### What Changed

Login, onboarding, chat, and settings now live in the modern router in `main.tsx`.

Implemented:

- Modern `/login`, `/onboarding`, `/chat`, and `/settings` routes.
- Chat surface extracted from legacy `App.tsx` into a route/component.
- Connected settings page using current session data.
- Route guards for auth, onboarding, and superuser surfaces.

### Why

The mixed legacy shell made routing bugs easier, smoke tests harder, and product behavior less predictable. Customer-facing SaaS needs a clean shell where auth state, route guards, navigation, and WebSocket providers are consistent.

### Upstream Effects

- Depends on `AuthProvider`, `SessionProvider`, `WebSocketProvider`, and route guards.
- Settings and chat needed to use current session context.

### Downstream Effects

- Customer-facing routes are easier to test.
- Browser smoke tests can exercise the real app.
- Legacy catch-all behavior can be retired more safely over time.

## 4. Daemon Route Split And Contract Protection

### What Changed

The daemon route monolith has been partially split into focused handlers:

- Admin
- Auth
- Billing
- Factory-backed ad platforms
- Public demo capture
- System health/metrics/robots routes
- Google AdSense
- Google Ads briefs
- Google Apps
- Google Cloud
- Meta Ads
- Meta Pages custom routes
- Public webhook verification routes
- WebSocket
- Workflows
- Intel
- Webhooks
- Stripe webhook
- Pipedrive webhook
- Static serving
- WordPress
- Workspace data/content/session routes
- Workspace switcher routes
- Workspace utility routes

Route contracts were expanded to protect:

- Auth routes
- Admin routes
- Workspace routes
- Data/content/session routes
- Workspace switcher routes
- Workspace utility routes
- System health/metrics/robots routes
- Integration routes
- Intel routes
- Static fallback behavior
- Dynamic workflow routes
- Dynamic admin/content/data/session/Intel item routes

We also fixed a contract gap: `/api/admin/setup` is now in the allowed-method table, so wrong-method requests receive the standard `405` JSON body and `Allow` header instead of falling through.

The workspace data route extraction moved workspace memory, content calendar, content library, lead disposition, and session-delete behavior into `src/apps/daemon/routes/workspaceData.ts`.
The workspace switcher extraction moved workspace availability and session-switch behavior into `src/apps/daemon/routes/workspaceSwitcher.ts`.
The workspace utility extraction moved workspace status, budget, WebSocket ticket issuance, tool approvals, onboarding writes, and self-serve credential updates into `src/apps/daemon/routes/workspaceUtilities.ts`.
Auth route extraction moved login, signup, token exchange, refresh, revoke, revoke-all, and public Google OAuth behavior into `src/apps/daemon/routes/auth.ts`.
WordPress route extraction moved status, connect, disconnect, schema audit, and page-list behavior into `src/apps/daemon/routes/integrationsWordpress.ts`.
Google AdSense route extraction moved status and earnings behavior into `src/apps/daemon/routes/integrationsGoogleAdSense.ts`.
Factory-backed ad-platform route extraction moved generated status/connect/callback/disconnect wiring for Google Ads, TikTok, Pinterest, LinkedIn, Snapchat, and Meta Pages into `src/apps/daemon/routes/integrationsAdPlatforms.ts`.
Google Ads brief route extraction moved brief list/detail behavior and the NDJSON apply stream into `src/apps/daemon/routes/integrationsGoogleAdsBriefs.ts`.
Google Apps route extraction moved Calendar/App status, connect, callback, disconnect, sync, event, free/busy, and audit behavior into `src/apps/daemon/routes/integrationsGoogleApps.ts`.
Google Cloud route extraction moved status, connect, callback, disconnect, and bootstrap behavior into `src/apps/daemon/routes/integrationsGoogleCloud.ts`.
Meta Pages custom route extraction moved active-page selection and publish behavior into `src/apps/daemon/routes/integrationsMetaPagesCustom.ts`.
Meta Ads route extraction moved status, metrics, OAuth, realtime snapshot/SSE, disconnect, and data-deletion callback behavior into `src/apps/daemon/routes/integrationsMetaAds.ts`.
Static route extraction moved asset serving, immutable cache detection, scanner/probe rejection, and SPA fallback behavior into `src/apps/daemon/routes/static.ts`.
System route extraction moved robots, health, and admin metrics behavior into `src/apps/daemon/routes/system.ts` while keeping metrics behind the existing rate-limit and admin-guard order.
Public demo route extraction moved lead-capture parsing, validation, persistence, Meta CAPI dispatch, and email notification wiring into `src/apps/daemon/routes/demo.ts`.
Public webhook extraction moved Meta verification/events and Notion verification/events into `src/apps/daemon/routes/webhooks.ts` while preserving fallthrough to generic webhook handling for unsupported methods.
Core route dependency construction moved into `src/apps/daemon/coreRouteDeps.ts`, covering metrics, WebSocket upgrade, admin, demo, auth, billing, data-export guard, Intel, Workflow, API-not-found, and static dependency bags without changing route order.
WebSocket lifecycle extraction moved socket state, per-connection and workspace rate buckets, session revalidation, safe client overrides, close helpers, message dispatch, and WebSocket metrics into `src/apps/daemon/websocketLifecycle.ts`.

### Why

Splitting the daemon is the right direction, but extracting routes without tests risks changing behavior invisibly. Route order, method handling, auth failures, and fallback behavior are all part of the public contract.

### Upstream Effects

- Shared middleware and helpers must remain centralized.
- Extracted handlers need injectable dependencies for tests.
- Allowed-method maps must match real routes.

### Downstream Effects

- Further daemon extraction is now safer.
- Security review can focus on smaller route groups.
- Contributors have clearer ownership boundaries.
- Data/content/session route behavior can be tested without walking through the full daemon handler.
- Workspace switch behavior can be reviewed around owner-email authorization and CSRF checks without scanning unrelated workspace APIs.
- Public webhook verification can be reviewed before the generic `/api/webhooks/:id` matcher, which protects route ordering for `meta` and `notion`.
- Demo lead capture can be tested around CORS, rate limiting, request parsing, persistence, and background side effects without walking the daemon monolith.
- Workspace utility behavior can be reviewed around auth, CSRF, role/billing/session response shape, memory writes, and credential hashing without scanning unrelated integration code.
- System health and metrics behavior can be reviewed around degraded Postgres responses, admin guarding, and snapshot reads without scanning the full request handler.

## 5. Invite-Link Replacement

### What Changed

New invite links now use one-time records with:

- Hashed random tokens.
- Workspace/client reference.
- `expiresAt`.
- `consumedAt`.
- Default 14-day TTL.

New links use:

- `/login#invite=...`

Legacy links remain compatibility-only:

- `/login#token=...`

`/api/auth/exchange` accepts `inviteToken` while preserving legacy `workspaceToken` behind a transition flag.

### Why

Long-lived workspace-token links behave like durable credentials. If an old invite email leaks, the workspace remains exposed. One-time expiring invite records reduce that risk.

### Upstream Effects

- Admin workspace creation changed invite generation.
- Stripe provisioning changed invite generation.
- Login exchange accepts new invite tokens.
- Email templates and docs needed updates.

### Downstream Effects

- Leaked invite emails stop being durable workspace credentials.
- Support has a transition window for legacy links.
- Future seat-level invites have a safer base model.

## 6. Navigation Simplification

### What Changed

Primary customer navigation is now:

- Chat
- Data
- Workflows
- Library
- Integrations
- Analytics

Settings stays pinned lower. Intel and Admin are superuser-only and hidden from normal customer navigation. Role permissions now determine whether surfaces like Data, Workflows, Library, and Integrations appear.

### Why

Customers should see a product, not a toolbox. Navigation needed to match the SaaS shape and reduce first-use confusion while still protecting privileged surfaces.

### Upstream Effects

- Sidebar depends on session role and permissions.
- `/api/workspace/status` returns role and permission metadata.

### Downstream Effects

- First-time users see clearer product positioning.
- Superuser surfaces stay hidden and server-guarded.
- Browser smoke tests can verify role-specific navigation.

## 7. Postgres Migration Discipline

### What Changed

Added explicit migration ownership:

- Canonical migration command: `bun run migrate:postgres-schema`.
- Status command: `bun run migrate:postgres-schema -- --status`.
- Dry-run command: `bun run migrate:postgres-schema -- --dry-run`.
- Migration state table: `nxflo_schema_migrations`.
- Additive baseline migration.
- `/health` reports Postgres migration status.
- Deploy order and rollback notes live in `docs/cloud-sql-postgresql-migration.md`.

### Why

Boot-time table creation is useful as a safety net, but not enough for production rollout. Workflow runs, invite records, audit logs, auth sessions, idempotency records, roles, and retention all rely on durable schema.

### Upstream Effects

- Future schema changes must be immutable migrations.
- Rollout order becomes part of the change plan.

### Downstream Effects

- Fresh environments can bootstrap predictably.
- Existing environments can upgrade without losing customer state.
- Rollback behavior is easier to reason about.

## 8. Postgres Query Performance

### What Changed

Added additive performance indexes for known hot paths:

- Session entries by client/session/event/id.
- Session lookup by session id.
- Workflow run history by client/workflow/start time.
- Workflow node lookup for webhook triggers.
- CAPI stream lookup by client/user zip/id.
- Lead disposition listing with descending id tie-breaker.

### Why

The product is accumulating operational history. Improving known hot-path indexes now is lower risk than waiting for performance incidents and doing larger rewrites under pressure.

### Upstream Effects

- Query performance changes are tracked through schema migrations.
- Future query-plan work can compare against this baseline.

### Downstream Effects

- Common reads should be more predictable.
- Scheduler and workflow history paths are better prepared for production usage.

## 9. Audit Log Foundation

### What Changed

Added durable audit events for security-sensitive actions:

- Workflow runs allowed.
- Workflow runs blocked.
- Manual workspace-write confirmations.
- Invite issued, consumed, expired, rejected, inactive workspace.
- Admin impersonation start and stop.
- Billing mutations.
- Integration connect and disconnect.

Audit payloads redact secret-shaped values and bound payload size.

### Why

When automation is blocked or security-sensitive state changes, support and security need explainability: who did what, where, when, and why. "It was blocked" is not enough.

### Upstream Effects

- Workflow runner and invite flows emit audit events.
- Billing and integration routes emit audit events.
- Admin impersonation emits audit events.

### Downstream Effects

- Support can investigate.
- Security review has a durable event trail.
- Future customer-facing audit views have a foundation.

## 10. Workflow Policy Versioning

### What Changed

Added a current workflow policy version and persisted policy metadata:

- Save-time validation version.
- Save-time validation timestamp.
- Save-time validation failures.
- Run-time policy version.
- Run-time policy failures for blocked runs.

The builder and run history expose policy version and failures.

### Why

Workflow safety rules will evolve. A workflow may become blocked because policy changed, not because the workflow itself changed. Customers and support need to know which policy made the decision.

### Upstream Effects

- Workflow schema carries policy metadata.
- Workflow save and run paths validate and persist policy state.

### Downstream Effects

- Newly blocked workflows can be explained.
- Future policy migrations can be staged with better visibility.

## 11. Workflow Idempotency

### What Changed

Added idempotency helpers and ledgers:

- Stable run-level idempotency key.
- Stable node-level idempotency key.
- Node attempt claiming and completion.
- Postgres-backed and process-local fallback ledgers.
- Reused completed node results on retry.
- Retry from run history preserves original run key.
- Tool execution context now carries workflow idempotency keys.

External-write and destructive tools remain blocked.

### Why

Scheduler locking prevents duplicate claims, but individual node effects still need idempotency before write-capable workflow tools are enabled. Retried nodes must not resend emails, rewrite sheets, or duplicate external mutations.

### Upstream Effects

- Runner tracks node attempts.
- Workflow run history carries retry keys.
- Tool context carries future upstream idempotency inputs.

### Downstream Effects

- Retried runs can dedupe work.
- External writes have a safer path to future enablement.

## 12. Workflow Durability Controls

### What Changed

Added controls for long-running or failing workflows:

- Execution timeout behavior.
- Per-node timeout policy.
- Retry policy by failure type.
- Cancellation path for active runs.
- Run lifecycle documentation.
- Retention rules for run logs and outputs.

### Why

A stuck workflow should not run forever, silently retry forever, or leave users without an explanation.

### Upstream Effects

- Runner needs cancellation and timeout handling.
- UI needs run history and status clarity.

### Downstream Effects

- Users can see why a run failed or was cancelled.
- Operators can stop active runs.
- Future retention policies can clean old run outputs.

## 13. Observability And Metrics

### What Changed

Added safety metrics for:

- Workflow runs started, blocked, completed, failed, cancelled.
- Scheduler ticks, claims, dispatches, and errors.
- Invite issued, consumed, rejected, expired, inactive workspace.
- Auth login, exchange, and refresh success/failure.
- Route group errors.

`/api/metrics` exposes safety metrics alongside request and Postgres metrics.

### Why

Feature flags and safety policies are only useful if we can see when they misbehave. Metrics let us detect policy block spikes, invite exchange failures, scheduler errors, or route regressions.

### Upstream Effects

- Runtime paths record counters.
- Admin metrics route requires superuser/admin access.

### Downstream Effects

- Incident response gets a faster signal.
- Future alerting can use these counters.

## 14. RBAC And Entitlements

### What Changed

Added workspace roles:

- `owner`
- `admin`
- `operator`
- `analyst`
- `billing-only`

Added permissions:

- `workflow_edit`
- `workflow_run`
- `integration_connect`
- `billing_access`
- `invite_issue`
- `admin_impersonation`
- `data_export`

Two more permissions were added after this pass: `seat_manage` and `data_write` (see `src/core/auth/rbac.ts`).

Server routes now enforce permissions for workflows, billing, integration mutations, and data export reads. Admin and Intel remain superuser-only. Unknown or missing roles default to `owner` during migration safety.

### Why

Customer versus superuser is not enough. Even before full seat management, workspace capabilities need a consistent permission model.

### Upstream Effects

- Workspace records and DB storage carry role.
- `/api/workspace/status` returns role and permissions.
- Route guards use shared RBAC helpers.

### Downstream Effects

- Normal customers cannot see or call superuser-only surfaces.
- Billing-only and analyst roles can be restricted without breaking login.
- Future seat management has a permission vocabulary to build on.

## 15. Session And WebSocket Lifecycle

### What Changed

Hardened behavior for:

- Workspace deactivation.
- Revoke-all sessions.
- Refresh expiry.
- Impersonation exit.
- WebSocket ticket expiry.
- Active WebSocket after session revoke.

WebSocket tickets are one-time and expiring. WebSocket auth state is revalidated before processing client messages. Revoke-all and admin deactivation close workspace sockets and abort live sessions. The lifecycle module now owns WebSocket state, rate limits, safe client overrides, close helpers, message dispatch, and metrics outside the daemon route composition file.

### Why

An HTTP session being revoked should not leave a live WebSocket with continued access. Browser sessions, impersonation state, and sockets need to agree on auth status.

### Upstream Effects

- Session tokens carry session ids and workspace session versions.
- WebSocket ticket consumption returns session context.
- Live session registry can abort by client, session, or socket.
- `webServer.ts` delegates socket open/message/close behavior to `websocketLifecycle.ts`.

### Downstream Effects

- Revoked sessions cannot keep using a live socket indefinitely.
- Impersonation exit returns cleanly.
- Deactivated workspaces lose API and WebSocket access.
- WebSocket lifecycle behavior can be tested directly without starting Bun.

## 16. Retention And Privacy Foundation

### What Changed

Defined retention rules and added dry-run cleanup reporting for:

- Workflow runs.
- Node outputs.
- Invite records.
- Audit logs.
- Auth sessions.
- Lead records.
- Generated content.

Cleanup is dry-run first and explicit apply only.

### Why

NXFLO will accumulate sensitive operational history. We need retention discipline before that data becomes large or hard to reason about.

### Upstream Effects

- Privacy policy maps to database tables.
- Cleanup command reports what it would do before deleting.

### Downstream Effects

- Operators can review cleanup before enabling scheduled apply.
- Destructive cleanup is not silently introduced.

## 17. Browser Journey Smoke Tests

### What Changed

Added `bun run smoke:browser`, backed by Playwright.

The smoke server:

- Creates temporary filesystem-only workspaces.
- Starts the real daemon.
- Avoids touching real local NXFLO data.

Browser journeys cover:

- Login.
- Onboarding gate.
- Chat render.
- Settings render.
- Revoke-all sessions.
- Permission-aware navigation.
- Superuser/Admin guard.

### Why

Unit and route tests prove internals. Browser smoke tests prove the real user journey still works through cookies, auth refresh, route guards, WebSocket tickets, RBAC navigation, and settings actions.

### Upstream Effects

- Added Playwright dev dependency.
- Added smoke config and seeded smoke server.
- First local setup may require `bunx playwright install chromium`.

### Downstream Effects

- Product shell changes become safer.
- Auth lifecycle behavior is verified from a customer perspective.
- Navigation and superuser guards are checked in a real browser.

## 18. Changed-Code Lint And No-Nesting Guardrails

### What Changed

Added Biome linting and a changed-code lint wrapper:

- `bun run lint`
- `bun run lint:fix`
- `biome.json`
- `scripts/lint-changed.ts`

Formatter is disabled to avoid broad style churn.

Lint rules enforce:

- No nested ternaries.
- No useless `else` after early return/break/throw/continue.
- No deeply nested callbacks.
- Unused imports in changed files.
- High cognitive complexity warnings.

The lint command checks changed and untracked code files first.

### Why

The repo has legacy lint debt. Turning on full-repo lint as an error gate would create a noisy cleanup unrelated to the architecture track. Changed-code lint gives us enforcement for current work while leaving legacy cleanup as an explicit future task.

### Upstream Effects

- New work has a real lint command.
- The "no unnecessary nesting" preference is now enforceable.

### Downstream Effects

- Future route extraction should trend toward flatter handlers.
- Whole-repo lint can be tightened after monolith complexity is reduced.

## Validation Performed

The current safety architecture pass was verified with:

- `git diff --check`
- `bun run lint`
- `bun run typecheck`
- `bun run test`
- `bun run build`
- `bun run security:scan`
- `bun run smoke:browser`

Results observed at the time of this pass:

- `bun run lint`: changed code files passed.
- `bun run test`: 112 tests passed.
- `bun run smoke:browser`: 4 browser journeys passed (the suite has since grown to 5).
- `bun run build`: passed.
- `bun run security:scan`: passed.

## What We Deliberately Did Not Do Yet

### We Did Not Enable External-Write Workflow Nodes

External-write and destructive workflow nodes remain blocked. This is intentional. The idempotency foundation exists, but each write-capable tool still needs upstream idempotency handling, permission decisions, and user-facing review.

### We Did Not Turn On Whole-Repo Lint As An Error Gate

Whole-repo Biome lint exposes existing legacy lint debt. We started with changed-code lint so new work is held to the standard without mixing a large cleanup into the architecture pass.

### We Did Not Fully Eliminate Daemon Orchestration Debt

Route groups, the sensitive Intel/Workflow auth gates, the ordered route-dispatch loop, route dependency builders, and WebSocket lifecycle now live behind focused helpers, but `webServer.ts` still owns bootstrap orchestration, shared helper wiring, HTTP rate limits, request metrics, and request security headers/cookies.

### Customer Seat Management Is Now First-Party

Workspace RBAC now has first-party seat identity. Existing workspace email/password login remains as a compatibility fallback, but active seats are checked first and sessions can carry a user id plus effective role.

### We Did Not Schedule Production Retention Apply

Retention dry-run exists. Production apply should wait until operational reports are reviewed and scheduling/alerting is agreed.

## Current Risk Profile

### Risks Reduced

- Silent unsafe workflow execution.
- Duplicate scheduled workflow firing across instances.
- Durable leaked invite links.
- Route regressions during daemon extraction.
- Superuser/admin surface exposure to normal customers.
- Revoked sessions continuing through active WebSockets.
- Schema drift without migration ownership.
- Workspace-level role sharing without per-user disable or role-change controls.
- Lack of auditability for sensitive actions.
- Lack of real browser journey verification.

### Remaining Risks

- Remaining `webServer.ts` bootstrap/helper orchestration and request lifecycle wiring should still be reduced.
- Some success-path route contracts require injectable handlers before they can be tested cleanly.
- Full-repo lint debt remains.
- Browser smoke needs expanded coverage for seat invite acceptance and role-specific navigation.
- Retention apply is not yet scheduled.
- External-write workflows remain intentionally unavailable.

## Next Recommended Work

### 1. Continue Daemon Orchestration Cleanup

Now that route contracts are broader, Intel/Workflow guards are handler-owned, the first-match dispatch loop is tested, route order is pinned by a manifest, pre-dispatch canonical/method/rate-limit helpers are extracted, route step construction lives outside `webServer.ts`, core/integration/webhook/workspace dependency construction has dedicated helpers, and WebSocket lifecycle is extracted, keep reducing the daemon without changing public routes:

- Keep rate limits, metrics, CORS, CSP, cookie helpers, and auth context wiring centralized.
- Extract request lifecycle and shared helper orchestration only when tests can prove the public behavior stays stable.

Preserve every route path and response shape.

### 2. Add Success-Path Contracts As Handlers Are Extracted

For monolith routes that are still hard to test cleanly, add injectable handlers first, then add success-path tests.

Targets:

- Auth login/exchange/refresh/revoke.
- Workspace status/onboard/switch.
- Content item mutations.
- Lead disposition mutations.
- Integration connect/callback behavior with mocked provider dependencies.

### 3. Tighten Lint In Stages

Keep changed-code lint mandatory. After daemon extraction reduces complexity, consider:

- Raising cognitive complexity from warning to error for changed files.
- Adding whole-repo lint as a non-blocking CI report.
- Cleaning legacy unused imports and nested ternaries in focused batches.

### 4. Prepare Customer Role And Seat Management

Use current workspace RBAC as the permission vocabulary, but add user/seat identity before exposing role management to customers.

### 5. Continue Productizing Local CRM

CRM ownership and bounded custom fields now exist locally. Continue productizing the CRM without changing the external-write stance:

- Filtering and reporting that can use local owner/custom-field state before any provider sync is approved.
- Customer-facing import/export controls once audit and retention expectations are settled.
- Typed field definitions if customers need reusable custom-field schemas.

### 6. Schedule Retention Apply After Review

Review dry-run reports, set alerting expectations, then schedule production retention cleanup.

## Architectural Bottom Line

The application is now much closer to a safe SaaS architecture:

- Automation has explicit policy.
- Scheduling has atomic claims.
- Invites are one-time and expiring.
- Sessions and WebSockets share revocation semantics.
- RBAC exists server-side and in navigation.
- Schema changes are migratable.
- Sensitive actions are auditable.
- Route behavior is tested.
- Browser journeys are tested.
- Scheduled agent outputs have a sanitized read-only inbox.
- Retention cleanup is dry-run first and needs an explicit apply.
- New code has lint and flat-code guardrails.

The remaining work is less about discovering the safety model and more about finishing the extraction and productizing the controls we already put in place.
