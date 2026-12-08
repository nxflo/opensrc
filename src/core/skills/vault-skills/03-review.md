---
type: skill
skill_id: 03-review
description: Score produced assets against the rubric and gate approval. No publish without review pass.
whenToUse: "Use immediately after any skill produces an asset intended for a platform. Pure function: assets in, scored
  results out."
context: inline
status: live
updated: 2026-04-22
tags:
  - nxflo
  - skill
  - review
  - qa
  - gate
verification:
  - type: budget_under
    usd_per_invocation: 0.2
---

# 03. Review

Score produced assets against the rubric. Gate approval. No output ships without passing this skill.

## Trigger

- [[02-campaign-produce]] finishes a variant batch
- Any skill declares `needs: review` on its output
- Manual invocation on an existing artifact to re-score against updated rubric

## Inputs

| Input | Required | Source |
|---|---|---|
| `assets` | yes | array of assets to score (text + metadata: platform, format, brief ref) |
| `client` | yes | used to load client-specific rubric overrides + brand voice |
| `rubric` | no | path override; default: `30 Ops/Runbooks/review-rubric.md` + client overrides |
| `min_score` | no | passing threshold; default 70/100; platform-specific overrides possible |

## Procedure

1. **Load rubric.** Default rubric + client override (if exists at `10 Clients/<c>/review-rubric.md`). If no default exists yet, use the inline fallback below.
2. **Load brand voice.** `[[../../20 Product/Brand/Brand Voice]]` + client voice. Extract checklist.
3. **For each asset, score on 5 axes:**

   | Axis | Weight | How to score |
   |---|---|---|
   | Brand fit | 25 | matches voice patterns; no banned words; tone consistent |
   | Platform compliance | 25 | character limits, aspect ratio, banned claim terms, disclosure requirements |
   | Persona relevance | 20 | references offer + persona from brief, not generic |
   | Specificity | 15 | has ≥1 concrete number / name / limit; no vague benefits |
   | Predicted performance | 15 | CTA clarity, hook strength, urgency without hype |

   Each axis 0–100. Weighted sum = total score.

4. **Identify failure reasons for any axis scoring <60.** Not "low score" — specific. "Uses 'unlock your potential' (banned phrase)," or "Primary text is 142 chars, exceeds Meta recommended 125."

5. **Compose review output.** Per asset:
   ```yaml
   - asset: <first 40 chars or id>
     total: <0-100>
     breakdown: { brand_fit: n, platform: n, persona: n, specificity: n, performance: n }
     verdict: pass | fail
     fail_reasons: [ ... ]  # empty if pass
     rewrite_hints: [ ... ] # what would make this pass
   ```

6. **Return** the scored set to caller. If any fail, include clear rewrite hints (not just "make it better").

## Output

A scored result set. One entry per asset. Each entry names verdict + breakdown + rewrite hints if failed. No side effects — review is pure-function: in → out.

## Verification

- [ ] Every input asset has a corresponding result
- [ ] Every result has total + 5-axis breakdown + verdict
- [ ] Every `fail` has ≥1 concrete `fail_reason` + ≥1 `rewrite_hint`
- [ ] Weighted total matches: sum(axis_score × weight) / 100 within ±1
- [ ] Banned-phrase check ran (see [[../../20 Product/Brand/Brand Voice]] §What the voice rejects)

## Failure modes

- **Rubric file missing.** Use the inline rubric in Procedure §3. Log "no rubric file" as a skill gap to Learnings.
- **Asset metadata missing** (no platform, no format). Cannot score platform compliance. Return verdict `cannot-score` with missing-metadata list.
- **Ambiguous scoring** (asset is borderline, reviewer keeps flipping). Don't dither. Pick the lower verdict. Document the ambiguity in `fail_reasons` so producer knows what to tighten.
- **Client override conflicts with default rubric.** Override wins. Log conflict for later reconciliation.

## Inline fallback rubric (if no file yet)

**Brand fit (25%)** — Does this sound like nxflo/client? Checklist:
- No emojis, exclamation points
- No banned phrases: "unlock", "revolutionize", "game-changer", "empower", "next-gen"
- No hedges: "can help", "may consider", "solutions that"
- Concrete, present-tense, declarative

**Platform compliance (25%)** — Exact constraints per platform:
- Meta primary text: ≤125 chars (soft), ≤500 (hard)
- Google headline: =30 chars
- Google description: =90 chars
- LinkedIn primary: ≤150 chars (soft)
- No banned claim terms per platform policy (consult `30 Ops/Integrations/<platform>-policy.md`)

**Persona relevance (20%)** — References the specific offer + persona from brief. Not generic.

**Specificity (15%)** — ≥1 concrete number OR specific name OR exact limit. "76 hours → 5 minutes" beats "faster."

**Predicted performance (15%)** — CTA is clear + single. Hook reaches value claim in first 8 words. Urgency without hype.

**Passing score:** 70/100 total AND no axis below 50.

## Learnings Hook

On completion:

```yaml
skill: 03-review
asset_count: <n>
pass_count: <n>
fail_count: <n>
avg_score: <weighted avg across all>
most_common_fail_axis: <brand_fit | platform | persona | specificity | performance>
most_common_fail_reason: <text>
rubric_gap_noted: <true if rubric was inadequate for a scoring decision>
notable: <surprise — new banned phrase spotted, new platform constraint, client override that should be promoted>
```

`most_common_fail_axis` across many sessions reveals systemic gaps — producer needs tuning on that axis, or the rubric itself is wrong for current platform rules.

## See also

- [[02-campaign-produce]] — primary caller
- [[../../20 Product/Brand/Brand Voice]] — voice patterns checklist
- [[../../20 Product/Canon/How It Works|How It Works]] §Agent cast — Reviewer's role in the pipeline
