---
skill_id: gads-search-terms-audit
description: "Use when auditing Google Ads search terms for wasted spend, building or extending negative-keyword lists, classifying query intent (hire vs DIY vs material-shopper vs competitor-brand), or deciding whether to negate a term vs remove a keyword. Pairs with gads-programmatic-ops for the staged-write mechanics."
whenToUse: "When auditing what queries actually triggered ads: harvest terms, classify intent, negate waste."
context: inline
status: live
audience: client
substrate: gads-api
tools: ["google_ads_search_terms_report","google_ads_gaql_query","google_ads_list_campaigns"]
---
<!-- generated from skills-corpus/gads-search-terms-audit @ fc26c46c3b0f — do not edit; edit skills-corpus/ and run scripts/export-skills-corpus.ts -->

## Procedure


How paid-search waste is found, classified, and killed — without killing the traffic that
converts. Every rule was extracted from real spend leaks.

## The harvest queries

```sql
-- daily/weekly, the load-bearing field is segments.keyword.info.text:
-- it names WHICH keyword caught the term, which decides negate-the-term vs kill-the-keyword
SELECT search_term_view.search_term, segments.keyword.info.text,
       metrics.clicks, metrics.cost_micros, metrics.conversions
FROM search_term_view
WHERE segments.date = '{yesterday}' ORDER BY metrics.cost_micros DESC

-- account-wide PROVEN converters over a long window (mine the prior agency's history);
-- if a 2-year window errors/returns nothing, retry 1-year and note the fallback
... FROM search_term_view WHERE segments.date BETWEEN '{2y}' AND '{today}'
    AND metrics.conversions > 0
```

Report line format: `$X.XX "search term" ← matched keyword`. Paginate — search_term_view
is exactly where an un-paginated helper silently truncates.

## Waste taxonomy (each class has a DIFFERENT remedy)

| Class | Signature | Remedy |
|---|---|---|
| Material/product shoppers | material noun + shopping word: "X clearance", "best X for the money", "X boards" | PHRASE-negate the shopping word AND remove the inviting keyword |
| Big-box retailers | home depot, lowes, menards, costco | PHRASE negatives, campaign level |
| DIY / how-to research | diy, how to, plans, kit, ideas | PHRASE negatives at launch; expand as phrasings appear |
| Franchise / liner brands | one-day-refit brands; "one day <anything>", "refacing", "walk in tub", "tub to shower" | PHRASE-negate the HEAD phrase, not the observed variant |
| Local competitor brands | "<company name> <city>" — plus the zero-cost tail already showing in impressions | PHRASE per brand. People searching a company by name want THAT company |
| Foreign-vertical collisions | a keyword phrase that's also a big unrelated vertical (e.g. card-game "deck builder") | BROAD-negate the foreign tokens |
| Out-of-licensure geography | nearby town/state you can't serve | BROAD-negate the place name; note geo targeting filters SEARCHER LOCATION, not query text |
| Cost-shoppers | "X cost", "how much" | usually KEEP for consumer; often KEEP for B2B (buyers budget-search) — judge per account |

## Negatives methodology

**Match-type doctrine:**
- **PHRASE** for multi-word intents and almost every ongoing round ("PHRASE blocks any query containing the phrase").
- **BROAD** for single-word junk roots (jobs/hiring/salary/asbestos/scam/reddit) and
  foreign-vertical or out-of-area tokens — one root kills the family.
- **EXACT** only for cross-campaign separation (snapshot of a sibling campaign's live
  keyword texts, negated in the other campaign — and re-synced after keyword changes,
  since it's a build-time snapshot and EXACT negatives don't block variants).

**THE CLOSE-VARIANT RULE — negatives do NOT close-variant match:**
- Singular doesn't block plural ("bath fitter" ≠ "bath fitters"). Add both.
- A negated phrase does not protect a still-live keyword whose close variants don't
  literally contain the phrase — negating "decking prices" while KEEPING the keyword
  `decking prices` still buys product queries. Remove the keyword.
- Fence the SHAPE, not the instance: "one day" covers one-day-bath/shower/remodel;
  brand+priceword ("<brand> pricing/prices") fences the combo while the bare brand stays
  servable because "<brand> deck installers" is a hire query.

**Documentation lives IN the NEGATIVES list** — each round is a dated comment recording:
the term, the dollars, the keyword that caught it, and why the previous round's negative
didn't cover it. Plus a mandatory **DELIBERATELY NOT NEGATED** section with evidence
("'machine' NOT negated — that term converted 2×"; "bare 'best' stays — 'best deck builder
<city>' is exactly the target query"). Negate the combination, never the head noun that
also carries hire intent. Ambiguous but $0-cost terms get logged as WATCHED, not blocked.

**Mechanics:**
- Dedupe against live state keyed on `(campaign, matchType, text.lower())`:
  `FROM campaign_criterion WHERE type='KEYWORD' AND negative=TRUE AND status != 'REMOVED'`.
- Count shared negative lists too (`campaign_shared_set` → `shared_criterion`) — "we have
  28 negatives" is wrong if a 63-member shared list is attached.
- Create: `campaignCriteria:mutate` `{'create': {'campaign': rn, 'negative': True,
  'keyword': {'text': t, 'matchType': m}}}`.
- Verify per-item presence, not just a count.

## Rounds cadence

R1 safe core at go-live (free/diy/how to/jobs/retailers/rental/tutorial) → R2 protective
after the first real report — staged but held under "net first, isolate later" (widen,
observe what the net drags, THEN cut) → R3 shopper/product terms → R4 junk-root deep
sweep sized by Planner volume → R5 focus negatives when a service line is dropped. Weekly
mining cadence; ad-hoc rounds on spend events.

## Negate vs remove-the-keyword vs pause

Remove the positive keyword (not just negate around it) when its construction INVITES the
waste (material-noun + price-word stretches to "clearance sale" via close variants), when
it caught ~100% of a waste cohort, and when unambiguous project-scope keywords still cover
the intent. Resolve text → criterion resource name live with an exactly-one cardinality
guard before removing. Prefer PAUSING the single most expensive zero-conversion keyword
over negating it — keeps history, instantly revertible.

## Statistical honesty (small accounts)

Don't negate on 1–3 clicks and don't enable on one click either (1/39 at 95% CI
0.45–13.2% is not a signal). Set an explicit spend threshold below which nothing gets
negated; bucket terms SCALE / WATCH / NEGATE, with WATCH as the honest default. For
funnel classification, use ordered-first-match keyword lists padded with spaces
(`' ' + term + ' '`) so `' rent '` matches as a word — order: how-to → cost → equipment →
replacement → problem-aware → hire-intent (near me / contractor / quote / city token).
