---
type: skill
skill_id: 07-deploy-check
description: Wrap deploys with snapshot + canary + rollback-on-fail. No destructive op skips this.
whenToUse: Use before any gcloud run deploy / gcloud functions deploy / Cloud SQL replace / Firestore import / Secrets
  Manager write.
context: inline
status: live
updated: 2026-04-22
tags:
  - nxflo
  - skill
  - deploy
  - verify
  - rollback
  - safety
verification:
  - type: file_exists
    path: "{{inputs.deploy_log_path}}"
  - type: frontmatter_has
    path: "{{inputs.deploy_log_path}}"
    keys:
      - target
      - change
      - blast_radius
      - rollback
  - type: budget_under
    usd_per_invocation: 0.05
---

# 07. Deploy Check

Wrap every deploy with a snapshot + canary + rollback-on-fail cycle. Matches the harness rule "snapshot before destructive ops." The most boring skill and the most load-bearing.

## Trigger

- Any skill or CLI invokes a `gcloud run deploy`, `gcloud functions deploy`, `gcloud sql ...` replace, Firestore import/export, or Secrets Manager write
- `deploy.sh` / `bun run deploy` is about to run
- Platform integration pushes a breaking change (new API version, new OAuth scope)
- User says "deploy X" / "ship Y"

## Inputs

| Input | Required | Source |
|---|---|---|
| `target` | yes | service / function / resource being deployed |
| `change_summary` | yes | one-sentence description of what's changing |
| `blast_radius` | yes | "contained" (single service, reversible in seconds) \| "service" (affects one consumer) \| "multi" (affects multiple consumers or prod data) |
| `canary_endpoint` | if remote service | URL or gRPC method for health check |
| `rollback_strategy` | yes | "image-tag revert" \| "traffic-split" \| "snapshot restore" \| "none" (rare — explicit opt-out) |

## Procedure

### Pre-deploy

1. **Verify blast_radius assessment.** `contained` + `none` rollback is only allowed for dev-environment resources. Prod resources must specify a real rollback_strategy.
2. **Snapshot current state.** Strategy per resource type:
   - Cloud Run → note current image tag: `gcloud run services describe <svc> --format='value(spec.template.spec.containers[0].image)'`
   - Cloud Functions → note deployed version id
   - Cloud SQL → take on-demand backup via `gcloud sql backups create`
   - Firestore → `gcloud firestore export gs://<bucket>/pre-<target>-<timestamp>`
   - Secrets → `gcloud secrets versions access latest --secret=<name>` (save to local file, never commit)
3. **Record snapshot location** in a deploy log entry at `00 Now/deploys/<YYYY-MM-DD-HHMM>-<target>.md`:
   ```yaml
   target: <target>
   change: <change_summary>
   blast_radius: <level>
   rollback: <strategy>
   pre_state: <snapshot_ref>
   ```
4. **Dual-tag** (for container builds): `:latest` + `:YYYY-MM-DD-<reason>`. Announce both tags in chat. Harness rule.
5. **Never `--set-secrets`.** If the deploy touches Cloud Run secrets, verify the command uses `--update-secrets`, not `--set-secrets`. Hard-block on `--set-secrets`. Log the block to Learnings.

### Deploy

6. **Execute.** Run the deploy command. Capture full stdout + stderr to the deploy log entry.
7. **Record post-deploy state.** New image tag / version id / backup id. Append to log.

### Post-deploy

8. **Canary verify.** Within 60s of deploy completion:
   - If `canary_endpoint` set → HTTP GET it. Expect 2xx. Measure latency vs pre-deploy baseline (if known). Fail if >3x slowdown.
   - If it's a batch function → invoke with known-good test payload. Expect known-good output.
   - If it's a data migration → verify row count delta matches expected.
9. **If verify passes:** mark deploy log `status: live`. Done.
10. **If verify fails:** execute rollback per `rollback_strategy`:
    - `image-tag revert` → `gcloud run services update-traffic <svc> --to-revisions=<prev>=100`
    - `traffic-split` → gradually shift traffic back
    - `snapshot restore` → restore from pre-deploy backup (only for data stores)
    - Log rollback outcome. Mark deploy log `status: rolled-back`.
11. **If rollback fails:** this is now an incident. Call [[09-postmortem]] immediately. The operator gets paged.

## Output

- Deploy log entry at `00 Now/deploys/<timestamp>-<target>.md` with full audit trail
- Either `status: live` (verify passed) or `status: rolled-back` (verify failed, rollback succeeded) or incident (rollback failed)

## Verification

- [ ] Pre-deploy snapshot captured before any mutation
- [ ] Deploy log entry written with pre_state + change + rollback
- [ ] Dual-tag present if container deploy
- [ ] `--update-secrets` used (not `--set-secrets`)
- [ ] Canary check ran within 60s of deploy completion
- [ ] Final status is one of: `live`, `rolled-back`, or `incident` (not left hanging)

## Failure modes

- **Snapshot command fails.** Do not proceed with deploy. Record why. The operator must authorize manual deploy without snapshot — never default to "skip snapshot."
- **Canary endpoint is wrong / unreachable.** Treat as deploy fail, rollback. Better to be over-cautious — the cost of one unnecessary rollback < the cost of one silent prod break.
- **Rollback command fails.** Incident. Don't retry automatically more than once. Call [[09-postmortem]], page the operator.
- **Deploy partially applied** (Cloud Run revision created but not serving traffic, etc.). Rollback to prior revision. Record the partial state for postmortem.
- **User wants to skip canary** ("just push it"). Require explicit `--yolo` flag or equivalent. Log the bypass prominently. Default is never skip.

## Anti-patterns (caught by this skill)

- `gcloud run deploy --set-secrets` (blocked)
- Deploy without snapshot
- Deploy without dual-tag
- Skip canary verify
- Silent retry on rollback

## Learnings Hook

On completion:

```yaml
skill: 07-deploy-check
target: <service>
blast_radius: <level>
duration_seconds_total: <pre+deploy+verify>
duration_seconds_deploy: <just the deploy command>
canary_latency_ms: <observed>
canary_baseline_ms: <prior run if known>
outcome: live | rolled-back | incident
rollback_reason: <if rolled back>
blocked_actions: <list — e.g. "caught --set-secrets", "missing snapshot">
notable: <new failure mode, slow step, unexpected latency>
```

`outcome: rolled-back` rate over time is the headline metric. Trending up = something upstream degraded (bad tests, bad refactor patterns, inadequate pre-deploy checks).

## See also

- [[09-postmortem]] — fires on rollback failure
- [[../CLAUDE|Harness]] §Core rules §1–3 — snapshot, update-secrets, dual-tag
- [[../../03 Operations/Patterns/Cloud Run]]
- [[../../30 Ops/Playbooks/Deploy]] — the human-operable counterpart
