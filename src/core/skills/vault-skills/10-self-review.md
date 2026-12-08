---
type: skill
skill_id: 10-self-review
description: Session-end loop closer. Reflects across prior commitments + skill outcomes and appends a Learnings.md entry.
whenToUse: Use at every Claude session end (Stop hook), daemon session close, or manually as 'wrap up'.
context: inline
status: live
updated: 2026-04-22
tags:
  - nxflo
  - skill
  - self-review
  - learning-loop
  - meta
verification:
  - type: file_exists
    path: "{{inputs.learnings_path}}"
  - type: budget_under
    usd_per_invocation: 0.1
---

# 10. Self Review

The loop closer. Runs at session end. Appends a dated block to [[Learnings]] so session N+1 is better than session N. If this skill doesn't run, the agent doesn't learn.

## Trigger

- **Claude Stop hook** — a Stop hook in the Claude Code settings that runs this skill with the session id at every session end
- **nxflo daemon lifecycle** — daemon fires this at orchestrator session close
- **Manual invocation** — user types "self review" / "wrap up"
- **Never scheduled** — this skill is lifecycle-tied, not cron-tied

## Inputs

| Input | Required | Source |
|---|---|---|
| `session_id` | yes | Claude session UUID or daemon session id |
| `session_log_path` | yes | path to conversation transcript or daemon session artifact |
| `skills_invoked` | yes | list of skill invocations with their Learnings Hook outputs |
| `failure_events` | no | any skill that reported `failure: <text>` |
| `mode` | no | "auto" (extract from log) \| "interactive" (ask the operator the 5 questions); default: auto unless failure_events non-empty |
| `learnings_path` | yes | path to the vault's Learnings note (`90 Meta/Learnings.md` under the vault root) |

## Procedure

1. **Load prior Learnings.** Read [[Learnings]]. Note the most recent entry's date + behavior-change commitments.
2. **Score prior commitments.** For each behavior-change commitment from the last entry, did this session exhibit the new behavior? Score: yes / partial / no / not-applicable.
3. **Aggregate skill hooks.** Collect every skill's Learnings Hook output from `skills_invoked`. Group by skill. Flag any `notable` fields — these are the surprises that drive evolution.
4. **Detect recurrence.** For any `failure_events` that match prior postmortem root causes, mark as recurrence. If ≥3 occurrences across sessions, escalate — auto-invoke [[09-postmortem]] with recurrence flag.
5. **Answer the 5 questions.** These are the core:
   - **What did I do?** One sentence per major task. Include tools used, files touched.
   - **What worked?** Specific enough that future-me can reproduce. Include one technique that generalized.
   - **What was slow or required retries?** Specific friction. Error messages. Retry counts. Include one step that should become a rule.
   - **What skill was missing?** A capability this session needed but didn't have. Feeds skill-roster evolution.
   - **What would I try differently?** Concrete behavior changes, named. Not "be more careful" — "run `obsidian tags counts` before AND after bulk imports."
6. **Rule-promotion check.** For each behavior-change commitment in [[Learnings]], count occurrences across recent entries. If the same rule appears in ≥3 entries:
   - Propose promotion to [[CLAUDE]] §Core rules
   - Write a proposal block in [[Learnings]]: `PROMOTE: "<rule>" — observed in <dates>`
   - Don't auto-edit CLAUDE.md. Human approves the promotion.
7. **Compose entry.** Prepend to [[Learnings]] (newest at top):
   ```markdown
   ## YYYY-MM-DD — <one-line session summary>

   **Session context:** <what I was asked + what model + what tools>

   **What worked:**
   - <specific, reproducible>

   **What was slow or required retries:**
   - <specific friction>

   **Skill gaps (what was missing):**
   - <capability gap>

   **Behavior changes for next session:**
   1. <concrete action>
   2. ...

   **Prior commitments score:** <yes: n, partial: n, no: n>
   **Postmortems:** <links if any>
   **Promoted rules:** <"rule text" → CLAUDE, if any graduated>
   ```
8. **Write.** Prepend to `90 Meta/Learnings.md` after the header but before the existing entries.
9. **Emit summary.** Return one-line summary to the caller / Stop hook: "self-review written, N insights, M promotions queued."

## Output

- New entry at top of [[Learnings]]
- Optional proposal blocks for rule promotion
- Optional auto-invoked postmortems for recurrence
- One-line summary emitted to the caller

## Verification

- [ ] New entry exists at top of Learnings.md
- [ ] All 5 question sections populated (no blanks, no "N/A")
- [ ] Prior commitments were scored (yes/partial/no for each)
- [ ] Behavior changes are concrete (pattern: "<verb> <specific thing>")
- [ ] If failure_events ≥3-recurrence, postmortem was invoked
- [ ] If a rule appeared in ≥3 recent entries, a PROMOTE line was added
- [ ] Entry is ≤15 lines per Learnings.md rule (self-discipline)

## Failure modes

- **Session log is empty or unparseable** (edge case: pre-emptive Stop hook fires on an empty session). Write a minimal entry noting "no session activity — Stop hook fired on empty session," skip the 5 questions. These entries are fine; silence is data too.
- **No skills were invoked** (the operator did the work manually, not through a routed skill). Parse the session log as best you can. Questions 1 + 2 + 3 still apply. Questions 4 + 5 may note "no skill existed to route this — candidate for skill 11?"
- **Behavior-change commitments from prior entry are un-testable** ("think more carefully"). Mark them "not-applicable" with a note: "prior commitment was too vague to score — the skill that wrote it needs better commitment format."
- **Self-review recursion** (this skill wondering about itself). Normal. The answer to "what worked" sometimes is "self-review caught X." Self-referential is fine as long as entries remain useful.
- **Rule promotion candidate conflicts with existing CLAUDE rule.** Flag to the operator, don't auto-promote. Two rules saying near-same thing usually means one needs rewording, not duplication.

## Anti-patterns

- Empty `Behavior changes` — means the session produced no learning. Force at least one, even if it's "nothing to change; this session went smoothly" (rare but valid).
- Vague behavior changes — re-write to pass the pattern "<verb> <specific thing> <when>."
- Listing everything that happened — this is not a diary. Keep to the significant moments.
- Editing past entries — never. They're history. If they were wrong, the next entry can say so.

## Learnings Hook

Meta — this skill's own hook is recursive. It writes to its own target. But for consistency:

```yaml
skill: 10-self-review
session_id: <uuid>
entry_size_lines: <n>
prior_commitments_scored: <n>
commitments_kept: <n>
commitments_partial: <n>
commitments_missed: <n>
skill_gaps_noted: <n>
postmortems_triggered: <n>
promotions_queued: <n>
notable: <meta-surprise — e.g. "same learning appeared 5 times — promote now">
```

The meta-metric to watch: `commitments_missed` trending up means prior learnings aren't being read / aren't actionable. Either the commitment format needs fixing, or the session bootstrap isn't reading Learnings.md.

## Interaction with [[CLAUDE]]

This skill is the only skill that can propose edits to the Harness (CLAUDE.md). It does so by writing PROMOTE lines in Learnings.md. The operator actions them manually — the loop is human-in-loop for rule promotion because rules are load-bearing.

## See also

- [[Learnings]] — the file this skill writes
- [[../CLAUDE|Harness]] — the file this skill proposes rule-promotions into
- [[09-postmortem]] — auto-invoked on recurrence
- [[_README]] — skill format spec that this skill itself obeys
