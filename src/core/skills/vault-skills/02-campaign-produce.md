---
type: skill
skill_id: 02-campaign-produce
description: Produce platform-ready campaign assets via the Researcher → Producer → Reviewer pipeline.
whenToUse: Use when a campaign brief lands or a platform signal requires new creative for a specific platform + format.
context: inline
status: live
updated: 2026-04-22
tags:
  - nxflo
  - skill
  - campaign
  - production
  - pipeline
verification:
  - type: file_exists
    path: "{{inputs.artifact_path}}"
  - type: frontmatter_has
    path: "{{inputs.artifact_path}}"
    keys:
      - type
      - status
      - client
      - platform
  - type: budget_under
    usd_per_invocation: 2
---

# 02. Campaign Produce

Run the Researcher → Producer → Reviewer pipeline on a campaign brief. The core Marketing Deployment skill. Output is platform-ready assets that pass review or a clear rejection with notes.

## Trigger

- Brief lands in `10 Clients/<c>/Campaigns/` with `status: ready`
- Platform signal: CTR drop ≥30% on an active ad set, or a new offer surfaces in memory
- User says "produce [format] for [platform]" with enough context to scope
- Scheduled refresh when a campaign has run >14 days without new creative

## Inputs

| Input | Required | Source |
|---|---|---|
| `brief` | yes | path to brief file with: goal, platform, format, length, persona, offer |
| `client` | yes | resolves memory + brand voice + approval policy |
| `platform` | yes | one of: meta, google, tiktok, linkedin, pinterest, snapchat |
| `format` | yes | primary-text, headline, description, video-script, email, landing-block |
| `variant_count` | no | default: 5 |
| `budget_tier` | no | "low" (≤$500/day) \| "standard" \| "high-blast"; drives approval gate |

## Procedure

1. **Brief validation.** Open `brief`. Verify all required fields populated. If not, stop and return a gap list to caller. No fabrication.
2. **Call [[01-research]].** `subject = "{offer} for {persona}"`, `client = {client}`, `depth = standard`. Wait for dossier.
3. **Load brand voice.** Read `[[../../20 Product/Brand/Brand Voice]]` (nxflo master) + `10 Clients/<client>/Brand/Voice` (client override). Client override wins on conflict.
4. **Platform constraints.** Load the constraint map for `platform` + `format`:
   - Meta primary-text: 125 chars recommended, 500 max
   - Google headline: 30 chars exact
   - Google description: 90 chars exact
   - TikTok caption: 2200 char, hashtags in caption only
   - LinkedIn primary-text: 150 chars ideal
   - (Full table lives in `30 Ops/Integrations/platform-constraints.md` — update there, not here.)
5. **Produce variants.** Generate `variant_count` assets. Each variant:
   - Obeys platform constraints exactly (no ellipsis to fake length)
   - Matches brand voice checklist from [[../../20 Product/Brand/Brand Voice]]
   - References offer + persona from brief, not from general knowledge
   - Includes ≥1 concrete number, name, or specific claim (not vague benefits)
6. **Call [[03-review]].** Pass the variant set + brief + rubric. Wait for scored output.
7. **Handle review result:**
   - All pass → proceed to 8.
   - Some fail → rewrite failed variants, call review again. Max 2 rewrite rounds. If still failing, invoke [[09-postmortem]].
8. **Approval gate.** Based on `budget_tier`:
   - `low` — auto-approve, publish. No human in loop.
   - `standard` — queue for the operator's daily digest notification. Publish on acknowledgment.
   - `high-blast` — human-required. Notify + wait.
9. **Publish via platform integration** (`src/core/integrations/<platform>/`). Record platform response.
10. **Write campaign artifact** to `10 Clients/<client>/Campaigns/<date>-<slug>.md` with: brief ref, variants (published + rejected), review scores, platform response, audit trail.

## Output

- Platform-ready assets live on the ad platform
- Campaign artifact in client folder with full audit trail
- Every step logged with timestamp + agent identity

## Verification

- [ ] All published variants passed review
- [ ] Platform API returned success + asset IDs
- [ ] Campaign artifact file exists in `10 Clients/<client>/Campaigns/`
- [ ] Audit trail includes: brief path, dossier path, variant texts, review scores, platform IDs, approval path
- [ ] If any variant was rejected, rejection reason is captured (not just "failed")

## Failure modes

- **Brief missing fields.** Don't guess. Return gap list. Caller fills and re-invokes.
- **Research dossier empty / no memory for persona.** Memory is stale — call [[08-memory-consolidate]] to refresh, then re-call research. If still empty after refresh, escalate to the operator.
- **Variants fail review 2x.** Don't loop forever. Stop, write partial artifact with "production failed — review gaps: …" section, call [[09-postmortem]].
- **Platform API error** (OAuth expired, rate limit, policy rejection). Pause the campaign. Do not retry silently. Call [[07-deploy-check]] to diagnose. If OAuth: proactive refresh pattern from `[[../../20 Product/Canon/Security]]`.
- **Approval gate timeout** (standard/high-blast, no response in 24h). Mark artifact `status: awaiting-approval`, send reminder. Never auto-escalate human-required to auto-approve.

## Learnings Hook

On completion:

```yaml
skill: 02-campaign-produce
client: <c>
platform: <p>
format: <f>
variant_count: <n_requested>
variants_passed: <n>
review_rounds: <how many>
duration_seconds: <total>
budget_tier: <tier>
brief_gaps_at_start: <how many fields were missing initially>
platform_errors: <any>
notable: <surprises — unexpected rejection reason, new constraint discovered, memory found missing>
```

Especially track `review_rounds > 1` and `brief_gaps_at_start > 0` — these are leading indicators that the brief format or brand voice needs tightening.

## See also

- [[01-research]] — dossier source
- [[03-review]] — scoring gate
- [[07-deploy-check]] — diagnostics when platform fails
- [[09-postmortem]] — called on unrecoverable failure
- [[../../20 Product/Canon/How It Works|How It Works]] §Agent cast — where this skill fits in the runtime
