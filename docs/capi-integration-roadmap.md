# Conversions API (CAPI) Integration Roadmap

Status: plan. What exists in code today:

- Meta Conversions API sender: `src/core/integrations/capi/meta.ts` (uses `facebook-nodejs-business-sdk`; hashes PII with SHA-256 and logs each send to `nxflo_capi_events` when Postgres is enabled).
- GA4 Measurement Protocol sender: `src/core/integrations/capi/ga4.ts`.
- Tools: `capi_configure`, `capi_status`, `capi_send_event`, `capi_test`, `capi_disconnect`, and the matching `ga4_*` tools (`src/core/tools/capi.ts`, `src/core/tools/ga4.ts`).
- Website leads and landing-page views fire Meta CAPI events when the workspace has it configured (see [tracking-architecture.md](tracking-architecture.md)).

Not built yet: Google Enhanced Conversions, TikTok and the other platforms, the `capi` skill, and the webhook-to-CAPI bridge. Webhook-triggered workflows cannot run external writes (D-032 in [DECISIONS.md](DECISIONS.md)), so that bridge needs its own design.

## Overview

Server-side conversion tracking via Meta Conversions API (and eventually Google, TikTok, etc.). NXFLO sends conversion events directly from the server — no browser pixel dependency, no ad blockers, no cookie death.

This becomes a skill: `capi` — the agent can fire conversion events, map customer data, and manage event pipelines.

## Meta CAPI Event Schema

```json
{
  "data": [
    {
      "event_name": "Purchase",
      "event_time": 1775759630,
      "action_source": "website",
      "user_data": {
        "em": ["<sha256 hashed email>"],
        "ph": ["<sha256 hashed phone>"],
        "fbc": "<click ID from _fbc cookie>",
        "fbp": "<browser ID from _fbp cookie>",
        "client_ip_address": "<user IP>",
        "client_user_agent": "<user agent>",
        "external_id": ["<your customer ID>"]
      },
      "attribution_data": {
        "attribution_share": "0.3"
      },
      "custom_data": {
        "currency": "USD",
        "value": "142.52",
        "content_type": "product",
        "content_ids": ["SKU123"],
        "order_id": "ORD-456"
      },
      "original_event_data": {
        "event_name": "Purchase",
        "event_time": 1775759630
      }
    }
  ]
}
```

## Supported Event Types

| Event | When to fire | Required custom_data |
|-------|-------------|---------------------|
| `Purchase` | Checkout complete | currency, value |
| `Lead` | Form submission, demo request | - |
| `CompleteRegistration` | Account creation | - |
| `InitiateCheckout` | Checkout started | currency, value |
| `AddToCart` | Item added to cart | currency, value, content_ids |
| `ViewContent` | Key page viewed | content_name, content_category |
| `Contact` | Phone call, email click | - |
| `Schedule` | Appointment booked | - |
| `SubmitApplication` | Application form submitted | - |

## Architecture

### Planned files

```text
src/core/integrations/capi/
├── types.ts          ← CAPIEvent, CAPIUserData, CAPIConfig
├── meta.ts           ← Meta Conversions API sender
├── google.ts         ← Google Ads Enhanced Conversions (future)
├── tiktok.ts         ← TikTok Events API (future)
└── index.ts          ← unified send() that routes to platform

src/core/skills/builtin/capi.ts  ← skill definition
src/core/tools/capi.ts           ← tool definitions
```

### Meta CAPI endpoint

```text
POST https://graph.facebook.com/v21.0/{pixel_id}/events
?access_token={server_access_token}

Body: { "data": [...events], "test_event_code": "TEST12345" }
```

### Required credentials per workspace

Stored as the workspace's `meta_capi` integration token (Postgres `nxflo_integration_tokens`, or `$NXFLO_HOME/clients/{client}/integrations/meta_capi.json` in filesystem mode):

```json
{
  "pixelId": "123456789",
  "accessToken": "<server-side token from Events Manager>",
  "testEventCode": "TEST12345",
  "connectedAt": "2026-04-09T...",
  "updatedAt": "2026-04-09T..."
}
```

### Tools

```typescript
// Tool: capi_send_event
// Sends a conversion event to the configured platform(s)
// Input: {
//   platform: 'meta' | 'google' | 'tiktok',
//   eventName: 'Purchase' | 'Lead' | 'CompleteRegistration' | ...,
//   email?: string,        // plain text — hashed before sending
//   phone?: string,        // plain text — hashed before sending
//   value?: number,
//   currency?: string,
//   customData?: Record<string, unknown>
// }
// The tool hashes PII (email, phone) with SHA256 before sending
// Never stores plain text PII

// Tool: capi_configure
// Set up CAPI credentials for a workspace
// Input: { platform, pixelId, accessToken, testEventCode? }

// Tool: capi_test
// Send a test event using the test_event_code
// Verifies the pipeline works end-to-end

// Tool: capi_status
// Check which platforms have CAPI configured and last event timestamp
```

### Skill: `capi`

```typescript
// Skill triggers when user says:
// "fire a purchase event", "track this conversion", 
// "send a lead event to Meta", "set up server-side tracking"

// The skill:
// 1. Checks which CAPI platforms are configured
// 2. Collects event details from the user
// 3. Hashes PII
// 4. Sends via capi_send_event tool
// 5. Confirms delivery with event ID from platform response
```

## User data hashing

Meta requires PII to be SHA256 hashed before sending — **unless** you use the Meta Business SDK, which hashes automatically.

`facebook-nodejs-business-sdk` is already in `package.json`. Use it. Pass plain text email/phone to the SDK and it handles normalization + hashing internally. No manual crypto needed.

```typescript
import { EventRequest, UserData, ServerEvent, CustomData } from 'facebook-nodejs-business-sdk'

// SDK handles: trim, lowercase, SHA256 for em/ph/fn/ln etc.
const userData = new UserData()
  .setEmail('jane@example.com')    // SDK hashes this
  .setPhone('15555550123')         // SDK hashes this
  .setClientIpAddress('1.2.3.4')   // sent plain
  .setClientUserAgent('Mozilla/5.0...')  // sent plain
```

For non-Meta platforms (Google, TikTok) that don't have an SDK with auto-hashing, we'll hash manually at that point.

## Event deduplication

Meta deduplicates events using `event_id`. If both pixel (browser) and CAPI (server) fire the same event, set the same `event_id` on both so Meta deduplicates.

```json
{
  "event_name": "Purchase",
  "event_id": "order_ORD-456_1775759630",
  "event_time": 1775759630
}
```

Pattern: `{event_name}_{unique_id}_{timestamp}`

## Webhook integration

NXFLO already has webhooks. A natural flow:

1. Client's website fires a webhook to NXFLO on purchase/lead/signup
2. NXFLO webhook handler receives the event
3. Handler calls `capi_send_event` to forward to Meta/Google/TikTok
4. Event logged in workspace audit trail

This means the client doesn't need to implement CAPI themselves — they just send a webhook to NXFLO and we handle the rest.

## Multi-platform CAPI (future)

| Platform | API | Status |
|----------|-----|--------|
| Meta | Conversions API v21.0 | Phase 1 |
| Google | Enhanced Conversions for Web | Phase 2 |
| TikTok | Events API v2 | Phase 3 |
| Snapchat | Conversions API | Phase 4 |
| Pinterest | Conversions API | Phase 4 |
| LinkedIn | Conversions API | Phase 4 |

## Implementation order

1. **Meta CAPI tools** — `capi_configure`, `capi_send_event`, `capi_test`, `capi_status`
2. **PII hashing utility** — SHA256 normalization for email, phone
3. **Webhook → CAPI bridge** — receive webhook, forward as conversion event
4. **CAPI skill** — agent-triggered conversion tracking
5. **Google Enhanced Conversions** — same pattern, different API
6. **Dashboard** — conversion events log visible in workspace

## Security

- Server access tokens stored in workspace integrations dir (0o600 permissions)
- PII is NEVER stored — hashed in memory, sent, discarded
- Test event codes used during setup, removed for production
- All CAPI calls logged in audit trail (event name, timestamp, response status — NOT the PII)
- Planned: a per-workspace send cap (not implemented yet)
