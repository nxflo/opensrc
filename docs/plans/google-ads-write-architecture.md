# Google Ads Write Architecture

Status: plan. This architecture predates the current workflow policy boundary. Reconcile it with D-003 and D-024 in [DECISIONS.md](../DECISIONS.md) before implementing write execution.

What exists in code today:

- The OAuth scope is already full `adwords` (`getConfig()` in `src/core/integrations/googleAds.ts`).
- The mutate layer exists in `googleAds.ts`: `createCampaignBudget`, `createSearchCampaign`, `createAdGroup`, `createKeywords`, `addCampaignNegativeKeywords`, `addCampaignLocationTargets`, `updateCampaignStatus`, `createResponsiveSearchAd`, and `validateOperations` (validate-only dry runs).
- An operator-facing brief route, `/api/integrations/google-ads/briefs` (`src/apps/daemon/routes/integrationsGoogleAdsBriefs.ts`, `src/core/integrations/googleAdsOrchestrator.ts`), applies a JSON campaign brief through those wrappers. Spend-capable resources are created paused, and a dry run validates the whole payload without creating anything.
- Agent-facing Google Ads tools are read-only. The approval queue, the `google_ads_*` write tools and the two-person review flow below are not built.

## Overview

Extend `src/core/integrations/googleAds.ts` with mutate operations and add an approval queue layer between agent output and API execution. Two humans in the loop: account manager reviews, client gives final approval.

## Scope Change

Done: `getConfig()` requests the full `adwords` scope:

```text
scopes: ['https://www.googleapis.com/auth/adwords']
```

Accounts connected while the scope was `adwords.readonly` need to re-authorize. A `scopeUpgrade` flag on the status check (prompt a reconnect when the token was issued read-only) is still open; see U8 below.

---

## New Files

```text
src/core/
├── integrations/
│   └── googleAds.ts              ← extend (mutate functions)
├── approvals/
│   ├── types.ts                  ← ApprovalRequest, ApprovalStatus types
│   ├── store.ts                  ← disk persistence (~/.nxflo/clients/{client}/approvals/)
│   └── index.ts                  ← submitForApproval, approve, reject, listPending
└── tools/
    └── googleAdsWrite.ts         ← new tools: create_campaign, create_ad, etc.

src/apps/daemon/
└── webServer.ts                  ← new routes: /api/approvals/*
```

---

## 1. Google Ads Mutate Layer

Add to `googleAds.ts`:

### `gaqlMutate(client, customerId, operations, loginCustomerId?)`

Generic mutate helper. Google Ads API uses a single endpoint per resource:

```
POST /v25/customers/{cid}/campaigns:mutate
POST /v25/customers/{cid}/campaignBudgets:mutate
POST /v25/customers/{cid}/adGroups:mutate
POST /v25/customers/{cid}/adGroupAds:mutate
POST /v25/customers/{cid}/adGroupCriteria:mutate
```

Each takes `{ operations: [{ create: {...} }] }` or `{ operations: [{ update: {...}, updateMask: "..." }] }`.

### Exported functions:

```typescript
// Budget
createCampaignBudget(client, customerId, { name, amountMicros, deliveryMethod })
  → returns budgetResourceName

// Campaign
createCampaign(client, customerId, { name, budgetResourceName, channelType, startDate, endDate, status })
  → returns campaignResourceName

updateCampaignStatus(client, customerId, campaignResourceName, status: 'ENABLED' | 'PAUSED')

// Ad Group
createAdGroup(client, customerId, { campaignResourceName, name, cpcBidMicros })
  → returns adGroupResourceName

// Responsive Search Ad
createResponsiveSearchAd(client, customerId, { adGroupResourceName, finalUrls, headlines[], descriptions[] })
  → headlines: Array<{ text: string, pinnedField?: 'HEADLINE_1' | 'HEADLINE_2' | 'HEADLINE_3' }>
  → descriptions: Array<{ text: string, pinnedField?: 'DESCRIPTION_1' | 'DESCRIPTION_2' }>

// Keywords
addKeywords(client, customerId, { adGroupResourceName, keywords: Array<{ text, matchType }> })
  → matchType: 'BROAD' | 'PHRASE' | 'EXACT'

addNegativeKeywords(client, customerId, { campaignResourceName, keywords: string[] })

// Conversion tracking
createConversionAction(client, customerId, { name, type, category, valueSettings? })
```

All functions are pure API calls. They do NOT get called directly by tools. Everything goes through the approval queue.

---

## 2. Approval Queue

### Types (`src/core/approvals/types.ts`)

```typescript
type ApprovalStatus = 'pending_review' | 'pending_client' | 'approved' | 'rejected' | 'executed' | 'failed'

interface ApprovalRequest {
  id: string                    // uuid
  client: string
  createdAt: string             // ISO
  updatedAt: string
  status: ApprovalStatus
  
  // What
  operation: string             // 'create_campaign' | 'create_ad' | 'pause_campaign' | ...
  platform: string              // 'google_ads' | 'meta' | ... (future)
  customerId: string
  payload: Record<string, unknown>  // the full mutation payload
  
  // Context
  description: string           // human-readable: "Create Search campaign 'NXFLO Launch' with $50/day budget"
  generatedBy: string           // 'campaign_builder' | 'ad_audit' | 'manual'
  sessionId?: string
  
  // Review trail
  reviewedBy?: string           // account manager identifier
  reviewedAt?: string
  reviewNotes?: string
  
  approvedBy?: string           // client identifier
  approvedAt?: string
  
  // Execution
  executedAt?: string
  result?: Record<string, unknown>  // API response (resource names, IDs)
  error?: string
}
```

### Storage (`src/core/approvals/store.ts`)

```
~/.nxflo/clients/{client}/approvals/
├── pending/
│   └── {id}.json
├── approved/
│   └── {id}.json
└── executed/
    └── {id}.json
```

JSON files, 0o600 permissions. Move between directories on status change. Simple, auditable, no database needed.

Functions:
```typescript
submitApproval(client, request)           → saves to pending/
listPending(client)                       → reads pending/ dir
getApproval(client, id)                   → finds in any subdir
reviewApproval(client, id, { approved, notes, reviewedBy })
  → approved: moves status to 'pending_client'
  → rejected: moves status to 'rejected', moves to executed/
clientApprove(client, id, { approvedBy })
  → moves status to 'approved'
executeApproval(client, id)               → calls the actual Google Ads mutate, moves to executed/
rejectApproval(client, id, { reason })    → moves to executed/ with 'rejected' status
```

### Execution flow:

```
Agent produces campaign plan
    ↓
submitApproval() → pending/
    ↓
Account manager reviews in dashboard → reviewApproval(approved=true)
    ↓
status: pending_client
    ↓
Client approves in dashboard → clientApprove()
    ↓
status: approved
    ↓
executeApproval() → calls googleAds mutate functions → status: executed
    ↓
Result stored (resource names, campaign IDs)
```

---

## 3. Tools (Agent-Facing)

New file: `src/core/tools/googleAdsWrite.ts`

These tools create approval requests, NOT direct API calls.

```typescript
// Tool: google_ads_create_campaign
// Input: customerId, name, dailyBudget, channelType, startDate, endDate, headlines[], descriptions[], keywords[], finalUrl
// Action: builds full campaign payload, calls submitApproval()
// Output: "Campaign 'NXFLO Launch' submitted for review (approval ID: abc-123)"

// Tool: google_ads_pause_campaign  
// Input: customerId, campaignId
// Action: submitApproval() with updateCampaignStatus payload
// Output: "Pause request submitted for review"

// Tool: google_ads_add_keywords
// Input: customerId, adGroupId, keywords[]
// Action: submitApproval() with addKeywords payload
// Output: "Keyword additions submitted for review"

// Tool: google_ads_add_negative_keywords
// Input: customerId, campaignId, keywords[]  
// Action: submitApproval()

// Tool: google_ads_update_budget
// Input: customerId, campaignId, newDailyBudget
// Action: submitApproval()
```

All tools are `isReadOnly: false`, `isConcurrencySafe: false`.

---

## 4. Dashboard Routes

Add to `webServer.ts`:

```
GET  /api/approvals              → list pending approvals for workspace
GET  /api/approvals/:id          → get approval detail
POST /api/approvals/:id/review   → account manager approves/rejects (body: { approved, notes })
POST /api/approvals/:id/approve  → client final approval
POST /api/approvals/:id/reject   → reject with reason
POST /api/approvals/:id/execute  → trigger execution (auto-called after client approve, or manual)
```

All routes require workspace auth. Review requires account manager role. Client approve requires client role.

---

## 5. Web UI

Add `ApprovalsPanel` component to `src/apps/web/`:
- List view: pending approvals with operation type, description, created timestamp
- Detail view: full payload preview, generated copy, budget details
- Action buttons: Approve / Reject / Request Changes
- Execution status: pending → reviewed → approved → executed (with result or error)

---

## 6. Implementation Order

1. **Approval queue** (`src/core/approvals/`) — types, store, core logic. No API dependency.
2. **Dashboard routes** — wire approvals into webServer.ts. Test with mock data.
3. **Web UI** — ApprovalsPanel. Can build and test against routes before any Google Ads writes.
4. **Google Ads mutate layer** — extend googleAds.ts. Blocked on developer token approval.
5. **Write tools** — googleAdsWrite.ts. Connect agents to approval queue.
6. **Scope upgrade** — change OAuth scope, handle re-authorization flow.

Steps 1-3 can ship immediately. Steps 4-6 ship when the developer token is approved.

---

## 7. Safety Rails

- **Budget cap**: Max daily budget per approval configurable per workspace (default: $500/day). Reject if exceeded.
- **Mutation rate limit**: Max 10 approved mutations per hour per workspace.
- **Dry run**: Before execution, validate the payload against Google Ads API constraints (headline length, description length, keyword count).
- **Rollback log**: Every executed mutation stores the resource names created. A future `undo` path can pause/remove those resources.
- **No auto-execute**: Nothing runs without two human approvals. Ever.

---

## 8. Architecture Diagram

Signal In (6 platforms) → Agent Pipeline (research → copy → score) → Validation → Approval Queue → Manager Review → Client Approve → Dry Run → Mutate API → Audit Log → resource IDs feed back into read loop.

Rejection at any human gate loops back to agents with notes. Memory compounds across every cycle.

---

## 9. Deep Review: Knowns, Unknowns, and Gaps

### KNOWNS — What we have and it works

| Component | Status | Evidence |
|-----------|--------|----------|
| OAuth flow (Google) | Working | `exchangeGoogleAdsCode()`, tokens stored, refresh works |
| Token storage + refresh | Working | `adPlatformBase.ts` handles expiry, auto-refresh, disk persistence |
| GAQL read queries | Working | 13 read-only Google Ads tools, including a SELECT-only GAQL tool (`src/core/tools/googleAdsReports.ts`) |
| Agent orchestration | Working | 16 agent types, dependency-resolved task queue, concurrent execution |
| Workspace isolation | Working | Per-client dirs, token separation, no cross-contamination |
| Web UI + WebSocket | Working | Real-time streaming, session management, admin panel |
| Brand memory | Working | Persistent across sessions, loaded into system prompt |

### UNKNOWNS — Things we need to figure out

**1. Developer token approval timeline**
- A developer token needs Basic (or Standard) access before it can reach production accounts. Google's review can take days or weeks, and can be denied.
- Mitigation: A test token works immediately on test accounts. Build everything against test accounts first.

**2. Test token limitations**
- Test tokens only work on accounts explicitly listed in the MCC.
- Cannot test against real client production accounts until Basic access is granted.
- Question: Can we create a test Google Ads account under the MCC to develop against? Yes — Google provides this.

**3. Google Ads editorial policy rejections**
- When we create RSAs, Google reviews the ad copy for policy compliance.
- Ads can be APPROVED, APPROVED_LIMITED, DISAPPROVED, or UNDER_REVIEW.
- We don't currently handle the ad review status feedback loop.
- Need: After `createResponsiveSearchAd()`, poll the ad status and surface disapprovals to the client.
- This is a **gap in the current design** — the architecture assumes mutate = done, but Google can reject the ad after creation.

**4. Partial failure in batch mutations**
- Google Ads mutate endpoints accept arrays of operations.
- If we send 5 keyword additions and 2 fail validation, what happens?
- Answer: By default, the entire batch fails (atomic). You can set `partialFailure: true` to allow partial success.
- Decision needed: Do we want atomic (all-or-nothing) or partial? For campaign creation (budget + campaign + ad group + ad + keywords), atomic is safer. For keyword additions, partial is more practical.

**5. MCC structure and `login-customer-id`**
- When the MCC manages client accounts, mutate calls need the `login-customer-id` header set to the MCC ID.
- The read tools take the customer id and the MCC `login-customer-id` as call-time inputs.
- If a client connects their own account directly (not through an MCC), this header isn't needed.
- If they connect through an MCC, it is.
- Need to detect and handle both cases.

**6. Budget interaction with billing**
- We can set a campaign budget via API, but the actual spending depends on the account's billing setup.
- If the account has no payment method, campaigns won't serve regardless of budget.
- If the account has a monthly spend limit, our daily budget could exceed it.
- We can't check billing status via the API (no billing API access in Basic tier).
- Mitigation: Surface a warning — "ensure your Google Ads account has an active payment method."

**7. Conversion tracking setup**
- Creating a ConversionAction via API gives us a tag snippet to install.
- We need to return that snippet to the client and ensure it gets installed on their thank-you page.
- Our existing `deployTrackingTool` generates GTM/GA4 snippets — need to extend it for Google Ads conversion tags.
- Gap: No verification that the conversion tag is actually firing.

**8. Scope upgrade flow**
- Existing Google Ads connections used `adwords.readonly` scope.
- Changing to `adwords` requires users to re-authorize.
- Need: Detect old scope tokens, surface "reconnect for write access" prompt.
- How to detect: Store the scope in the token record's `extra` field at connect time. Check on status.
- Currently `extra` field exists in `AdTokenRecord` but we don't save the scope.

### THINGS WE DON'T KNOW WE DON'T KNOW

These are the ones that bite you in production:

**1. Google Ads API rate limits for mutate operations**
- Read operations: 15,000 requests/day (Basic access).
- Mutate operations: Same daily limit, BUT Google can throttle or reject if they detect patterns they don't like.
- We don't know what "patterns they don't like" means until we hit it.
- Watch for: 429 responses, RESOURCE_EXHAUSTED errors, account-level throttling.

**2. Ad strength requirements**
- Google Ads scores RSAs on "Ad Strength" (POOR, AVERAGE, GOOD, EXCELLENT).
- POOR ads may not serve or serve with reduced frequency.
- Our copywriter agents generate headlines and descriptions, but we have no feedback loop for ad strength.
- Need: After creation, read back the ad strength score and surface it. If POOR, suggest improvements.

**3. Smart Bidding complications**
- If client accounts use Smart Bidding strategies (Target CPA, Target ROAS, Maximize Conversions), our manual CPC bid settings on ad groups may be ignored.
- The current design assumes `cpcBidMicros` on ad group creation — this only works with Manual CPC.
- Need: Read the campaign bidding strategy before creating ad groups. Adjust payload accordingly.

**4. Performance Max campaigns**
- PMax campaigns have a completely different structure — no traditional ad groups, keywords, or text ads.
- They use Asset Groups with images, videos, headlines, descriptions, and audience signals.
- Our write architecture assumes Search campaigns (traditional structure).
- Decision: Do we support PMax in v1? Probably not — it's a different beast. But clients will ask.

**5. Concurrent modification conflicts**
- If two agents produce campaigns for the same client simultaneously, both hit the approval queue.
- If both get approved, both create campaigns — potentially duplicating effort.
- Partial mitigation: The approval queue is serial (manager reviews one at a time).
- Real mitigation: Add a "campaign name uniqueness check" before execution.

**6. Google Ads API versioning**
- We are on v25 (`API_BASE = 'https://googleads.googleapis.com/v25'`).
- Google deprecates API versions on a ~12 month cycle.
- Need: Monitor deprecation notices. Currently no alerting for this.

**7. What happens when Google disapproves an ad AFTER it was running**
- Google can retroactively disapprove ads during periodic reviews.
- The ad stops serving with no notification through the API (only email to the account owner).
- We have no mechanism to detect this and alert the client through NXFLO.
- Future: Periodic health check that reads ad statuses and surfaces disapprovals.

---

## 10. Guardrails — Complete List

### Pre-submission (Agent → Queue)
- [ ] Headline character limit: ≤ 30 chars each, 3-15 headlines required
- [ ] Description character limit: ≤ 90 chars each, 2-4 descriptions required
- [ ] Final URL must be valid HTTPS
- [ ] Daily budget must be > $0 and ≤ workspace cap
- [ ] Keyword count: ≤ 20,000 per ad group (Google limit)
- [ ] Negative keyword count: ≤ 10,000 per campaign (Google limit)
- [ ] Campaign name: non-empty, ≤ 255 chars
- [ ] Start date must be today or future
- [ ] Match type must be BROAD, PHRASE, or EXACT
- [ ] No duplicate keywords in same ad group

### Pre-execution (Queue → API)
- [ ] Approval must have both `reviewedBy` and `approvedBy` set
- [ ] Approval must not be older than 7 days (stale check)
- [ ] Daily mutation count ≤ 10 per workspace
- [ ] Dry run validation: send payload to Google with `validateOnly: true`
- [ ] Customer ID must still be accessible (re-check connection)
- [ ] Token must still be valid (not revoked)

### Post-execution (API → Storage)
- [ ] Store all returned resource names (campaign ID, ad group ID, ad ID, keyword IDs)
- [ ] Store the exact API request + response for audit
- [ ] Update approval status to 'executed' with timestamp
- [ ] On failure: store error, set status to 'failed', do NOT retry automatically
- [ ] Invalidate read cache for affected customer ID (force fresh data on next read)

### Account-level limits
- [ ] Max daily budget across all active campaigns: configurable per workspace
- [ ] Max campaigns per approval batch: 1 (no multi-campaign atomic creates in v1)
- [ ] Max ads per ad group per approval: 3 (keep it reviewable)
- [ ] No campaign deletion via API — only pause (deletion is irreversible)

---

## 11. Decisions — Resolved

### D1. Atomic vs partial failure for keyword batches
**Decision:** Atomic for campaign creation (budget + campaign + ad group + ad + keywords as one unit). Partial for standalone keyword/negative keyword additions.
**Implementation:** Campaign creation uses a single `googleAds:mutate` call with `responseContentType: 'MUTABLE_RESOURCE'` to get back resource names in order. Keyword tools set `partialFailure: true` and surface per-keyword success/failure to the approval result.

### D2. Auto-execute after client approval
**Decision:** Auto-execute. Two-human gate is the safety layer. A third click adds friction without safety.
**Implementation:** `clientApprove()` calls `executeApproval()` synchronously. If execution fails, status goes to `failed` with the error — client sees it immediately. No silent failures.

### D3. Performance Max campaigns
**Decision:** Not in v1. Search campaigns only. PMax requires Asset Groups, images, videos, audience signals — different structure entirely.
**Implementation:** `channelType` field on `google_ads_create_campaign` tool is validated to `SEARCH` only. Agent system prompt explicitly states "Search campaigns only — Performance Max not yet supported."

### D4. Ad disapproval monitoring
**Decision:** Ship a health check in v1. Runs every 6 hours per connected account.
**Implementation:** New function `checkAdStatuses(client, customerId)` queries:
```
SELECT ad_group_ad.status, ad_group_ad.policy_summary.approval_status,
       ad_group_ad.policy_summary.policy_topic_entries,
       ad_group_ad.ad.responsive_search_ad.headlines,
       campaign.name, ad_group.name
FROM ad_group_ad
WHERE ad_group_ad.policy_summary.approval_status IN ('DISAPPROVED', 'AREA_OF_INTEREST_ONLY')
  AND campaign.status != 'REMOVED'
```
Results stored in `~/.nxflo/clients/{client}/alerts/ad_disapprovals.json`. Surfaced in dashboard as a notification badge. WebSocket push to connected clients.

### D5. Approval expiry
**Decision:** 7 days. Expired approvals marked `expired`, moved to `executed/` dir.
**Implementation:** `executeApproval()` checks `createdAt` age before calling API. Stale check also runs on `listPending()` — auto-expires old ones on read.

---

## 12. Unknown Mitigations — Integrated

### U1. Developer token timeline
**Mitigation built in:** All write tools work against the approval queue regardless of token status. Build + test approval flow → UI → validation using mock execution. Swap in real `googleAdsRequest()` calls when token arrives. Zero code changes needed at that point.

### U2. Test token limitations
**Mitigation built in:** Add `GOOGLE_ADS_TEST_ACCOUNT` env var. When set, all mutate calls target this account. Remove env var for production. Document in onboarding flow.

### U3. Editorial rejections post-creation
**Mitigation built in:** (See D4 above.) Additionally, after every `createResponsiveSearchAd()` execution, immediately query the created ad's `policy_summary.approval_status`. If `DISAPPROVED` or `UNDER_REVIEW`, attach the status to the approval result. Client sees "Ad created — pending Google review" or "Ad created — DISAPPROVED: [policy topic]" in the execution result.

### U4. Partial failure handling
**Mitigation built in:** (See D1 above.) Campaign creation is atomic — if any part fails, nothing is created. No orphaned budgets or ad groups. Keyword additions are partial — per-keyword results returned.

### U5. MCC vs direct account detection
**Mitigation built in:** On `exchangeGoogleAdsCode()`, after connecting, call `listAccessibleCustomers()`. If the connected account IS a manager account (check `customer.manager = true` via GAQL), store the MCC ID in the token record's `extra.mccId` field. All subsequent mutate calls for sub-accounts use this as `login-customer-id`. If direct account (not manager), no header needed.

Detection query added to connection flow:
```
SELECT customer.id, customer.manager FROM customer LIMIT 1
```

### U6. Budget vs billing gap
**Mitigation built in:** Pre-execution validation adds a warning (not a blocker) to the approval request: "Ensure this Google Ads account has an active payment method. NXFLO cannot verify billing status." Displayed in the approval detail view. Account manager confirms during review.

### U7. Conversion tag verification
**Mitigation built in:** After `createConversionAction()`, return the tag snippet AND create a follow-up alert in `~/.nxflo/clients/{client}/alerts/pending_tags.json`. Dashboard shows "Conversion tag pending installation" until the client confirms it's live. Future v2: automated tag verification via Google Tag Manager API.

### U8. Scope upgrade detection
**Mitigation built in:** On `exchangeGoogleAdsCode()`, save `extra.scopes` with the granted scope string. `getGoogleAdsConnectionStatus()` returns `scopeLevel: 'readonly' | 'full'` based on stored scope. UI shows "Reconnect for write access" when `scopeLevel === 'readonly'` and user attempts a write operation.

---

## 13. Blind Spot Mitigations — Integrated

### B1. Undocumented mutate rate limits
**Mitigation:** All mutate calls go through a per-workspace rate limiter: max 10 mutations/hour, max 100/day. Exponential backoff on 429 responses (2s, 4s, 8s, 16s, max 60s). Log every 429 with timestamp + operation for pattern analysis. If 3 consecutive 429s, pause all mutations for that workspace and alert the account manager.

### B2. Ad Strength feedback loop
**Mitigation:** After ad creation, query:
```
SELECT ad_group_ad.ad.responsive_search_ad.ad_strength
FROM ad_group_ad
WHERE ad_group_ad.ad.id = '{adId}'
```
Attach to execution result. If `POOR`, generate an automatic follow-up recommendation via the analyst agent: "Ad strength is POOR — consider adding more distinct headlines and a clearer call to action." Surfaced in dashboard.

### B3. Smart Bidding conflicts
**Mitigation:** Before creating an ad group, read the campaign's bidding strategy:
```
SELECT campaign.bidding_strategy_type FROM campaign WHERE campaign.id = '{campaignId}'
```
If strategy is `TARGET_CPA`, `TARGET_ROAS`, `MAXIMIZE_CONVERSIONS`, or `MAXIMIZE_CONVERSION_VALUE`, skip the `cpcBidMicros` field on ad group creation (Google ignores it for Smart Bidding and may error). Log the bidding strategy in the approval payload so the reviewer sees it.

For new campaign creation: default to `MANUAL_CPC` with `enhanced_cpc: true`. Account manager can override to Smart Bidding in the approval review.

### B4. PMax deflection
**Mitigation:** (See D3.) Agent system prompt includes: "If the client asks for Performance Max campaigns, respond that NXFLO currently supports Search campaigns with plans to add PMax in a future release. Offer to build a Search campaign as an alternative."

### B5. Concurrent modification / duplicate campaigns
**Mitigation:** Before `executeApproval()`, query existing campaigns:
```
SELECT campaign.name FROM campaign WHERE campaign.status != 'REMOVED'
```
If a campaign with the same name already exists, fail execution with: "Campaign '{name}' already exists. Rename or pause the existing campaign first." Store the conflict in the approval error field.

Additionally: approval queue enforces single-execution lock per workspace. Only one approval can be in `executing` state at a time. Others queue behind it.

### B6. API version deprecation
**Mitigation:** `API_BASE` version extracted to a constant: `const API_VERSION = 'v25'`. Add a startup check that logs the current API version. When Google sends deprecation emails (to the API contact email), update the constant. Future v2: automated version check against Google's discovery document.

### B7. Retroactive ad disapprovals
**Mitigation:** (See D4.) The 6-hour health check catches retroactive disapprovals. Additionally, store the last-known ad status per ad in `~/.nxflo/clients/{client}/integrations/google_ads_ad_statuses.json`. On each health check, diff against previous statuses. New disapprovals trigger an alert with the specific policy violation.
