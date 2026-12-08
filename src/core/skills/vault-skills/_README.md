---
type: skill-spec
status: live
updated: 2026-04-22
tags: [nxflo, skills, format-spec]
---

# Skill Format Spec

Every skill in this folder follows the same 7-section structure. Consistency is load-bearing — the nxflo daemon's skill loader parses these sections, and the self-review loop looks for the Learnings Hook at the bottom of each.

## Mandatory sections

```markdown
---
type: skill
status: live
updated: YYYY-MM-DD
tags: [nxflo, skill, <skill-name>]
skill_id: NN-skill-name
---

# NN. Skill Name

One-sentence description of what this skill does.

## Trigger
When this skill fires. Specific signals, event types, or user requests.

## Inputs
What the skill needs to run. Required vs optional. Where each input comes from.

## Procedure
Step-by-step. Numbered. Each step is one action.

## Output
What the skill produces. Where it writes. What format.

## Verification
How to know it worked. A specific check, not "looks good."

## Failure modes
Common failures + recovery. "If X happens, do Y."

## Learnings Hook
What gets written to [[Learnings]] on completion — success path and failure path.
Specific. Not "reflect on session." Name the metrics / checks / observations.
```

## Why each section exists

- **Trigger** — the orchestrator's dispatch key. If trigger is vague, routing gets ambiguous.
- **Inputs** — forces the skill author to think about prerequisites. Missing input = early failure, better than mid-skill failure.
- **Procedure** — the actual work. Numbered so [[10-self-review]] can identify which step was slow.
- **Output** — defines "done." Without this, the skill sprawls.
- **Verification** — the gate. No skill completes without its verification passing.
- **Failure modes** — named failures recover cleanly. Unnamed failures call [[09-postmortem]].
- **Learnings Hook** — closes the loop. Every skill contributes to episodic memory.

## What a skill is NOT

- Not a runbook. Runbooks live in `30 Ops/Runbooks/`. A skill is agent-operable; a runbook is human-operable.
- Not a template. Templates live in `90 Meta/Templates/`. A skill does work; a template is a starting shape.
- Not a brief. Briefs are time-bound inputs TO skills, not the skill itself.
- Not a policy doc. Policy goes in [[CLAUDE]]. Skills implement policy.

## Naming

`NN-skill-name.md` where NN is 01–10. The number is stable — don't renumber. If a skill is deprecated, mark `status: archived` and leave the number.

Current numbering:
- 01 research
- 02 campaign-produce
- 03 review
- 04 capture
- 05 canon-sync
- 06 client-onboard
- 07 deploy-check
- 08 memory-consolidate
- 09 postmortem
- 10 self-review (always last — the loop)

## Adding an 11th skill

Three conditions must hold:
1. Learnings.md shows ≥3 session entries naming the same skill gap.
2. The gap doesn't fit as a Procedure step inside an existing skill.
3. The new skill has a clear Trigger distinct from the existing 10.

Don't add a skill because a single session needed it. Skills are expensive — every skill is another thing to maintain, version, and self-review against.

## Integration with nxflo daemon

The daemon loads skills from the repository's `src/core/skills/vault-skills/` (symlink to this directory). At daemon startup:

```
1. Scan vault-skills/*.md
2. Parse frontmatter: skill_id, status
3. Skip any with status != "live"
4. Index by skill_id into the skill registry
5. At orchestrator dispatch time, match signal against Routing.md, look up skill_id, execute
```

Markdown is the source of truth. TypeScript adapters in `src/core/skills/` are thin — they read the markdown, they don't re-implement the procedure.

## See also

- [[../CLAUDE|Harness]] — session boot sequence
- [[../Routing]] — which skill fires on what signal
- [[../Learnings]] — where skill outcomes get logged
