---
skill_id: gads-bidding-diagnostics
description: "Use when diagnosing Google Ads delivery problems (low impressions, rank loss, budget caps), reading impression-share metrics, choosing or switching bidding strategies (manual CPC / Max Clicks / Max Conversions / tCPA), setting CPC ceilings, auditing budgets, or investigating \"why did spend/delivery change\". Pairs with gads-programmatic-ops for write mechanics."
whenToUse: "When a campaign is not serving, not spending, or spending at the wrong CPC and you need the why."
context: inline
status: live
audience: client
substrate: gads-api
tools: ["google_ads_bidding_status","google_ads_impression_share","google_ads_budget_pacing","google_ads_change_history","google_ads_list_campaigns"]
---
<!-- generated from skills-corpus/gads-bidding-diagnostics @ 0a5118691eb0 — do not edit; edit skills-corpus/ and run scripts/export-skills-corpus.ts -->

## Procedure


## First read on ANY "it's not working": eligibility, then the NULL rule

```sql
SELECT campaign.status, campaign.serving_status, campaign.primary_status,
       campaign.primary_status_reasons, campaign.bidding_strategy_type
FROM campaign WHERE campaign.status = 'ENABLED'
```
- `primary_status_reasons` is the machine-readable "why not serving" — beats guessing.
- **ALWAYS check the ad-group and ad layers too** — an ENABLED campaign over a PAUSED ad
  group ran dark for three weeks looking healthy at campaign level. No ad in a group =
  paying for keywords that show nothing.
- **The NULL-vs-number rule**: `metrics.search_impression_share` NULL ⇒ the campaign never
  entered an auction (ramp/eligibility — wait ~48h post-launch before touching bids).
  A number ⇒ entering and losing; then budget-lost vs rank-lost picks the lever.

## Impression-share decision table

```sql
SELECT metrics.search_impression_share, metrics.search_budget_lost_impression_share,
       metrics.search_rank_lost_impression_share, metrics.top_impression_percentage,
       metrics.absolute_top_impression_percentage
FROM campaign WHERE ...
```
Fractions 0–1; frequently ABSENT (not zero) on low-volume days — average only reporting days.

| Signal | Reading | Action |
|---|---|---|
| rank-lost > 70% | Ad Rank problem (bid × QS) | raise CPC ceiling / fix QS / add assets. Do NOT raise budget |
| budget-lost > 20% | genuinely budget-capped (a good problem) | raise budget or tighten targeting |
| both mid | rank dominates | fix rank first — more budget buys more losing auctions |
| 0 impr at peak hours | eligibility | read primary_status_reasons |
| 0 impr off-peak | normal for thin niches | nothing |

IS is never a KPI alone — 100% share of 12 searches/day is a demand ceiling, not a win.

## Quality-score post-mortem (run only AFTER budget-lost is ruled out)

```sql
SELECT ad_group_criterion.keyword.text, ad_group_criterion.quality_info.quality_score,
       ad_group_criterion.quality_info.search_predicted_ctr,
       ad_group_criterion.quality_info.creative_quality_score,
       ad_group_criterion.quality_info.post_click_quality_score,
       metrics.impressions, metrics.clicks, metrics.average_cpc
FROM keyword_view WHERE campaign.id = {CID} AND ad_group_criterion.status = 'ENABLED'
```
QS 1–10, 7+ healthy; components BELOW_AVERAGE/AVERAGE/ABOVE_AVERAGE. Recompute weighted
avg CPC as `Σ(avg_cpc×clicks)/Σclicks` — never average `average_cpc` rows. Expected-CTR
BELOW_AVERAGE while ad-relevance is fine = combinatorially starved RSA (fill headlines),
not off-topic copy. Assets are the only rank lever costing $0/click — check "zero assets
linked" before raising bids.

Keyword bid-vs-floor: `ad_group_criterion.effective_cpc_bid_micros` vs
`position_estimates.first_page_cpc_micros` — headline: "N keywords bid BELOW first-page
estimate." Use effective bid (overrides matter).

## Bidding-strategy ladder for sparse-conversion accounts

- **Max Clicks (`TARGET_SPEND`) + CPC ceiling** when: no/reset conversion history, buying
  a cheap research cluster, or banking events to feed a smart strategy.
- **Max Conversions** when broad match is in play (broad + Max Clicks + one ad group is
  the classic small-budget money-burner) and the conversion signal is CLEAN — run the
  conversion cleanup FIRST so the bidder optimizes on real leads, never flip while junk
  actions are primary.
- Start Max Conversions with NO target (`targetCpaMicros: '0'`); **tCPA waits for ~30
  conv/30d** — on thin accounts honestly restate that as months away, not a next step.
- Expect 2–3 weeks of learning volatility; `BIDDING_STRATEGY_LEARNING` in
  primary_status_reasons is normal after any switch. Build a two-way flip script
  (`--to-clicks`/`--to-conv`) so the round trip is one reviewed command.
- Strategy switches mutate the sub-message with a leaf mask (`{'maximizeConversions': {}}`
  mask `maximize_conversions`), never a type field. Guard: refuse to run under an
  unexpected current strategy.

## CPC ceiling calibration (Max Clicks only)

- Set from Planner top-of-page bid ranges for the cluster, not a round number. A ceiling
  ~half the range's low end is self-inflicted rank loss.
- Clusters whose auctions clear 4–10× apart must not share a ceiling — split campaigns.
- Lowering the ceiling below avg CPC but above the median skips only the priciest auctions
  and spreads budget over more clicks.
- The ceiling is moot under Max Conversions — say so when flipping so nobody "fixes" it.
- Target-exposure watchdog: tCPA/tROAS strategies spend toward the ENTERED target even
  while budget-limited — alert when a target exists AND budget-lost ≥10%, and when
  target > 1.3× the actual 14-day CPA (`Σcost/Σconv` — there is no actual-CPA metric).

## Budget decisions

- **Volume-capped vs budget-capped is the first question.** Spend at 20–25% of budget with
  budget-lost ≈ 0 means raising budget does nothing — verify addressable searches/mo
  first (`clicks = min(demand_clicks, budget_clicks)`; a budget-limited campaign scales
  with money, an inventory-limited one scales at no price).
- Mutate the BUDGET resource, not the campaign (`campaignBudgets:mutate`, mask
  `amount_micros`); non-shared budgets get RENAMED after their campaign — key resume
  logic off the campaign, never budget name.
- Budget audit: pull all budgets independently (`FROM campaign_budget`) for orphans;
  `reference_count > 1` with `explicitly_shared=false` is a wiring bug; check
  `recommendation_subscription` — any ENABLED auto-apply means Google is silently
  changing the account.
- Account-level conservation: enabling a second campaign trims the first in the same
  script so the account total is unchanged.

## Change archaeology ("who changed what")

```sql
SELECT change_event.change_date_time, change_event.user_email, change_event.client_type,
       change_event.change_resource_type, change_event.resource_change_operation,
       change_event.changed_fields
FROM change_event
WHERE change_event.change_date_time BETWEEN '{a} 00:00:00' AND '{b} 23:59:59'
ORDER BY change_event.change_date_time DESC LIMIT 200
```
Traps: ~30-day retention; LIMIT mandatory; campaign filter takes the FULL resource name;
timestamps need seconds. `client_type` separates UI vs API vs Google automation.
Because retention is short, pair with `segments.week` metric buckets over the whole span
so bidding "eras" are visible after events expire. Group bulk ops by
(minute, operation, user) and print ×N — a 7-criteria add is one event, not seven findings.

## Spend-leak sweep shapes

- Network split by `segments.ad_network_type` — partner inventory's junk signature:
  anomalously high CTR (~10× core), zero engagement, zero conversions. Search partners
  can't be bid separately — on/off is the only lever. But VERIFY the split before
  cutting: one account's partners converted at half the core CPA.
- Hour-of-day histogram (with `customer.time_zone` printed alongside — hours are
  meaningless without the zone). No AD_SCHEDULE criteria = 24/7 serving; enumerate
  campaigns ABSENT from the schedule map. Overnight spend at hours nobody answers a
  phone is a standard leak; fix = 7 positive day windows.
- Two-campaign cannibalization: overlapping keywords on one budget — Google enters only
  the higher-Ad-Rank one per auction. Consolidate to the survivor after porting its
  negatives/assets; always print WHICH duplicate took the impressions.
- Campaign ranking over lifetime + last-365d surfaces dormant historic winners (paused
  campaigns with the account's best CPA).
- Dayparting evidence: index = share-of-conversions ÷ share-of-cost per weekday/hour
  bucket over a 2-year account-wide window (>1.0 earns more than it costs) — never from
  one thin campaign sample.

## Daily/weekly pulse conventions

Per-campaign line: impr · clicks · $cost · conv · IS (lost-to-rank only when ≥10%).
Account line shows % of total daily budget, computed live from enabled campaigns. Route
routine metrics to a digest channel, never the actionable-leads channel. Match the
scheduler's timezone to the account's so "yesterday" agrees. Print `conversions` AND
`all_conversions` side by side in every trend table.
