# NXFLO Security Baseline (Phase 1)

This document defines the minimum production hardening posture for an nxflo deployment. `PUBLIC_URL` below means the public origin of your deployment.

## Scope

Phase 1 focuses on immediate risk reduction:

- lock bootstrap exposure
- prevent API routing ambiguity
- remove token leakage patterns
- reduce browser token exposure
- detect refresh-token replay anomalies
- enforce validation on every deployment

## Implemented Controls

1. Admin bootstrap lock
- `/api/admin/setup` only works when no admin token exists (`src/apps/daemon/routes/admin.ts`).
- When `NXFLO_ADMIN_BOOTSTRAP_TOKEN` is set, bootstrap requires the same value in the `X-Bootstrap-Token` header.
- When it is not set, bootstrap is allowed only from a `localhost` / `127.0.0.1` / `[::1]` Host header and only when `NODE_ENV` is not `production`. Otherwise it returns `503` (locked) (`src/apps/daemon/bootstrap.ts`).

2. API routing hardening
- Unknown `/api/*` requests return explicit JSON `404`.
- `/api/*` requests do not fall through to SPA HTML.

3. Browser session hardening (cookie auth)
- Browser auth can run in cookie mode via `X-NXFLO-Auth-Mode: cookie`.
- Server sets workspace session cookies with:
  - `HttpOnly`
  - `Secure` (in production)
  - `SameSite=Lax`
- Cookie names:
  - access: `nxflo_at` (path `/`)
  - refresh: `nxflo_rt` (path `/api/auth`)
- Web client no longer depends on JS-readable storage for primary workspace auth.

4. CSRF protections for cookie-authenticated writes
- Cookie-authenticated write routes require `X-NXFLO-CSRF: 1`.
- If an `Origin` header is present, it must match app origin.
- This is enforced on cookie-authenticated session-changing and workspace write flows.

5. Token transport hardening
- Public Google callback no longer redirects with workspace token in URL.
- Server now issues workspace session cookies directly and redirects without auth tokens.
- Workspace WebSocket auth uses short-lived, single-use random tickets stored server-side (`issueWorkspaceWsTicket()` in `src/core/auth/sessionTokens.ts`).
- New workspace invites use one-time `/login#invite=...` tokens; direct workspace-token links are legacy compatibility only.
- Workspace seat invites use one-time `/login#seatInvite=...` tokens and require the invited user to set a password before session issuance.
- Legacy `/login#token=...` exchange is controlled by `NXFLO_LEGACY_WORKSPACE_TOKEN_EXCHANGE` during the transition window.

6. Refresh replay anomaly detection
- Refresh tokens are tracked with explicit session family lineage (`familyId`).
- Replay or rotation mismatch revokes the full affected family.
- Anomalies are logged to:
  - `$NXFLO_HOME/security/auth_anomalies.jsonl` (`NXFLO_HOME` defaults to `~/.nxflo`)

7. Secret hygiene gates
- `scripts/security-scan.sh` fails on committed live keys/private keys.
- Scan also fails if query-token transport appears in web/daemon auth paths.

8. Validation gates
- CI (`.github/workflows/ci.yml`) runs `bun run typecheck`, `bun run build:web`, `scripts/security-scan.sh`, `bun run test:run`, and `scripts/security-smoke.sh` against a daemon started inside the job.
- `scripts/security-smoke.sh` probes auth and security-sensitive routes. Point it at a deployment with `NXFLO_SMOKE_BASE_URL`.

9. Retention and payload minimization
- Default retention windows are documented in `docs/DATA_RETENTION.md`.
- Workflow node outputs are minimized before workflow run records are deleted.
- Retention cleanup is dry-run by default and must be explicitly executed by an operator.

## Transitional Compatibility

To avoid breaking non-browser integrations in one cutover:

- `/api/auth/exchange` and `/api/auth/login` still return token payloads by default for non-cookie clients.
- Cookie-mode clients explicitly opt in with `X-NXFLO-Auth-Mode: cookie`.
- Server still accepts bearer access tokens for API/script and test tooling.
- Legacy workspace email/password login remains as a fallback while first-party seats are seeded from existing workspace credentials.

## Operator Checklist

Before deploying:

```bash
bun run typecheck
bun run security:scan
bun run test
```

After deploying:

```bash
NXFLO_SMOKE_BASE_URL=<your PUBLIC_URL> bun run security:smoke
```

## Secrets For Production

- An LLM credential: `ANTHROPIC_API_KEY`, or Vertex credentials with `USE_VERTEX=1` and `VERTEX_PROJECT`. `OPENROUTER_API_KEY` with `USE_OPENROUTER=1` serves web-client turns only; CLI, MCP and background turns still need one of the other two (`src/apps/daemon/agentRunner.ts`).
- `NXFLO_OAUTH_STATE_SECRET` (signs OAuth state for Google, Meta and other connect flows; there is no fallback outside local development).
- `NXFLO_ADMIN_BOOTSTRAP_TOKEN` (required for the first-time bootstrap path on a non-local host).
- `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` when Google login or Google integrations are used.
- `GOOGLE_CALENDAR_SYNC_FUNCTION_TOKEN` when the Calendar sync Cloud Function is used.
- Stripe secrets when billing is used (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, price ids).
- Postgres credentials when Postgres is used (`NXFLO_PG_DSN`, or `PGHOST`/`PGDATABASE`/`PGUSER`/`PGPASSWORD`).

## Out Of Scope For Phase 1

- private admin ingress / IAP-only admin plane
- full device/session inventory UI
- external pentest and formal incident response program
- per-customer environment isolation

These are tracked as later-phase security roadmap items.
