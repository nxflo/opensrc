---
skill_id: gads-demand-recon
description: "Use when validating search demand before building or expanding a Google Ads campaign — localized keyword-planner volume, geo target resolution/verification, CPC-tier reads, service-line ranking, campaign build preflight, RSA/asset creation, ad→landing-page pairing, and seasonality-aware budget planning. The \"is there a market, and how do we buy it\" skill."
whenToUse: "Before building or budgeting any new search campaign: size real in-geo demand first."
context: inline
status: live
audience: client
substrate: gads-api
tools: ["google_ads_gaql_query","google_ads_keyword_insights","google_ads_list_campaigns"]
---
<!-- generated from skills-corpus/gads-demand-recon @ 4c5917541e35 — do not edit; edit skills-corpus/ and run scripts/export-skills-corpus.ts -->

## Procedure


## The core thesis

SEO keyword-research volumes are NATIONAL. Sizing an ad budget off them commits money to
inventory that does not exist. **A daily budget cannot conjure searches** — if in-geo
demand is thinner than budget, raising budget changes the cap, not the spend. Measure
exactly the keywords that will run, in exactly the geo that will run, and frame output as
a ceiling, not a target.

## Geo resolution (never hardcode blind)

`POST /geoTargetConstants:suggest` (no customers/ prefix) with
`{'locale':'en','countryCode':'US','locationNames':{'names':['<City>, <State>']}}` —
accept only suggestions whose targetType matches expected granularity AND status ENABLED,
post-filtered on canonical_name containing the state (city names repeat across ~24
states; a wrong id runs the whole budget in the wrong geography while nothing looks
broken). Verify committed geo ids with a dedicated script before enabling anything, and
record verbatim canonical names back into the build brief. Note: geo constants are only
queryable as an authenticated customer — order is create account → verify geo → build →
enable. **Licensure gates geography, not drive time** — a radius crossing a state line is
a licensing decision.

## Planner mechanics

- Known-list metrics: `:generateKeywordHistoricalMetrics` `{keywords, geoTargetConstants
  (MAX 10), language: languageConstants/1000, keywordPlanNetwork: GOOGLE_SEARCH}` →
  `keywordMetrics.{avgMonthlySearches, competition, competitionIndex,
  lowTopOfPageBidMicros, highTopOfPageBidMicros}`.
- **The API silently drops keywords it has no data for** — re-insert missing seeds with
  None metrics so zero-volume is a visible finding.
- Expansion: `:generateKeywordIdeas` with `keywordAndUrlSeed`/`keywordSeed`; metrics live
  under `keywordIdeaMetrics` (different field name!). Filter pipeline: volume floor →
  classifier (exclusion regex FIRST, return None to drop) → dedupe against seeds. Always
  print the funnel ("N returned, M kept"), not just survivors.
- Quota: planner endpoints trip RESOURCE_EXHAUSTED far sooner than reporting — sleep ~3s
  between calls, parse Google's "Retry in N seconds" on 429, rebuild the Request object
  on retry (urlopen consumes the body).
- **Close-variant overcounting**: "X near me" / "X contractors near me" report as
  separate equal-volume rows but are ONE search pool — sums are upper bounds; dedupe
  before ROI arithmetic (raw aggregates overcount ~2×).
- Hire-intent-only filtering for service-line ranking: term must match ≥1 HIRE word
  (near me/contractor/company/install/quote/service) and 0 JUNK words (jobs/diy/how
  to/retailers/free/cheap). Rank by volume BEFORE truncating to the request cap —
  alphabetical truncation once dropped every head term and reported $0 capacity for
  every line. Sort final tables by plausible monthly SPEND, not volume.

## Reading the auction before you have impressions

Auction Insights doesn't exist until your campaign has served. Pre-impression signal =
planner competition in the target geo. `competitionIndex` (0–100, share of ad slots
actually filled) is the useful number; volume-weight it (`Σ(n·idx)/Σn`), never straight-
average (zero-volume tail dominates). Read table: high index + wide bid spread (≥3×) =
crowded but cheap entries exist · high index + narrow spread = expensive · index <33 =
quiet auction, bid low and win. Pick the lane with 5× the volume at ⅓ the competition,
not the one that sounds promising. City-name keyword variants ≈ 0 volume — cities belong
in geo targeting and landing pages, not keyword text.

## Build doctrine

- **Brief-driven builds**: a declarative JSON brief (campaigns → budgets → bidding → geo
  ids VERIFIED → negatives → ad groups → keywords → ads) is the reviewable plan of
  record; `_notes` carries the decisions. Placeholder customer_id until pointed, so it
  physically can't hit the wrong account.
- **Everything created PAUSED** — campaigns AND ad groups AND ads ("enabling the campaign
  later should not un-pause ads nobody re-read"). Enable order: budgets → ad groups →
  ads → campaign LAST. Refuse to enable unless billing is APPROVED (enabling without
  billing succeeds, serves zero, looks live).
- Campaign create essentials: `advertisingChannelType: SEARCH`, partners+display off,
  `geoTargetTypeSetting: {positiveGeoTargetType: 'PRESENCE'}` (the PRESENCE_OR_INTEREST
  default buys people merely researching the area), the EU-political-advertising
  declaration, budget `explicitlyShared: false`.
- **No geo criteria = NATIONAL serving. No ad schedule = 24/7.** Absence is a config.
- Don't split a small budget four ways — four starved campaigns. A thin sub-topic is an
  ad group inside a proven campaign, not its own campaign. Clusters whose top-of-page
  bids differ 4–10× DO split (they can't share a CPC ceiling).
- Clone-from-live: read the source campaign's geo/language/schedule/asset criteria at
  run time (never a stale config), state every deliberate deviation in the docstring,
  build-time separation negatives (EXACT, resynced after sibling keyword changes).
- Local lint before any network call: headline ≤30 (measure the location-insertion
  FALLBACK render, not the token), description ≤90, path ≤15, 3–15 headlines, 2–4
  descriptions, no duplicate headlines, phone-number regex (a number in ad text is a
  policy kill that leaves the group serving nothing), no competitor names.
- RSAs: max 3 enabled per ad group; can't edit-in-place except text via ads:mutate (which
  resets learning) — the safe path is two-phase create-then-cutover: new ad alongside old,
  REFUSE cutover until new is APPROVED, then remove exactly the recorded old resource
  names. 10 theme-specific headlines + a proven 5-line trust spine beats credential soup;
  discount copy in headlines attracts bargain junk — move offers to promotion assets
  (`percentOff` is micros of the decimal fraction: 10% = 100_000, not 10_000_000).
- Ad→LP pairing: keyword-level `final_urls` override the ad's URL without policy
  re-review and revert instantly — the right mechanism for lander cutovers. Pre-commit
  the revert trigger ("if lander CVR underperforms after ~2 weeks, --revert"). Research-
  intent ad groups may deliberately stay on educational pages — print the skip and why.

## Seasonality & pipeline framing (verified 2026, upper-Midwest home services)

Kitchen/bath remodels average ~63 weeks idea-to-completion with starts clustering
Feb–Apr: fall searchers are next-spring pipeline, so autumn remodel ads are PLANNING
capture (design consult, get-on-the-schedule offers), not quick-close — set CPL
expectations and copy accordingly. Outdoor/deck demand closes with the ground freeze;
shift budget toward interior lines from September, with "book before the season" urgency
on the outdoor side.

## Benchmark anchoring (2026, use as anchors not verdicts)

Home & Home Improvement: avg CPC ~$8.33 (2nd-highest vertical), CTR ~6.4–6.6%, CPL
~$91–166, CVR ~2.6–8%. Deck/remodel keywords normally clear $8–18 CPC. A CTR above ~7%
means copy/relevance isn't the bottleneck — look at tracking and post-click instead. And
per the 14,584-account Optmyzr study: explicit tCPA/tROAS targets hurt more accounts
than they help below ~50 conversions/month — sparse accounts run Max Conversions with no
target.
