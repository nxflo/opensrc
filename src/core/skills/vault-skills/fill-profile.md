---
type: skill
skill_id: fill-profile
description: Generate fill-ready content for any platform profile (LinkedIn, Google Business, Yelp, BBB, Clutch, G2, Crunchbase, Bing Places, Nextdoor, and trade directories) — every field with character counts.
whenToUse: Use when filling out a business listing or directory profile and you want every field as copy-paste-ready text in the brand's voice.
context: inline
status: live
updated: 2026-05-28
tags:
  - nxflo
  - skill
  - profile
  - directory
  - listings
---

# Fill Profile

Generate fill-ready form content for a platform/directory profile from this workspace's saved brand. Output every field the platform asks for, with character limits and counts, so the user can paste directly.

## Procedure

1. **Read the brand first.** Pull services, pricing, certifications, service area, hours, and contact details from workspace memory (`get_brand_voice`, `get_offers`, brand context). If a required detail is missing, ask — do not guess phone numbers, license numbers, or hours.
2. **Identify the platform's fields.** Common targets: LinkedIn, Google Business, Facebook, X/Twitter, Instagram, Yelp, BBB, Clutch, G2, Crunchbase, Apple Maps, Bing Places, Nextdoor, Thumbtack, Angi, HomeAdvisor. Use the field set the named platform actually requires.
3. **For each field output:** the field name, its character limit (if known), the actual content to paste, and the character count of that content.
4. **Match the brand voice** and keep local/service-area keywords where relevant. Offer 2–3 options for free-text fields that allow length.
5. **Present grouped by field**, ready to copy-paste, no preamble.

## Failure modes

- Fabricating regulated details (license #, certifications, hours, phone) — ask instead.
- Exceeding character limits — always show the count.
- Returning a narrative instead of discrete, paste-ready fields.

## Learnings Hook

On completion, note the platform and which fields were produced so listing coverage can be tracked.
