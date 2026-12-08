---
skill_id: gads-conversion-truth
description: "Use when creating/auditing Google Ads conversion actions, diagnosing missing or inflated conversions, wiring call tracking (website calls, call assets, CallRail-style vendors), reading conversions vs all_conversions, configuring campaign-level conversion goals, or dealing with offline/gclid upload paths. The \"is the tracking honest?\" skill."
whenToUse: "When deciding whether conversion counts can be trusted, wiring call/form tracking, or before any Smart Bidding change."
context: inline
status: live
audience: client
substrate: gads-api
tools: ["google_ads_conversion_actions","google_ads_gaql_query","google_ads_campaign_insights"]
---
<!-- generated from skills-corpus/gads-conversion-truth @ e9d886232645 — do not edit; edit skills-corpus/ and run scripts/export-skills-corpus.ts -->

## Procedure


Conversion data steers Smart Bidding and every budget decision — a lie here compounds
everywhere. These rules separate "nothing converted" from "conversions exist but the
account can't see them."

## The inventory query (run first, always)

```sql
SELECT conversion_action.id, conversion_action.name, conversion_action.status,
       conversion_action.type, conversion_action.category,
       conversion_action.primary_for_goal, conversion_action.counting_type,
       conversion_action.click_through_lookback_window_days
FROM conversion_action ORDER BY conversion_action.name
```

## The governing rule: one real-world action = exactly ONE primary

Everything else recording the same event goes secondary (`primaryForGoal: false` — keeps
recording, stops counting, stops steering bids). Canonical lead-gen primary set: form
submit (tag) · booking · ad call (`AD_CALL`) · vendor-tracked call (`UPLOAD_CLICKS`) ·
text conversation. Demote: legacy call counters, Google-hosted click-to-call duplicates,
page-load/codeless form actions, and ALL `PAGE_VIEW`/`ENGAGEMENT` "local actions" —
garbage the bidder must not chase. Untested new actions park as secondary until proven
(avoids double-count). Verify by SET EQUALITY of intended vs live primaries
(`extra=`/`missing=`), not "did my writes succeed".

**Only an action that is `primary_for_goal` AND whose category is in the campaign's
biddable goal set feeds Smart Bidding.** An action at category DEFAULT counts in reports
and contributes nothing to bids.

## Creation specs (per type)

| | Form (tag) | Website call | Offline import |
|---|---|---|---|
| type | WEBPAGE | WEBSITE_CALL | UPLOAD_CLICKS |
| category | SUBMIT_LEAD_FORM | PHONE_CALL_LEAD | SUBMIT_LEAD_FORM |
| counting | ONE_PER_CLICK | ONE_PER_CLICK | ONE_PER_CLICK |
| lookback | 90d | **60d hard cap** (TOO_HIGH names no field) | 90d |
| call duration | — | 60s (the lead/misdial boundary) | — |
| value | unset | unset | unset |

- ONE_PER_CLICK because one buyer is one opportunity; MANY_PER_CLICK counts refreshers.
- 60s call threshold: sub-minute calls to a contractor are wrong numbers and hang-ups —
  lower it and Smart Bidding learns to buy hang-ups.
- Value stays UNSET until real closed-job data exists — a guessed value steers bidding
  toward the guess.
- Conversion actions CANNOT be disabled or deleted via API (`REMOVED`→INVALID_ENUM,
  `HIDDEN`→BLOCKED_VALUE). Retire = `primaryForGoal:false`. Refuse to create a duplicate
  UPLOAD_CLICKS action — a second one splits signal.
- System-managed actions return `MUTATE_NOT_ALLOWED` — print the exact UI breadcrumb
  (Goals → Conversions → Action optimization → Secondary) instead of retrying.
- After creating a call action, fetch `conversion_action.tag_snippets` for the
  number-swap snippet (populates a minute or two after creation).

## Campaign-level goals

Set `conversionGoalCampaignConfigs:mutate` `goalConfigLevel: 'CAMPAIGN'` FIRST, then flip
`campaignConversionGoals/{CID}~{CATEGORY}~{ORIGIN}` `biddable`. Treat both as non-fatal in
builds and re-verify in the UI — biddability is the field most likely to silently not stick.
This also fences an undeletable junk primary out of one campaign's bidding.

## The diagnostic fork: conversions vs all_conversions

- `all_conversions > conversions` → arriving but not counted toward bidding: a
  primary_for_goal/category problem, NOT a tracking outage.
- `all_conversions == 0` → nothing reaches Google: tag or upload path is dead.
- `conversions == 0` while your CRM holds leads with gclid/utm → one record is wrong;
  ask Google per-action before touching bids:
  `SELECT segments.conversion_action_name, metrics.all_conversions FROM campaign WHERE ... AND metrics.all_conversions > 0`
  (the segment can be rejected with some metric combos — soft-fail it).
- "When did each action LAST fire": 365-day window, per-action max(date) — separates
  "broke last week" from "never worked".
- **Conversions attribute to the CLICK date** — never reconcile "conversions today"
  against "leads today".
- `customer.conversionTrackingSetting.googleAdsConversionCustomer` reveals whether a
  manager account owns the conversions — a classic cause of vanished conversions.

## Calls: three surfaces, all must be reconciled

1. `AD_CALL` action (call-asset calls) — without it the call button converts invisibly.
   Duplicate AD_CALL actions (differing by capitalization, both primary) are a common
   defect that makes historic counts directional, not exact — say so in any analysis.
2. `metrics.phone_calls` / `phone_impressions` / `phone_through_rate`.
3. The call-tracking vendor's records — the ONLY source of answered/voicemail truth.
   **Carrier voicemail reads as `answered=true`**; the signature is a tight cluster of
   uniform ~60s "answered" calls; recordings/transcripts are the proof. Print each
   tracker's destination_number so you know where calls actually forward.

Sweep every surface a phone number can appear: account-level call asset
(`customer_asset` field_type CALL), campaign/ad-group call assets, and a regex scan of
RSA/sitelink/callout TEXT — a raw number in ad text is a policy violation
(`PHONE_NUMBER_IN_AD_TEXT` fails the whole ad) AND an attribution leak. Numbers belong in
the tracked call asset only.

## Offline / upload paths

- `ConversionUploadService.UploadClickConversions` is **allowlist-closed to new
  accounts** (`CUSTOMER_NOT_ALLOWLISTED_FOR_THIS_FEATURE`) — new integrations must use
  the Data Manager API. Probe with `validateOnly: true` + `partialFailure: true` BEFORE
  wiring production code; test both the gclid shape and the hashed-identifiers-only shape
  (what every lead looks like before campaigns run).
- A 200 is not acceptance: check HTTPError body → `partialFailureError` → and
  `results[0]` being an EMPTY OBJECT (a rejected row appears empty, not absent).
- Hashed identifiers: SHA-256 of trimmed lowercased email/phone.
- Offline timestamps are `yyyy-MM-dd HH:mm:ss±HH:MM` — no T, no Z, offset mandatory,
  account timezone.
- When the upload leg is blocked, tag conversions carry launch — state the precision
  loss plainly (tags miss ad-blockers, cleared cookies, cross-device) instead of
  implying parity.

## CallRail ↔ Google Ads (verified 2026 — no API access needed)

- The main integration needs exactly three things: the CallRail JS snippet on the site,
  **visitor tracking via a website number pool** (required for calls to report as
  conversions), and **auto-tagging on** in Google Ads. CallRail then posts call
  conversions itself using gclid/wbraid/gbraid as import-from-clicks events — sidesteps
  the allowlist-closed upload API entirely.
- **Call assets / call-only ads are NOT covered** by that integration — they need
  CallRail's separate Call Details Forwarding, configured in Google Ads (Admin → Account
  settings → Call reporting, CallRail as provider).
- Backfill/outage path: CallRail CSV export → Google Ads UI upload (Goals → Conversions →
  Uploads) — needs visitor tracking + auto-tagging, no API.
- The GBP attribution gap has a purpose-built fix: CallRail's GBP integration puts a
  tracking number on the listing (distinct GBP source label) and auto-appends UTMs to the
  listing's website link. Boundary: calls to that static GBP number NEVER count as Ads
  conversions — only website-pool calls with an Ads source do.
- Enhanced conversions for leads (hashed email/phone matched to signed-in accounts)
  recovers cross-device and delayed "Direct" arrivals that had a prior ad touch; it
  cannot attribute pure-organic leads — correct behavior, not a limitation.
- Since June 15, 2026 any NEW advertiser-side programmatic offline import must target the
  **Data Manager API** (Ads-API upload endpoints are closed to non-legacy tokens).

## Tag-layer truth (catches silent zeros)

Verify tracking AS SERVED to a browser (curl the live page/container), asserting: the Ads
tag id, the conversion label, `phone_conversion_number`, the conversion linker (without it
both tags report conversions that attribute to nothing), and the EXACT trigger event name
(never a catch-all regex — firing a lead conversion on scroll_depth is worse than no
tracking). The number-swap string must match the rendered number character-for-character —
a mismatch doesn't error, the swap just silently doesn't happen. And encode the canary:
**zero of a tracked event on a day with real traffic is an alarm, not a datum** — a
tracked event once recorded zero for four straight days after a bundle change and nobody
noticed.
