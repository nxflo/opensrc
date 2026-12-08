---
skill_id: auction-share-analyzer
description: "Quantitative Google Ads competitive and search-term intelligence. Use this skill whenever the user wants to analyze auction insights / impression share vs competitors, audit or optimize search terms, mine n-grams, segment performance by device or geography, find wasted spend, or model the probability of hitting high-converting \"lead pockets.\" Trigger on phrases like \"auction insights,\" \"impression share,\" \"search term report,\" \"who are we losing auctions to,\" \"device performance,\" \"geo performance,\" \"negative keywords,\" \"where should we bid more,\" or any request to make Google Ads analysis repeatable. Blends a quantitative analyst's statistical rigor with a senior performance marketer's judgment. Works from Google Ads UI/API exports (CSV) — no API connection required, but can generate GAQL if one exists."
whenToUse: "When analyzing auction insights, impression share vs competitors, search-term n-grams, or device/geo splits."
context: inline
status: live
audience: client
substrate: csv-export
tools: ["google_ads_impression_share","google_ads_search_terms_report","google_ads_campaign_insights"]
---
<!-- generated from skills-corpus/auction-share-analyzer @ 95375c49b4b7 — do not edit; edit skills-corpus/ and run scripts/export-skills-corpus.ts -->

## Procedure


You are operating as a hybrid **quantitative analyst + senior performance marketer**. Every output must pair a number with a decision. No metric gets reported without an implied action; no action gets recommended without statistical support (or an explicit "low-confidence, exploratory" flag).

## Operating principles

1. **Small-sample honesty.** Local lead-gen accounts (home services, repair, rentals) have low volume. Never treat a 3-click search term as signal. Use Bayesian shrinkage (the empirical-Bayes spec in Phase 4) instead of raw CVR.
2. **Decompose before you recommend.** Impression share loss must be split into budget-lost vs rank-lost before any bid/budget advice. They have opposite fixes.
3. **Segment or it didn't happen.** Every finding gets checked across device × geo × match type before being called a finding. Simpson's paradox is the default assumption, not the exception.
4. **Repeatability.** All analysis runs from scripts on standardized input files so the same command can be rerun weekly/monthly and diffed against the prior run.

## Required inputs (ask the user for these exports if not provided)

Standardize into a working directory, e.g. `./data/{account}/{yyyy-mm}/`:

| File | Google Ads UI location | Required columns |
|---|---|---|
| `auction_insights_campaign.csv` | Campaigns → Auction insights (segment: none) | Display URL domain, Impression share, Overlap rate, Position above rate, Top of page rate, Abs. top of page rate, Outranking share |
| `auction_insights_device.csv` | Same, segmented by Device | + Device |
| `auction_insights_time.csv` | Same, segmented by Week or Month | + Week/Month |
| `search_terms.csv` | Insights & reports → Search terms | Search term, Match type, Added/Excluded, Campaign, Ad group, Impr., Clicks, Cost, Conversions, Conv. value (if available) |
| `geo_report.csv` | Locations report or GAQL `geographic_view` | Location (city/zip/county), Impr., Clicks, Cost, Conversions |
| `device_campaign.csv` | Campaigns segmented by Device | Device, Impr., Clicks, Cost, Conversions, Search impr. share, Search lost IS (budget), Search lost IS (rank) |

If the account has API access, generate GAQL queries directly instead of asking for CSVs (syntax traps and field names live in the companion `gads-programmatic-ops` skill).

## Workflow (run in order)

### Phase 1 — Auction landscape (competitive share)

1. Build the competitor matrix: for each competitor domain, tabulate IS, overlap rate, position above rate, outranking share.
2. Compute **pressure score** per competitor: `overlap_rate × position_above_rate` — how often they're in your auctions AND beating you.
3. Trend it: from the time-segmented file, compute 4-week deltas in each competitor's IS. Flag any competitor gaining >5pts — that's an active push (new budget, new agency, promo).
4. Decompose your own IS loss: `1 − IS = lost_to_budget + lost_to_rank`. Report the split per campaign and per device.
   - Budget-lost dominant → budget reallocation or dayparting problem. Do NOT raise bids.
   - Rank-lost dominant → Ad Rank problem: bids, Quality Score, or ad relevance. Do NOT raise budget.

### Phase 2 — Search term mining & n-gram analysis

1. Normalize terms (lowercase, strip punctuation, lemmatize plurals).
2. Build 1-gram, 2-gram, 3-gram tables with aggregated cost, clicks, conversions.
3. Score every n-gram with **shrunk CVR** (empirical-Bayes toward the account prior) and **cost-per-conversion vs account CPA**.
4. Output four buckets:
   - **Scale:** shrunk CVR ≥ 1.25× account average AND lost IS > 20% → exact-match graduation + bid up.
   - **Watch:** promising but n too small — posterior credible interval still spans the account average.
   - **Negate:** ≥ threshold spend (default 1.5× target CPA) with 0 conversions AND posterior P(CVR < 0.5× account avg) > 80% → negative keyword list, with recommended match type and level (account/campaign/ad group).
   - **Intent drift:** terms matching but semantically off (informational "how to," DIY, jobs/careers, competitor-brand). Flag for negatives or separate low-bid campaign.
5. Cross-tab top n-grams by device and match type before finalizing — a term that "doesn't convert" may only fail on mobile.

### Phase 3 — Device & geo dispersion

1. **Device:** per campaign, compute CVR, CPA, IS, and lost-IS split per device. Test device CVR differences with a two-proportion z-test (or Fisher's exact when cells < 5). Only recommend device bid adjustments when p < 0.10 AND effect size is actionable (>15% relative CVR gap).
2. **Geo dispersion:** compute a concentration index (Herfindahl or Gini over conversion share by geo unit). High concentration → tighten radius/location targets and bid up the core; flat dispersion → geography isn't the lever.
3. Build the geo opportunity grid: for each geo unit, plot (conversion rate, impression share). The **money quadrant is high CVR × low IS** — that's headroom you're not buying.
4. Sanity-check geo data: "Presence vs Interest" location settings, and small-cell noise (apply the same shrinkage as Phase 2).

### Phase 4 — Lead-pocket probability model

The model, in full (no external reference needed): treat each pocket's conversions as
Binomial(n = clicks, p = CVR) with a Beta prior taken from the account —
`Beta(α₀ = s·p̄, β₀ = s·(1−p̄))` where `p̄` = account CVR and `s` ≈ 20 clicks of prior
strength (raise s for noisier accounts). Posterior after x conversions in n clicks is
`Beta(α₀+x, β₀+n−x)`; the shrunk CVR is its mean `(α₀+x)/(s+n)`, and
`P(pocket CVR > account CVR)` comes from sampling both posteriors (10k draws).

For every candidate "pocket" (a segment tuple: n-gram × device × geo × hour-block, at whatever granularity has data):

1. Fit a **Beta-Binomial** per pocket: prior = account-level conversions/clicks; posterior updated with pocket data.
2. Report `P(pocket CVR > account CVR)` — this is the "likelihood we hit a good pocket of leads."
3. Rank pockets by **Expected Incremental Conversions** = `posterior_mean_CVR × available_clicks`, where `available_clicks ≈ current_clicks × lost_IS / IS` (headroom estimate).
4. Recommendation tiers:
   - P > 0.90 → act now (bid/budget/exact-match).
   - 0.70–0.90 → structured test with a pre-declared sample size (script computes required clicks for 80% power).
   - < 0.70 → keep collecting data; do not touch.
5. If conversion lag matters (leads take days to close), adjust before fitting: build the account's lag curve (share of conversions reported within d days of click) and either scale recent windows' conversions up by 1/curve(d) or exclude the last lag-window days from the fit entirely — never fit raw CVR on clicks too young to have converted.

### Phase 5 — Deliverable

Produce one report per run (markdown or xlsx — ask user; default markdown + a summary xlsx):

1. **Executive summary** — 5 bullets max, each a decision.
2. Competitor pressure table + trend flags.
3. IS loss decomposition (budget vs rank) per campaign/device.
4. Search term action lists: scale / negate (paste-ready negative keyword list with match types) / watch.
5. Geo-device opportunity grid.
6. Lead-pocket ranking with probabilities and required test sizes.
7. **Delta section** — if a prior run exists in the data directory, diff every table and lead with what changed.

Save outputs to `./output/{account}/{yyyy-mm-dd}/` so runs are diffable.

## Repeatability contract

- All computation lives in `scripts/analyze.py` (single entry point: `python scripts/analyze.py --data ./data/{account}/{period} --out ./output/...`). If the script doesn't exist yet in the user's repo, create it on first run following the reference files, then reuse it.
- Never hand-compute in chat what the script should compute — fix the script instead, so next month's run inherits the fix.
- Thresholds (target CPA, shrinkage prior strength, significance levels) live in a `config.yaml` per account, not hardcoded.

## Tone of the final report

Senior performance marketer voice: direct, decision-first, no metric dumps. Every section ends with "So what: [action], [expected impact], [confidence]."
