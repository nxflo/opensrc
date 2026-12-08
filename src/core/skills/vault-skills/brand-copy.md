---
type: skill
skill_id: brand-copy
description: Generate platform-ready brand copy (LinkedIn, Google Business, Facebook, X, Instagram) from your saved brand voice, with character counts.
whenToUse: Use when setting up or refreshing a brand's profile/page copy on a platform and you want fill-ready text in the brand's actual voice — not generic marketing speak.
context: inline
status: live
updated: 2026-05-28
tags:
  - nxflo
  - skill
  - copy
  - brand
  - profile
---

# Brand Copy

Generate platform-specific brand copy that matches this workspace's real voice and positioning. Output is fill-ready: every field with its character limit and the actual content to paste.

## Procedure

1. **Read the brand first.** Pull the workspace's saved brand voice, offers, and positioning from memory (`get_brand_voice`, `get_offers`, brand context). Use the brand's ACTUAL language — do not paraphrase into generic marketing speak. If no brand voice is saved, ask the user for the essentials (what they do, who they serve, tone) before writing.
2. **Scope the platform(s).** Default to the platform the user named; if they say "all", cover LinkedIn, Google Business, Facebook, X/Twitter, and Instagram.
3. **Produce each field with its limit + count:**
   - **LinkedIn Company Page** — Overview (≤2,000 chars, lead with what they do in concrete terms, end with URL), Industry suggestion, Company size, Company type, ~20 Specialties (mix services/tech/industry terms).
   - **Google Business Profile** — Description (≤750 chars, service-focused, location-aware for local businesses, primary keywords), Primary + secondary Category, Services list, relevant Attributes.
   - **Facebook Page About** — Short description (≤155 chars), Long description (tight), Categories.
   - **X/Twitter Bio** — ≤160 chars, sharp, include handle + URL.
   - **Instagram Bio** — ≤150 chars, sparing emoji, link-in-bio reference.
4. **Present fill-ready.** Format so the user can copy-paste directly into each field. Show the character count for every field. Offer 2–3 options where the platform allows longer text.

## Failure modes

- Inventing claims, stats, or certifications not present in the brand's memory — ask instead of fabricating.
- Exceeding a platform's character limit — always show the count and stay under.
- Flattening the brand's distinct voice into interchangeable marketing copy.

## Learnings Hook

On completion, note which platform(s) and fields were produced so brand profile coverage can be tracked.
