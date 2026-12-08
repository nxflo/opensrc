---
type: skill
skill_id: 05-canon-sync
description: Reconcile canon notes against source code + captures. Flag stale claims.
whenToUse: Use daily (scheduled) or when significant src/ changes land or a capture flags canon_conflict.
context: inline
status: live
updated: 2026-04-22
tags:
  - nxflo
  - skill
  - canon
  - sync
  - drift-detection
verification:
  - type: file_exists
    path: "{{inputs.report_path}}"
  - type: budget_under
    usd_per_invocation: 0.15
---

# 05. Canon Sync

Reconcile canon notes against source code + new captures. Flag stale claims. Canon drift is the highest-severity documentation bug — this skill prevents it.

## Trigger

- Scheduled: daily at low-traffic hour (default 04:00)
- Manual: after a significant `src/` change (new subsystem, removed module, integration added/removed)
- Reactive: [[04-capture]] flags `canon_conflict`
- User says "check if canon is still accurate"

## Inputs

| Input | Required | Source |
|---|---|---|
| `scope` | no | "all" \| canon note name \| source subsystem; default: drift-only |
| `since` | no | timestamp; only check changes since then; default: last run |
| `dry_run` | no | if true, produce report but don't edit; default: false |

## Procedure

1. **Load canon manifest.** Enumerate every note under `20 Product/Canon/`. Read each note's frontmatter for `updated` field.
2. **Load source manifest.** `git log --since=<since> --name-only --diff-filter=AMD -- src/` from the root of the nxflo checkout — get changed files.
3. **Cross-reference via [[Source Map]].** For each canon note, identify claimed source dirs. For each changed source file, identify affected canon notes.
4. **Staleness check.** A canon note is stale if:
   - `updated` > 90 days old AND source subsystem it covers has changed, OR
   - Source has added/removed a public export/module the note claims doesn't/does exist, OR
   - A [[04-capture]] flagged conflict is unresolved
5. **Drift classification.** Per canon note:
   - `current` — code and canon agree
   - `drift-minor` — cosmetic (version number, date) — auto-fix
   - `drift-major` — claim contradicts code behavior — needs human decision
   - `orphan` — canon note references source dir that no longer exists
   - `missing-canon` — code has a new subsystem with no canon coverage
6. **For each `drift-minor`:** if `dry_run: false`, update the canon note. Increment `updated` date. Commit nothing (vault isn't git-tracked; edits are authoritative).
7. **For each `drift-major` / `orphan` / `missing-canon`:** write a report entry, do NOT auto-fix. Human decides canon-wins vs code-wins.
8. **Write report** to `00 Now/canon-drift-<YYYY-MM-DD>.md`:
   ```
   ## Current (N notes)
   ## Minor drift auto-fixed (N)
   ## Major drift — needs decision (N)
   ## Orphaned canon (N)
   ## Missing canon — new code without coverage (N)
   ```
9. **If any major drift:** notify the operator. Don't wait. Canon drift compounds.

## Output

- Canon drift report in `00 Now/`
- Minor drift auto-patched in canon notes (if not dry_run)
- Major drift queued for human decision

## Verification

- [ ] Every canon note was checked (count matches `ls 20 Product/Canon/*.md` minus `_Index.md` and `Source Map.md`)
- [ ] Every changed `src/` file since `since` was cross-referenced
- [ ] No canon note was auto-patched without `drift: minor` classification
- [ ] Report file written with all 5 classification sections (even if some are empty)

## Failure modes

- **Git log fails** (not a repo, history pruned). Run in "full scan" mode — check all canon against all source. Slower but correct.
- **Source Map itself is stale** (canon note claims dir that doesn't exist). Treat as `orphan`. Flag [[Source Map]] as needing update too.
- **Automatic fix risks.** Never auto-fix anything in `How It Works`, `Deployments`, or `Pricing` — those are load-bearing positioning docs. Always flag for human review even if drift is minor-by-heuristic.
- **New source subsystem with no Source Map entry.** Can't know if it's canon-worthy. Flag to human: "new dir `src/core/X/` — does this warrant a canon note?"

## Edge case: canon conflicts between notes

If Canon A and Canon B make contradictory claims (e.g., agent cast is "4 roles" in How It Works but "3 roles" in Services), this is also drift. Report under `## Canon-internal conflicts`.

## Learnings Hook

On completion:

```yaml
skill: 05-canon-sync
canon_notes_scanned: <n>
source_files_changed_since_last: <n>
current: <n>
drift_minor: <n>
drift_major: <n>
orphan: <n>
missing_canon: <n>
canon_internal_conflicts: <n>
duration_seconds: <n>
unresolved_from_last_run: <how many major drifts from last run are still not resolved>
notable: <surprises — claim that was wrong for longer than realized>
```

`unresolved_from_last_run` growing over time = human isn't resolving drift, canon is accumulating debt. Escalation trigger.

## See also

- [[../../20 Product/Canon/Source Map|Source Map]] — the canon ↔ code mapping this skill depends on
- [[../../20 Product/Canon/_Index|Canon Index]] — the canon inventory
- [[04-capture]] — can flag conflicts that this skill resolves
- [[09-postmortem]] — when a major drift caused a real incident
