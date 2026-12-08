---
type: skill
skill_id: 01-research
description: Pull context from memory + Firecrawl + competitive scan into a structured dossier.
whenToUse: Use when another skill or task needs context before producing content; replaces ad-hoc memory scanning.
context: inline
status: live
updated: 2026-04-22
tags:
  - nxflo
  - skill
  - research
  - dossier
verification:
  - type: file_exists
    path: "{{inputs.dossier_path}}"
  - type: frontmatter_has
    path: "{{inputs.dossier_path}}"
    keys:
      - type
      - status
      - client
      - subject
  - type: obsidian_unresolved_count
    path: "{{inputs.dossier_path}}"
    max: 0
  - type: budget_under
    usd_per_invocation: 0.1
---

# 01. Research

Pull context from memory + Firecrawl + competitive scan, return a structured dossier. The foundation skill — most other skills call this one first.

## Trigger

- Another skill declares `needs: context` in its inputs
- User asks "what do we know about X" / "pull together everything on Y"
- Campaign brief lacks the persona / competitive / offer data the producer needs
- Weekly scheduled competitive refresh for each active client

## Inputs

| Input | Required | Source |
|---|---|---|
| `subject` | yes | caller (e.g., "new service offer for Acme Plumbing", "competitive scan on Example Co") |
| `client` | if scoped | looks up memory at `10 Clients/<client>/Memory/` |
| `depth` | no | "quick" (memory only) \| "standard" (memory + Firecrawl 1 round) \| "deep" (memory + Firecrawl + competitor teardown); default: standard |
| `dossier_path` | no | where to write; default: `00 Now/Inbox/research-<subject-slug>-YYYY-MM-DD.md` |

## Procedure

1. **Scope check.** If `client` set, verify `10 Clients/<client>/Memory/` exists. If missing, stop and call [[06-client-onboard]] instead.
2. **Memory pull.** Read all files under `10 Clients/<client>/Memory/` (symlinked to `~/.nxflo/clients/<c>/memory/`). Read `20 Product/Canon/_Index` for product context. Note anything already known about `subject`.
3. **Gap identification.** List what's unknown. Be specific — "no data on Example Co pricing," not "need more competitive info."
4. **Firecrawl** (unless `depth: quick`). For each gap, construct a Firecrawl query. Prefer `firecrawl scrape <url>` when the URL is known, `firecrawl search "<query>"` when it isn't.
   - Per-gap: max 3 scrapes. Stop if page count exceeds 10.
   - Save raw output to `00 Now/Inbox/raw/` with source URL in frontmatter.
5. **Competitive teardown** (only if `depth: deep`). For each named competitor, extract: positioning, offers/pricing, recent content, any public customer references.
6. **Synthesis.** Compose the dossier note:
   ```
   ## Known (from memory)
   ## Unknown / gaps
   ## Competitive landscape
   ## Recent signal (Firecrawl-sourced, dated)
   ## Recommended next action
   ```
7. **Cross-link.** Wikilink every mention of an existing note. Every canon reference uses `[[Canon Note]]`. Every client reference uses `[[10 Clients/<name>/...]]`.
8. **Write dossier** to `dossier_path` with frontmatter `{ type: research, status: live, client: <c>, subject: <subject>, updated: YYYY-MM-DD }`.

## Output

A single research dossier markdown file. Structured. Cross-linked. Attributed. Between 300 and 1500 words depending on `depth`.

## Verification

- [ ] Dossier file exists at `dossier_path`
- [ ] Frontmatter complete (type, status, client, subject, updated)
- [ ] Every external claim has a source URL or memory-file citation
- [ ] No unresolved wikilinks (`obsidian unresolved counts path="00 Now/Inbox"`)
- [ ] At least one `## Known` AND one `## Unknown / gaps` section populated
- [ ] If `depth: deep`, ≥2 competitors covered

If any check fails, skill is not complete. Re-run the relevant procedure step.

## Failure modes

- **Firecrawl rate limit or 429.** Back off 60s, halve concurrent scrape count, retry once. If fails again, downgrade `depth` to `quick`, write dossier with known + gaps only, and log the rate limit to Learnings.
- **Client memory folder missing.** Don't fabricate. Stop and call [[06-client-onboard]] for that client first.
- **Subject too vague** (e.g., "look into marketing"). Refuse and return a clarifying question to the caller. Vague input produces unfalsifiable dossiers.
- **No signal found** (Firecrawl returns empty, memory has nothing). Write a dossier with `## Known: nothing yet` — this is valuable output, not a failure. Flag the gap clearly so a human can fill it.

## Learnings Hook

On completion, pass to [[10-self-review]]:

```yaml
skill: 01-research
duration_seconds: <how long>
subject: <what was researched>
depth: <quick|standard|deep>
scrape_count: <how many Firecrawl calls>
memory_hits: <how many memory files contained subject matches>
gap_count: <how many unknowns identified>
failure: <empty if success; otherwise failure reason>
surprises: <anything unexpected — new competitor, contradicted claim, stale memory>
```

`surprises` is the most important field — that's where next-session behavior changes originate.

## See also

- [[02-campaign-produce]] — primary caller
- [[06-client-onboard]] — prerequisite when client memory is missing
- [[../../40 Reference/External/Firecrawl Reference|Firecrawl Reference]]
- [[../../20 Product/Canon/_Index|Canon Index]]
