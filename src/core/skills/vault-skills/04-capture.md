---
type: skill
skill_id: 04-capture
description: Normalize raw inputs (URL, PDF, text, Firecrawl output) into vault notes with frontmatter.
whenToUse: Use when new content enters the system and needs to be categorized and placed in the vault.
context: inline
status: live
updated: 2026-04-22
tags:
  - nxflo
  - skill
  - capture
  - inbox
  - intake
verification:
  - type: file_exists
    path: "{{inputs.output_path}}"
  - type: frontmatter_has
    path: "{{inputs.output_path}}"
    keys:
      - type
      - status
      - captured_at
  - type: budget_under
    usd_per_invocation: 0.05
---

# 04. Capture

Normalize raw input into a vault note with frontmatter and route it to the right folder. Always first when new content enters the system.

## Trigger

- URL pasted by user
- Firecrawl output arrives
- PDF / screenshot dropped into watched folder
- Webhook delivers content (form submission, lead intake, Slack forward)
- User types "capture this" / "save this" / "add to vault"

## Inputs

| Input | Required | Source |
|---|---|---|
| `source` | yes | URL, file path, or raw text blob |
| `source_type` | auto-detected | url \| pdf \| image \| text \| firecrawl-output |
| `hint_client` | no | if user said "this is for Acme Plumbing" etc |
| `hint_category` | no | product / ops / client / reference — used to bias routing |
| `route_mode` | no | "auto" (route to best folder) \| "inbox" (always Inbox); default auto |

## Procedure

1. **Detect `source_type`.** Rules:
   - Starts with `http://` / `https://` → `url`
   - Ends in `.pdf` → `pdf`
   - Ends in `.png`/`.jpg`/`.jpeg` → `image`
   - Looks like Firecrawl markdown output (has `## Source URL:` or frontmatter) → `firecrawl-output`
   - Else → `text`
2. **Fetch / extract content.**
   - `url` → `firecrawl scrape <url>` to `00 Now/Inbox/raw/<slug>.md`
   - `pdf` → use PDF reader to extract text
   - `image` → OCR + note image path; image file stays where it is, only text extracted into note
   - `firecrawl-output` → use as-is
   - `text` → use as-is
3. **Generate slug + filename.** Slug from title (for url/firecrawl) or first meaningful line (for text). Filename: `YYYY-MM-DD-<slug>.md`.
4. **Compose frontmatter:**
   ```yaml
   type: captured
   status: inbox
   captured_at: YYYY-MM-DD HH:MM
   source_url: <if url>
   source_path: <if file>
   client: <hint_client if provided>
   category: <classified below>
   tags: [captured, ...]
   ```
5. **Classify.** Determine category from content:
   - Product/positioning → `category: product`, route `20 Product/...` (draft folder, not canon)
   - Ops/infra/integration → `category: ops`
   - Client-specific (named brand, proposal, contract) → `category: client`, `client: <name>`
   - Reference/external (blog, doc, tutorial) → `category: reference`
   - Unclear → `category: uncategorized`, keep in Inbox
6. **Route.** If `route_mode: inbox` OR `category: uncategorized`, write to `00 Now/Inbox/`. Otherwise write to the classified folder and log the route decision to the note's frontmatter.
7. **Cross-link.** If the content references a known canon concept, wikilink it. If it mentions a known client, wikilink their folder. If it introduces a new concept worth elevating, tag it and flag to [[05-canon-sync]].
8. **Announce.** Return path written + one-sentence classification rationale.

## Output

A single markdown note in the vault. Frontmatter complete. Cross-linked. Routed to the right folder (or Inbox if unclear).

## Verification

- [ ] Note file exists at announced path
- [ ] Frontmatter has type, status, captured_at, at minimum
- [ ] If source is a URL, source_url is in frontmatter
- [ ] Classification is one of the 5 known categories (not blank, not "other")
- [ ] No unresolved wikilinks created (re-check with `obsidian unresolved`)
- [ ] If `category: uncategorized`, note lives in `00 Now/Inbox/`, not elsewhere

## Failure modes

- **Firecrawl scrape fails.** Don't fake content. Write a stub note with source_url + failure reason in frontmatter. Category: `capture-failed`. The operator can retry later.
- **PDF unreadable / scan-only.** Create note with PDF path in frontmatter + "text extraction failed — image-only PDF" marker. Don't try to hallucinate content.
- **Content triggers a canon conflict** (claims something canon contradicts). Capture anyway, flag with `canon_conflict: <concept>` in frontmatter, queue for [[05-canon-sync]].
- **Ambiguous classification** (looks like product AND client). Default to Inbox. Let a human decide. Don't mis-route based on a guess.
- **Duplicate** (same source URL captured before). Check existing captures. If found, append `captured_again: YYYY-MM-DD` to the original's frontmatter. Don't create a second file.

## Learnings Hook

On completion:

```yaml
skill: 04-capture
source_type: <url|pdf|image|text|firecrawl-output>
classified_as: <category>
routed_to: <folder>
duration_seconds: <n>
classification_confidence: <high|medium|low>
new_concept_flagged: <true if capture surfaced a new canonical concept>
duplicate_found: <true|false>
firecrawl_error: <text if any>
```

Low confidence + "uncategorized" trending over time = the classification ruleset needs work. That's a skill evolution signal.

## See also

- [[05-canon-sync]] — called when capture surfaces a new or conflicting canonical concept
- [[../../40 Reference/External/Firecrawl Reference|Firecrawl Reference]]
- [[01-research]] — capture is often followed by research on the captured subject
