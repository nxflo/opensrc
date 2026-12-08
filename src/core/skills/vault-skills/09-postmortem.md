---
type: skill
skill_id: 09-postmortem
description: Blameless structured review of incidents, failed tasks, or surprising outcomes.
whenToUse: Use when a deploy fails, campaign review fails 2x, skill reports failure, or recurrence is detected.
context: inline
status: live
updated: 2026-04-22
tags:
  - nxflo
  - skill
  - postmortem
  - incident
  - learning
verification:
  - type: file_exists
    path: "{{inputs.postmortem_path}}"
  - type: frontmatter_has
    path: "{{inputs.postmortem_path}}"
    keys:
      - type
      - status
      - severity
      - incident
      - detected_at
  - type: budget_under
    usd_per_invocation: 0.2
---

# 09. Postmortem

Structured review of an incident, failed task, or surprising outcome. Write-once, blameless. Every postmortem produces at least one concrete action item — otherwise the skill didn't run.

## Trigger

- [[07-deploy-check]] rollback fails
- [[02-campaign-produce]] fails review 2x
- Any skill hits `failure` in its Learnings Hook
- Platform incident (Meta disables an account, GA4 stops receiving events, Cloud Run 5xx spike)
- User says "what went wrong" / "postmortem on X"
- Recurrence check: [[10-self-review]] detects the same failure 3+ times → auto-invoke

## Inputs

| Input | Required | Source |
|---|---|---|
| `incident` | yes | one-line description |
| `client` | if client-scoped | client name |
| `detected_at` | yes | when the incident started being visible |
| `resolved_at` | if resolved | when service restored |
| `evidence_paths` | yes | logs, deploy records, screenshots, session transcripts |
| `severity` | yes | p0 (data loss / prod down) \| p1 (degraded) \| p2 (cosmetic / recoverable) \| p3 (near-miss) |

## Procedure

1. **Open file.** `10 Clients/<client>/Postmortems/<YYYY-MM-DD>-<slug>.md` if client-scoped, else `30 Ops/Postmortems/<YYYY-MM-DD>-<slug>.md`.
2. **Populate frontmatter:**
   ```yaml
   type: postmortem
   status: open
   severity: <p0|p1|p2|p3>
   incident: <one-line>
   client: <if applicable>
   detected_at: YYYY-MM-DD HH:MM
   resolved_at: YYYY-MM-DD HH:MM (or "ongoing")
   ```
3. **Write timeline.** Chronological. Each entry: `HH:MM — <observable event>`. Facts only, no interpretation. Use the `evidence_paths` inputs.
4. **Write impact.** What broke, who saw it, for how long. Include: affected systems, affected customers, data integrity status (intact / degraded / lost), financial estimate if known.
5. **Write diagnosis.** Why it happened. Root cause, not proximate cause. Use "five whys" if the cause isn't obvious after one iteration.
   - Proximate: "OAuth token expired."
   - Root: "No proactive refresh at 75% lifetime despite [[OAuth at Scale]] specifying it."
6. **Blameless framing.** Never "X made a mistake." Always "the system permitted X to happen." If a policy would have prevented it, write: "policy gap: [[CLAUDE]] should have rule 'Y.'"
7. **Write action items.** Each item has:
   - Owner (the operator, or a skill's author)
   - Due date (realistic)
   - Preventive vs detective vs responsive
   - Tracking (linked back to this postmortem)
8. **Update [[Learnings]].** Append a pointer under this session's entry: `postmortem: [[<path>]]`.
9. **Cross-link.** To every skill that touched the incident, every canon note whose claim was relevant, every prior postmortem on similar failure.
10. **Recurrence check.** Search for prior postmortems with same root cause. If found:
    - Update this postmortem's frontmatter `recurrence: <n>`
    - Flag prior action items that didn't prevent recurrence
    - Raise severity one level automatically (p2 → p1 on second occurrence)

## Output

A single postmortem markdown file. Fully structured. Cross-linked. At least one action item.

## Verification

- [ ] File exists at correct path (client-scoped vs ops-scoped)
- [ ] Frontmatter has severity, detected_at, incident
- [ ] Timeline is chronological + fact-only
- [ ] Impact section names at least one: affected system, customer, duration
- [ ] Diagnosis names a root cause, not just a proximate cause
- [ ] ≥1 action item with owner + due date
- [ ] Every action item's owner is a real person or a real skill (not "TBD")
- [ ] Blameless — no sentence of the form "X person/agent was wrong"
- [ ] Recurrence check ran — `recurrence` field populated (0 or n)

## Failure modes

- **Evidence is insufficient** (logs rotated, screenshots lost). Write the postmortem anyway, with `## Unknowns` section naming what couldn't be determined. Action item: "improve logging for <system>" becomes the lesson.
- **Root cause not findable in one pass.** Mark `status: investigating`, schedule a follow-up. Don't ship a postmortem with `diagnosis: unclear` and close it.
- **Blame sneaks in.** Re-read each sentence. Pattern "X did Y" → rewrite as "Y happened because the system permitted it." If you can't depersonalize it, talk to the operator — sometimes a person did make a choice outside the system's fault, and that should go in a separate 1:1 conversation, not the postmortem.
- **Action items that won't prevent recurrence.** Common failure: "be more careful." Reject. Action items must be: new tests, new guardrails, new skill steps, new policy in [[CLAUDE]], or a rule promotion in [[Learnings]]. Not vibes.

## Severity guidance

- **p0** — Production down, data loss, prod-visible security breach, client sees errors they did not before
- **p1** — Degraded but functional, deploy rolled back, a skill failed unrecoverably, canary detected regression
- **p2** — Recoverable by retry, a bug was fixed before it shipped, a review caught a bad output
- **p3** — Near-miss, a guardrail activated and prevented damage (these ARE worth postmortems — they validate the guardrail)

## Learnings Hook

On completion:

```yaml
skill: 09-postmortem
severity: <p0|p1|p2|p3>
recurrence: <0 if first, otherwise count>
duration_to_diagnose_minutes: <wall-clock from detected to diagnosis written>
action_item_count: <n>
policy_gap_identified: <true|false>
canon_gap_identified: <true|false>
skill_gap_identified: <true|false>
blameless_check_passed: <true|false>
evidence_completeness: <complete|partial|insufficient>
notable: <anything systemic that this one postmortem revealed>
```

Multiple postmortems tagging `policy_gap_identified: true` on adjacent skills = [[CLAUDE]] has a missing rule. That's the signal for rule-promotion from [[Learnings]].

## See also

- [[07-deploy-check]] — primary caller on rollback failure
- [[02-campaign-produce]] — primary caller on repeated review failure
- [[08-memory-consolidate]] — always called after postmortem completes
- [[10-self-review]] — reads postmortem counts for recurrence signals
- [[../CLAUDE|Harness]] — where systemic rules land after postmortems identify gaps
