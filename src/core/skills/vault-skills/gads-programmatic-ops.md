---
skill_id: gads-programmatic-ops
description: "Use when writing or running ANY script that touches a Google Ads account via the API — campaign/keyword/ad mutations, GAQL reporting, negatives, budgets, bidding. Covers the staged-write protocol (--dry-run/--apply/--verify/--revert), REST auth via Secret Manager, GAQL syntax traps, API version/field landmines, and the no-echo secrets rule. Companion skills: gads-search-terms-audit, gads-bidding-diagnostics, gads-conversion-truth, gads-demand-recon."
whenToUse: "Before writing or running ANY script or tool call that touches a Google Ads account via the API."
context: inline
status: live
audience: client
substrate: gads-api
tools: ["google_ads_gaql_query","google_ads_change_history","google_ads_list_accounts"]
---
<!-- generated from skills-corpus/gads-programmatic-ops @ a35e1cbcc89c — do not edit; edit skills-corpus/ and run scripts/export-skills-corpus.ts -->

## Procedure


Operational doctrine for scripting against the Google Ads API. Every rule below was paid for
with real ad spend or a round of blind 400s.

## The staged-write protocol (non-negotiable)

Money-affecting writes are NEVER ad-hoc API calls. Every write ships as a **committed staged
script** in the client's ops directory:

```
python3 <script>.py              # plan / --dry-run (DEFAULT): print exactly what would change
python3 <script>.py --apply      # snapshot current state to JSON, then mutate
python3 <script>.py --verify     # re-query live state, confirm the change landed
python3 <script>.py --revert     # restore from the snapshot (when meaningful)
```

- The default invocation must be the plan. A script whose bare run mutates is a defect.
- `--apply` writes a snapshot JSON (`<change>-snapshot.json` or `<feature>-state.json`)
  BEFORE mutating — the revert path depends on it. Commit the snapshot with the script.
- Show the dry-run to the human and wait for their explicit go-word before `--apply`.
  Acknowledgment is not authorization.
- Document WHY in the script docstring: which search terms / dollars / dates triggered the
  change. The script is the audit trail; rounds of changes accumulate as dated comments.
- Write scripts as .py FILES and run them — never inline `python3 -c` one-liners with
  escaped quotes.

## Auth pattern (REST, no client library)

Plain `urllib` against the REST endpoint beats the client library for ops scripts — fewer
deps, transparent errors:

```python
def secret(n):
    return subprocess.check_output(
        ['gcloud', 'secrets', 'versions', 'access', 'latest', '--secret', n,
         '--project', PROJECT], stderr=subprocess.DEVNULL).decode().strip()

tok = json.loads(urllib.request.urlopen(urllib.request.Request(
    'https://oauth2.googleapis.com/token',
    data=urllib.parse.urlencode({
        'client_id': secret('GOOGLE_ADS_CLIENT_ID'),
        'client_secret': secret('GOOGLE_ADS_CLIENT_SECRET'),
        'refresh_token': secret('GOOGLE_ADS_REFRESH_TOKEN'),
        'grant_type': 'refresh_token'}).encode(), method='POST'), timeout=30).read())['access_token']
H = {'developer-token': secret('GOOGLE_ADS_DEVELOPER_TOKEN'), 'Authorization': 'Bearer ' + tok,
     'login-customer-id': MCC_ID, 'Content-Type': 'application/json'}
# search:  POST {BASE}/customers/{CID}/googleAds:search   {"query": GAQL}
# mutate:  POST {BASE}/customers/{CID}/<resource>:mutate  {"operations": [...]}
```

- Secrets come from Secret Manager, piped straight into requests. NEVER echo, print, or
  store a secret value; a credential in a transcript is burned.
- Manager (MCC) accounts: `login-customer-id` header is the MCC id, `customers/{CID}` in
  the path is the client account.

## API version + field landmines

- Probe version state live, don't trust docs: v21 404'd while docs still listed it. Pin a
  known-good version per client script dir and sweep it forward deliberately.
- **`network_settings.target_search_network` IS the "Search partners" checkbox.**
  `target_google_search` is core Search; `target_partner_search_network` is an unrelated
  field that reads false on normal accounts. A config that "looks like partners off" is
  usually partners ON. Verify against network-segmented SPEND
  (`segments.ad_network_type`, look for SEARCH_PARTNERS rows), not settings fields.
  Corollary: partners is not universally a leak — one account showed partners converting at
  half the CPA of core Search. Check the split before cutting.
- Retired fields that fail opaquely: `campaign.start_date` → `start_date_time`;
  `ManualCpc.enhanced_cpc_enabled` gone; standalone `TargetCpa` now lives inside
  MaximizeConversions; `contains_eu_political_advertising` is REQUIRED on campaign create
  and fails with a bare `REQUIRED` naming no field.
- RSA ads are updated via `ads:mutate` with `updateMask:
  'responsive_search_ad.headlines,responsive_search_ad.descriptions'` — send the FULL
  replacement arrays. An RSA text update resets that ad's learning.
- Negative keywords do NOT close-variant match: singular/plural and spacing variants each
  need their own negative ("bath fitter" does not block "bath fitters").

## GAQL syntax traps

- `DURING` accepts only a fixed literal set — `LAST_90_DAYS` / `LAST_365_DAYS` DO NOT
  EXIST. Use `segments.date BETWEEN 'YYYY-MM-DD' AND 'YYYY-MM-DD'`.
- `metrics.conversions` cannot be selected `FROM conversion_action`. Segment `campaign` by
  `segments.conversion_action_name` and select `metrics.all_conversions`.
- `customer.conversion_tracking_setting.*` sub-fields are not selectable (v22+).
- Money is `metrics.cost_micros` — divide by 1e6. Percent fields like impression share are
  0–1 fractions.
- **Never let a query helper swallow the HTTP error body.** The real reason lives in
  `error.details[0].errors[].message`; print it, and give diagnostics a soft-fail path so
  one bad field doesn't abort the whole report.

## Reporting basics that prevent wrong conclusions

- Conversions attribute to the CLICK date, not the conversion date — yesterday's conversion
  can appear on last week's row. Never diff "conversions today" against "leads today".
- `all_conversions` includes non-biddable actions (GBP engagements, page views). Only
  actions with `primary_for_goal` AND a category in the campaign's biddable goal set feed
  Smart Bidding (see gads-conversion-truth).
- Keyword-plan endpoints (demand data) are quota-limited far more tightly than reporting —
  pace those calls ~3s apart (see gads-demand-recon).

## More landmines (each cost a debugging round)

- **Version probe before touching an unfamiliar account**: loop candidate versions
  (`v25,v24,v23,...`), fire one trivial GAQL each, first non-404 wins. Docs lag reality.
- **Composite resource names use tildes**: `adGroupCriteria/{AGID}~{CRITERION_ID}`,
  `adGroupAds/{AGID}~{AD_ID}`, `customerAssets/{ASSET_ID}~{FIELD_TYPE}`,
  `campaignConversionGoals/{CID}~{CATEGORY}~{ORIGIN}`.
- **Micros are written as STRINGS**: `str(int(dollars * 1e6))`.
- **Bidding-strategy switches** mutate the strategy sub-message + a leaf-field mask, never a
  `bidding_strategy_type` write: Max Clicks = `{'targetSpend': {...}}` mask
  `target_spend.cpc_bid_ceiling_micros`; Max Conversions = `{'maximizeConversions': {}}`
  mask `maximize_conversions`.
- **`final_urls` is immutable on an existing ad** — repointing an ad's landing page means
  create-copy-with-new-URL + remove-original (which resets learning; do it on paused ads).
- **Zero-traffic rows vanish when metrics are selected.** `keyword_view` with `metrics.*` +
  a date filter silently drops never-served entities. Two-pass fix: existence query against
  `ad_group_criterion` (no metrics), metrics query against `keyword_view`, merge on
  criterion_id.
- **`change_event` retains ~30 days**, requires a `LIMIT`, filters campaigns by full
  resource name, and takes quoted `'YYYY-MM-DD HH:MM:SS'` datetimes.
- **searchStream** responses are a LIST of chunks: flatten with
  `[x for c in resp for x in c.get('results', [])]`.
- **Paginate `googleAds:search`** on `nextPageToken` with a circuit breaker; an
  un-paginated helper is the most common latent bug in small scripts (fine for one
  campaign row, wrong for `search_term_view`).
- Ad-schedule minutes are the ENUM `ZERO|FIFTEEN|THIRTY|FORTY_FIVE`; end-of-day is
  `endHour: 24`; changing a schedule = remove-all + create-all in one batch (no update
  path); verify `customer.time_zone` before writing hours.

## Mutate failure postures (choose per call site)

- *Fatal* for reads feeding a build (partial data would silently truncate the build).
- *Soft* (`return []` + print reason) for diagnostics.
- `(ok, payload)` tuple for mutations so the caller decides.
- Batch mutates by default; per-op loops when one structural rejection (e.g.
  `MUTATE_NOT_ALLOWED` on system-managed resources) must not sink the batch; or
  `'partialFailure': True` + inspect `partialFailureError` when partial success is fine.
- Translate known-unfixable API errors into human UI instructions, not raw dumps.

## Guard clauses before any write

Strategy guard (refuse to touch an unexpected bidding strategy) · timezone guard ·
idempotence guard (skip create if criteria already exist) · existence guard on builds ·
char-limit asserts at import time (headline ≤30, description ≤90 — fail before auth).

## Script family conventions

- Keep one ops dir per client holding the whole script family. Read-only diagnostics carry
  a `"""READ-ONLY:"""` docstring header.
- Snapshots record the **decision inputs** (the metrics that justified the change), not
  just prior state — and enough to invert every op class the script performs (status maps
  for flips, resource names for created objects, full text arrays for RSA edits).
- Every apply run prints the literal next commands (`--verify`, `--revert ... --snapshot <file>`).
- Every dry-run prints a `--- NOT CHANGED ---` block enumerating what the script
  deliberately leaves alone — the best blast-radius communication device there is.
- `--verify` is an assertion list with per-fact OK/FAIL lines and a non-zero exit on any
  failure, so it can gate cron/CI. Assert both directions (things that should change did,
  things that shouldn't didn't).
- One script, one concern: a restore script that doesn't touch bidding says so in its
  docstring and names the script that does.
