# NXFLO Data Retention

This document defines the default retention posture for customer-facing NXFLO data. Retention cleanup is additive and explicit: the app does not delete records on boot. Operators must run the retention cleanup helper in execute mode after reviewing a dry run.

## Defaults

| Dataset | Default | Behavior |
| --- | ---: | --- |
| Workflow node outputs | 30 days | Minimize payloads by clearing `nxflo_workflow_runs.node_outputs` and `nxflo_workflow_node_attempts.output` for completed work. |
| Workflow runs | 90 days | Delete completed run records after run-history retention expires. Queued and running records are not deleted. |
| Workflow node attempts | 90 days | Delete completed attempt records after run-history retention expires. Running attempts are not deleted. |
| Workflow cost entries | 400 days | Delete workflow model-spend ledger rows after the financial review window expires. |
| Invite records | 30 days | Delete invite rows 30 days after consumption or expiry. Active invite records live until expiry. |
| Seat invite records | 30 days | Seat invite rows follow the invite retention window after consumption or expiry. Active seat invites live until expiry. |
| Auth sessions | 30 days | Delete expired or revoked auth session rows after the security review window expires. |
| Audit logs | 400 days | Delete audit log rows after the compliance review window expires. Audit payloads are already bounded and secret-redacted before insertion. |
| Lead records | 730 days | Delete lead disposition rows after customer-data retention expires. |
| Generated content | 365 days | Delete content library rows after generated-content retention expires. Manual deletion remains immediate. |

## Cleanup Helper

The policy and cleanup statements live in `src/core/privacy/retention.ts`.

- `buildPostgresRetentionStatements()` returns the planned SQL and cutoffs.
- `runPostgresRetentionCleanup({ dryRun: true })` previews the plan and does not delete data.
- `runPostgresRetentionCleanup({ dryRun: false })` executes the cleanup statements.

Operator commands:

```bash
bun run ops:retention:dry-run
bun run ops:retention:apply -- --yes
```

Dry runs write a JSON report under `output/retention/` by default. Use `--report <path>` to choose a path, `--json` for machine-readable output, or `--no-report` for console-only previews.

To review retention impact daily, schedule `bun run ops:retention:dry-run -- --json --report <path>` with any scheduler you run. Schedule dry runs only; keep apply a manual step (see D-019 in [DECISIONS.md](DECISIONS.md)).

Execution requires both `--apply` and `--yes`. `bun run ops:retention:apply` without `-- --yes` fails without deleting data.

Cleanup is Postgres-only. Filesystem compatibility storage remains governed by manual workspace archival until a filesystem cleanup job is added.

Example override:

```bash
bun run ops:retention:dry-run -- --workflow-payload-days 14 --audit-log-days 400
```

## Deactivation

Workspace deactivation stops access immediately:

- HTTP auth fails because workspace token validation requires an active workspace.
- WebSocket sessions are closed and live agent turns are aborted by the daemon when deactivation happens through the admin route.
- Existing auth sessions also become invalid because session validation reloads the workspace and checks the active flag.

Deactivation is not the same as deletion. It preserves records until the retention cleanup policy removes eligible rows.

## Privacy Notes

- Workflow payload minimization happens before run deletion so operational history can remain useful while sensitive node outputs age out faster.
- Audit logging redacts secret-shaped keys and bounds payload size before persistence.
- One-time invite records store hashed invite tokens, not raw invite tokens.
- One-time seat invite records also store hashed tokens; workspace user rows keep role/status history until account cleanup is defined.
- Retention windows are defaults and can be overridden at cleanup call sites, but production changes should be documented here before execution.
