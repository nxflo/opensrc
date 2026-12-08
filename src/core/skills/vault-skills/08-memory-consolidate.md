---
type: skill
skill_id: 08-memory-consolidate
description: Merge session findings into persistent memory. Dedupe. Archive stale.
whenToUse: Use at session end, weekly, after postmortem, or after client-onboard.
context: inline
status: live
updated: 2026-04-22
tags:
  - nxflo
  - skill
  - memory
  - consolidation
  - persistence
verification:
  - type: file_exists
    path: "{{inputs.log_path}}"
  - type: budget_under
    usd_per_invocation: 0.3
---

# 08. Memory Consolidate

Merge session findings into persistent memory. Dedupe. Archive stale. The memory-compounds-over-time property of the runtime only holds if this skill runs faithfully.

## Trigger

- Client session ends (user signals "done with client X" or session closes)
- Weekly scheduled run (every Sunday 02:00) — scoped to all active clients
- [[09-postmortem]] completes (postmortem findings always get consolidated)
- [[06-client-onboard]] calls this at the end of onboarding

## Inputs

| Input | Required | Source |
|---|---|---|
| `scope` | no | "session" (recent transcript only) \| "client:<name>" \| "global" (all memory); default: session |
| `client` | if `scope` is client-specific | name |
| `session_log_path` | if `scope: session` | path to conversation log / session artifact |
| `dry_run` | no | default: false |

## Procedure

1. **Load target memory.** Read all files in:
   - `scope: session` → client's `Memory/` (resolved via session's `client` metadata)
   - `scope: client:X` → `10 Clients/X/Memory/`
   - `scope: global` → loop across all client Memory folders + `40 Reference/Memory-Global/`
2. **Load source signal.**
   - `scope: session` → parse session log for: new facts stated, decisions made, preferences expressed, mistakes corrected
   - `scope: client:X` → scan all files in the client folder created/modified since last consolidation
   - `scope: global` → same as above, across all clients
3. **Extract candidate updates.** For each signal:
   - **Insert** — new fact, not in memory yet
   - **Update** — refines an existing memory entry
   - **Contradict** — conflicts with existing entry
   - **Reinforce** — confirms an entry (update `confidence` or `last_seen`)
   - **Stale** — memory claims something the session shows is no longer true
4. **Dedupe.** If two entries would cover the same fact, keep the more specific + newer one.
5. **Resolve contradictions.** Never silently overwrite. For `contradict`:
   - If session was explicit correction by user → update, annotate with `corrected_on: YYYY-MM-DD`
   - Otherwise → keep both, flag `pending_resolution: true`, queue for human
6. **Write updates.** Per memory file:
   - Frontmatter: bump `updated` date, `confidence` if tracked
   - Body: structured (not free-prose) if the memory type has a schema
   - Preserve prior content as history (`## Previous` section) when a fact was contradicted
7. **Archive stale.** Memories not reinforced in 180 days + not load-bearing → move to `<client>/Memory/_archive/`. Don't delete.
8. **Cross-link new concepts.** If the session introduced a concept that should wikilink to canon, add the link in the memory entry.
9. **Write consolidation log** to `00 Now/memory-consolidate-<scope>-<YYYY-MM-DD>.md`:
   ```
   ## Inserted: N
   ## Updated: N
   ## Contradictions: N (M resolved, K pending)
   ## Reinforced: N
   ## Archived: N
   ## Cross-links added: N
   ```

## Output

- Updated memory files (unless dry_run)
- Consolidation log in `00 Now/`
- Archive folder with stale entries (preserved, not deleted)

## Verification

- [ ] Every candidate update was classified (insert/update/contradict/reinforce/stale)
- [ ] No silent overwrites — every contradict is either resolved-with-annotation or flagged pending
- [ ] Archive folder contains any newly archived entries; they're not deleted
- [ ] Every memory file's `updated` frontmatter reflects the consolidation date
- [ ] Cross-links created are resolvable (run `obsidian unresolved` after)
- [ ] Consolidation log written with all 6 counters populated (zeros are fine; blanks are not)

## Failure modes

- **Session log parsing fails.** Don't consolidate. Write a log entry stating "session log unparseable" and skip. Better to skip a consolidation than merge garbage.
- **Memory file is locked / read-only.** Symlink target (~/.nxflo/clients/<c>/memory/) may have permission issue. Log + skip. Don't write to the vault-side symlink thinking it'll sync — symlinks read/write straight through.
- **Contradiction cluster** (>5 contradicts in one run). Something systemic is wrong — the session was probably in conflict with months of memory. Stop, flag to the operator, don't auto-resolve.
- **No signal detected** (nothing changed). Write a log entry with all zeros. This is fine — quiet sessions are normal.
- **Would archive a load-bearing entry** (one that many other notes wikilink to). Don't archive. Demote to `status: dormant` instead. Archive only entries with zero backlinks.

## Memory type notes

Five memory domains per client (from the intake schema in [[06-client-onboard]]):
- **Brand** — identity, voice, visual tokens. Slow-moving.
- **Personas** — audience segments, with performance history. Medium-moving.
- **Competitive** — named competitors + their moves. Fast-moving (competitor launches, pricing changes).
- **Operational** — how the client operates, constraints, decision-makers. Slow.
- **Offers** — what they sell, prices, seasonality. Medium.

Consolidation handles each differently — Competitive memory expires faster, Brand memory almost never stales without explicit correction.

## Learnings Hook

On completion:

```yaml
skill: 08-memory-consolidate
scope: <session|client:X|global>
duration_seconds: <n>
inserted: <n>
updated: <n>
contradicted: <n>
contradictions_pending: <n>
reinforced: <n>
archived: <n>
cross_links_added: <n>
failure: <text if any>
notable: <surprise — contradiction that revealed stale memory, new fact category needing a new memory file shape>
```

Growing `contradictions_pending` = human isn't resolving contradictions, memory is rotting. Escalation trigger.

## See also

- [[06-client-onboard]] — initial memory seeding
- [[09-postmortem]] — postmortem findings feed consolidation
- [[05-canon-sync]] — canon uses this same philosophy at product level
- [[../../20 Product/Canon/How It Works]] §Persistent memory — the architecture this skill implements
