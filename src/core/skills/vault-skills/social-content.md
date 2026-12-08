---
type: skill
skill_id: social-content
description: Generate AEO/SEO-optimized social posts (Q&A hooks, citable facts, search-intent hashtags) from your brand voice.
whenToUse: Use to produce a batch of platform-ready social posts that both classic search and AI answer engines can extract and cite. Good for a month of content in one pass.
context: inline
status: live
updated: 2026-05-28
tags:
  - nxflo
  - skill
  - social
  - content
  - aeo
  - seo
---

# Social Content

Generate AEO/SEO-optimized social posts in this workspace's brand voice. Every post is written completely — never truncated or summarized.

## Procedure

1. **Read the brand first.** Pull brand voice, offers, personas, and service area from workspace memory (`get_brand_voice`, `get_offers`, `get_personas`). Match the tone and use real services/pricing/credentials from memory — never invent them.
2. **Scope.** Confirm platform (default Facebook or LinkedIn), number of days, and posts-per-day from the user's request.
3. **Apply AEO/SEO rules to EVERY post:**
   - **Q&A format (≥30% of posts):** open with a real search query, then a direct factual answer in the first 1–2 sentences that an AI search engine can extract and cite.
   - **Citable fact sentence:** every post has at least one sentence that reads like a quotable factual answer.
   - **Search-intent hashtags (5–8):** terms people actually search, not just branded tags.
   - **Location keywords:** rotate naturally if the brand is local/service-area based.
   - **Structured stat blocks:** scannable credentials/specs where relevant.
4. **Content mix (per ~60 posts):** ~18 Q&A, ~9 educational-series (thread 1–2 series, parts spaced 3–4 days apart, labeled "Series | Part X of N"), ~10 service/feature spotlights, ~8 social-proof scenarios, ~6 engagement/polls, ~5 standalone tips, ~5 direct CTA.
5. **Format each post:** `**Day X — Mon DD (Post N — Type)**`, full body, blank line, hashtags, `---` separator.
6. **Write every post in full.** If asked, save the set via `save_campaign`.

## Failure modes

- Truncating, summarizing, or skipping posts — write each one completely.
- Fabricating stats, prices, or credentials not in brand memory.
- Generic hashtags with no search intent; posts with no citable fact sentence.

## Learnings Hook

On completion, note platform, date range, and total post count so the content calendar stays in sync.
