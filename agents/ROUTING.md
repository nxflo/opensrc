# NXFLO Agent Routing Guide

Complete routing table: what the user says → what runs → what tools fire.

---

## Direct Tool Calls (no agent needed)

These are single-turn operations. Zero orchestration overhead.

### Brand Memory
| Command | Tool | Example |
|---------|------|---------|
| "save brand voice" | `save_brand_voice` | "save brand voice: luxury meets warmth..." |
| "get brand voice" | `get_brand_voice` | "what's the brand voice?" |
| "add a persona" | `save_persona` | "add persona: Sarah, 38, homeowner..." |
| "list personas" | `get_personas` | "show me the personas" |
| "add an offer" | `save_offer` | "add offer: spring tune-up $89" |
| "add a competitor" | `save_competitor` | "add competitor: Geek Squad..." |
| "save this to library" | `save_campaign` | "save this email sequence" |
| "list saved campaigns" | `list_campaigns` | "what's in my library?" |

### Platform Status (quick checks)
| Command | Tool | Example |
|---------|------|---------|
| "is Meta connected?" | `meta_ads_status` | "check Meta connection" |
| "is Google Ads connected?" | `google_ads_status` | "Google Ads status" |
| "TikTok status" | `tiktok_ads_status` | — |
| "LinkedIn status" | `linkedin_ads_status` | — |
| "Pinterest status" | `pinterest_ads_status` | — |
| "Snapchat status" | `snapchat_ads_status` | — |
| "what's connected?" | All 6 status tools | "show all integrations" |
| "GA4 status" | `ga4_status` | "is GA4 configured?" |
| "CAPI status" | `capi_status` | "is Meta CAPI set up?" |
| "list GTM tags" | `gtm_list_tags` | "what tags are in GTM?" |
| "list webhooks" | `webhook_list` | "show my webhooks" |

### Google Workspace (quick ops)
| Command | Tool | Example |
|---------|------|---------|
| "create calendar event" | `google_calendar_create_event` | "schedule a meeting Tuesday 2pm" |
| "what's on my calendar?" | `google_calendar_list_events` | "show this week's events" |
| "am I free Thursday?" | `google_calendar_freebusy` | — |
| "list my files" | `google_drive_list_files` | — |
| "create a doc" | `google_drive_create_file` | — |
| "list emails" | `google_gmail_list_messages` | "show recent emails" |
| "send email" | `google_gmail_send_message` | "email tony@..." |
| "read spreadsheet" | `google_sheets_read_values` | "pull data from sheet X" |
| "write to spreadsheet" | `google_sheets_write_values` | "update the budget sheet" |

### Webhooks
| Command | Tool | Example |
|---------|------|---------|
| "create webhook" | `webhook_create` | "create outbound webhook to zapier" |
| "fire webhook" | `webhook_fire` | "fire the lead notification webhook" |
| "send POST to URL" | `webhook_send` | "POST this payload to https://..." |
| "delete webhook" | `webhook_delete` | "remove webhook X" |

### Tracking Events
| Command | Tool | Example |
|---------|------|---------|
| "send GA4 event" | `ga4_send_event` | "fire a purchase event for $149" |
| "test GA4" | `ga4_test` | "test GA4 configuration" |
| "send CAPI event" | `capi_send_event` | "fire a Lead event to Meta" |
| "test CAPI" | `capi_test` | "test Meta CAPI" |

---

## Single Agent (focused task, one specialist)

### → Researcher (read-only, 5 turns)
| When user says | What happens |
|---------------|-------------|
| "pull my ad data" | Queries connected platforms for performance metrics |
| "what's my CTR on Meta?" | Pulls meta_campaign_insights |
| "show keyword performance" | Pulls `google_ads_keyword_insights` (researcher carries the `google_ads_*` read set since the Phase 3 read-diagnostics landing, `src/core/tools/googleAdsReports.ts`); for the named diagnostics prefer the skill-first table below |
| "get me an intelligence brief" | Full brand + platform + tracking scan |
| "what data do we have?" | Scans all sources, reports what exists and what's missing |
| "check all platforms" | Status + top metrics from every connected platform |

### → Copywriter (production, 5 turns)
| When user says | What happens |
|---------------|-------------|
| "write Facebook ads" | 3+ variations, 125 char primary, 27 char headline |
| "write Google ads" | 15 headlines (30 char) + 4 descriptions (90 char) via `google_ads_copy` |
| "write an email sequence" | 3-email flow via `generate_email_sequence` |
| "write SMS campaign" | 160-char messages via `sms_campaign` |
| "create content calendar" | Weekly schedule via `generate_content_calendar` |
| "write landing page copy" | Above-fold + full page flow |
| "rewrite this copy" | Takes input, rewrites in brand voice |
| "make this more urgent" | Iteration on existing copy |
| "give me 5 headline options" | Variations with different angles |

### → Analyst (review, 5 turns)
| When user says | What happens |
|---------------|-------------|
| "score this copy" | Brand voice + CTA + compliance + persona scoring |
| "review these ads" | Full quality review with PASS/REVISE/FAIL |
| "is this on-brand?" | Brand voice compliance check |
| "check compliance" | Industry-specific compliance scan |
| "why are my ads underperforming?" | Performance audit with bottleneck diagnosis |

### → Google Ads Diagnostics (skill-first: corpus skill → specialist, read-only)
Each `skills-corpus/gads-*` and `auction-share-analyzer` skill declares a read-only `tools:` grant in its frontmatter; `bun run skills:validate` cross-checks every name against the live `ToolRegistry` and asserts `isReadOnly`. Route: `skill` tool (`name: '<skill>'`) to load the procedure + grants, then dispatch the specialist via `agent`. No `confirmedWrite` — these are reads. Any resulting mutation (negatives, bids, budgets) is a separate `gads-programmatic-ops` staged write (`--dry-run/--apply/--verify`) behind `consult_oracle`.

| When user says | Skill | Specialist | Tools fired |
|---------------|-------|-----------|-------------|
| "audit our search terms" / "wasted spend" / "negative keywords" | `gads-search-terms-audit` | `media_buyer` (`analyst` for diagnosis-only) | `google_ads_search_terms_report`, `google_ads_gaql_query`, `google_ads_list_campaigns` |
| "why did impressions/spend drop" / "is the campaign serving" / "budget-capped?" | `gads-bidding-diagnostics` | `media_buyer` | `google_ads_bidding_status`, `google_ads_impression_share`, `google_ads_budget_pacing`, `google_ads_change_history`, `google_ads_list_campaigns` |
| "are the conversions real" / "is call tracking working" | `gads-conversion-truth` | `analyst` | `google_ads_conversion_actions`, `google_ads_gaql_query`, `google_ads_campaign_insights` |
| "who are we losing auctions to" / "impression share" / "auction insights" | `auction-share-analyzer` | `analyst` | `google_ads_impression_share`, `google_ads_search_terms_report`, `google_ads_campaign_insights` |
| "is there demand for X in <city>" / "keyword volume before we build" | `gads-demand-recon` | `researcher` | `google_ads_gaql_query`, `google_ads_keyword_insights`, `google_ads_list_campaigns` (keyword-planner endpoints are not exposed as platform tools yet) |
| "write/run a Google Ads API script" / "GAQL query" | `gads-programmatic-ops` | `media_buyer` | `google_ads_gaql_query`, `google_ads_change_history`, `google_ads_list_accounts` — reads only; writes stay in the staged-write protocol |

### → Ops Engineer (specialist, 5 turns) — owns tracking deployment
| When user says | What happens |
|---------------|-------------|
| "set up GTM" / "create GTM tags" | `gtm_create_tag` / `gtm_create_ga4_tag` / `gtm_create_meta_pixel_tag` / `gtm_create_google_ads_conversion_tag` + `gtm_publish` |
| "add GA4 tag to GTM" | `gtm_create_ga4_tag` |
| "add Meta pixel to GTM" | `gtm_create_meta_pixel_tag` |
| "add Google Ads conversion tag" | `gtm_create_google_ads_conversion_tag` |
| "create a custom trigger" | `gtm_create_trigger` with specified conditions |
| "publish GTM" | `gtm_publish` |
| "how many tags do I have?" | `gtm_list_tags` + `gtm_list_triggers` + `gtm_list_variables` |
| "check GA4 / CAPI status" | `ga4_status` / `capi_status` |

### → Integrations Manager (specialist, 8 turns) — **LIVE**
| When user says | What happens |
|---------------|-------------|
| "run integration audit" / "what's not connected?" | Checks all 6 ad platforms + Workspace + tracking + webhooks; reports connected vs disconnected with setup instructions |
| "list ad accounts" | `*_list_ad_accounts` across Meta / Google Ads / TikTok / LinkedIn / Pinterest / Snapchat |
| "set up webhooks for Zapier" | `webhook_create` for outbound |
| "give me a DNS connect plan" | `dns_connect_links` + `dns_setup_plan` |
| "how do I connect TikTok?" | OAuth instructions for the platform |

### → Workspace Ops (specialist, 6 turns) — **LIVE**
| When user says | What happens |
|---------------|-------------|
| "schedule campaign launch" / "block my calendar" | `google_calendar_create_event` (after `google_calendar_freebusy` check) |
| "email the client results" | `google_gmail_send_message` |
| "create a project doc" | `google_drive_create_file` |
| "update the lead sheet" | `google_sheets_write_values` |
| "fire webhook" / "notify Slack when lead comes in" | `webhook_create` / `webhook_fire` / `webhook_send` |

### → Tracking Engineer — **Deferred (planned, not yet shipped)**
A markdown config exists at `agents/configs/tracking-engineer.md` listing 28 tools, but ~22 of those (`gtm_configure`, `ga4_configure`, `capi_configure`, `deploy_tracking`, `ga4_send_event`, `ga4_test`, `ga4_disconnect`, `capi_send_event`, `capi_test`, `capi_disconnect`, etc.) are not implemented in `src/core/tools/`. Until those build, **route tracking work to `ops_engineer`** (above), which has the actual GTM / GA4 / CAPI surface that exists today.

### → Data Pipeline — **Deferred (planned, not yet shipped)**
A markdown config exists at `agents/configs/data-pipeline.md` listing 21 tools. 19 of 21 are implemented; missing: `get_ad_performance`, `save_ad_performance` persistence layer. Until those land, **route data-pull work to `researcher`** (read-only platform insights are already there) and use `workspace_ops` for export-to-Sheets / email steps as a two-agent pipeline.

### → Social Manager (specialist) — **Draft-only**
Owns brand-voice analysis + campaign drafting for social. Platform publish/schedule tools (Instagram, TikTok, LinkedIn, X) are deferred — registry gap, not allowlist gap. Inline comment in `src/core/agents/builtin/socialManager.ts` confirms. Until platform-side publish tools ship, social posts must be drafted in chat and posted manually by the user.

---

## Two-Agent Pipeline (task requires handoff)

### Researcher → Analyst (audit flow)
| When user says | What runs |
|---------------|----------|
| "audit my Meta ads" | researcher pulls data → analyst diagnoses + recommends |
| "audit Google Ads performance" | researcher pulls campaign data → analyst scores. For the specific diagnostics (search terms, delivery, conversion truth, auction share) prefer the skill-first Google Ads Diagnostics routes above — the skill carries the read-only tool grant, and researcher/analyst/media_buyer all carry the `google_ads_*` read set directly |
| "what should I change this week?" | researcher pulls all platform data → analyst prioritizes fixes |
| "monthly performance review" | researcher collects → analyst produces full audit report |

### Researcher → Copywriter (informed production)
| When user says | What runs |
|---------------|----------|
| "write ads based on what's working" | researcher pulls top performers → copywriter produces variations |
| "refresh my best ads" | researcher identifies winners → copywriter creates new angles |

### Copywriter → Analyst (produce + review)
| When user says | What runs |
|---------------|----------|
| "write and review Facebook ads" | copywriter produces → analyst scores → revise if needed |
| "A/B test my headlines" | copywriter generates variants → analyst scores and ranks |

---

## Full Team Orchestration (complex multi-step)

### Campaign Build (skill: campaignBuilder)
| When user says | What runs |
|---------------|----------|
| "build a campaign" | research → brief → ads + emails + google (parallel) → review |
| "create a full campaign for [offer]" | Same — specify offer, channels, audience |
| "launch campaign for spring special" | Same — with seasonal context |
| "I need everything for this promotion" | Same — produces all channel assets |

**Agents:** researcher (1) → general (1) → copywriter (3 parallel) → analyst (1)
**Max concurrency:** 3 | **Timeout:** 5 min | **API calls:** 50 max

### Ad Audit (skill: adAudit)
| When user says | What runs |
|---------------|----------|
| "full ad audit" | researcher pulls → analyst diagnoses bottlenecks + recommendations |
| "audit everything for March" | Same with date range |
| "why is my ROAS dropping?" | Same — focused on ROAS metrics |

### A/B Test (skill: abTest)
| When user says | What runs |
|---------------|----------|
| "A/B test my email subject" | copywriter generates N variants → analyst scores |
| "test 4 headline variations" | Same — isolates one variable per test |
| "split test this ad" | Same — with recommended run order |

### Brand Onboard (skill: brandOnboard)
| When user says | What runs |
|---------------|----------|
| "onboard my brand" | Parse notes → extract voice/audience/offers → save all |
| "set up brand from scratch" | Guided intake → structured artifacts |
| "here are my brand notes: [paste]" | Same — from provided context |

**Optional:** adds launch bundle (brief + calendar + Google ads + 3 emails)

### SEO Index (skill: seoIndex)
| When user says | What runs |
|---------------|----------|
| "index my website" | Update sitemap → submit to Google Search Console |
| "submit these pages to Google" | Same — with specific URLs |

---

## Decision Flowchart

```
User request arrives
│
├─ Is it a single data point or status check?
│  YES → Direct tool call (zero overhead)
│
├─ Is it a focused task (write, score, pull, configure)?
│  YES → Single agent (matched by task type)
│
├─ Does it need data THEN action?
│  YES → Two-agent pipeline (researcher → specialist)
│
├─ Is it a complete deliverable (campaign, audit, onboard)?
│  YES → Full team via skill (orchestrator routes)
│
└─ Unclear?
   → Default to general agent with full tool access
```

## Token Efficiency Rules

1. **Never spawn an agent for a tool call** — `save_brand_voice` doesn't need a researcher
2. **Never re-research** — if intelligence brief exists in context, skip researcher
3. **Cache brand context** — read once per session, not per agent invocation
4. **Parallelize channels** — 3 copywriters running simultaneously, not sequentially
5. **Skip analyst for drafts** — only score final client-facing deliverables
6. **Batch tool calls** — `executeToolBatch` runs up to 10 concurrent-safe tools at once
7. **Check status before querying** — don't call `meta_campaign_insights` if Meta isn't connected
8. **Use the smallest agent** — researcher (5 turns) over general (unlimited) when read-only
