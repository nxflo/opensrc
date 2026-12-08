---
name: nxflo-search-schema
description: Ground nxflo structured-data, AEO/GEO, FAQPage, Article author, Organization, SoftwareApplication/Product, Google Business Profile, and LocalBusiness decisions in verifiable truth. Use when working on nxflo.io or related sites, schema JSON-LD, SEO/AEO claims, FAQ rich-result claims, named author bios, sameAs/@id entity linking, GBP eligibility, or when deciding whether a SaaS/brand should use Organization versus LocalBusiness schema.
---

# nxflo Search Schema

## Overview

Use this skill to keep schema and AEO work truth-grounded instead of folklore-driven. Prefer official Google Search Central and Google Business Profile documentation over vendor claims, and keep schema synchronized with visible page content.

## Ground Rules

- Re-check official Google documentation before changing claims about rich results, AI features, GBP, or LocalBusiness eligibility; these rules change.
- Treat third-party AEO/GEO/vendor claims as hypotheses unless official docs or live code/content support them.
- Do not claim structured data is mandatory for AI visibility or guarantees citations. Google's guidance is that AI features use the same SEO fundamentals and do not require special schema.org markup.
- Ensure every structured-data claim reflects visible content on the page. Do not add hidden facts, unverified addresses, unsupported reviews, or markup-only offers.
- Use stable `@id` values and consistent `sameAs` URLs for entity disambiguation. Avoid declaring the same fact twice with different values.

## Entity Decisions

For `nxflo.io`:

- Default to `Organization` + `WebSite` + `SoftwareApplication` or `WebApplication` with `Offer`/`AggregateOffer` when prices/offers are visible and true.
- If nxflo gets a Google Business Profile but is not a customer-facing local storefront or service-area business, treat GBP as an external profile to keep accurate, not as proof that `LocalBusiness` schema is appropriate.
- Do not add `LocalBusiness`, `PostalAddress`, `openingHours`, `geo`, or local category markup unless there is a real qualifying location/service-area model and the same facts are visible on the site and profile.

For a local service business (for example, a computer repair shop with a storefront or a service area):

- Treat this as the local-business path. GBP, NAP consistency, category selection, service area, reviews, and `LocalBusiness` subtypes can apply if the site/profile facts support them.
- Do not copy local-business SEO assumptions into a SaaS or brand site such as nxflo.io.

## FAQPage Rules

- For nxflo, keep `FAQPage` only as valid structured data for visible, one-answer FAQ content; do not describe it as a Google rich-result win.
- As of 2026-05-16, Google docs say FAQ rich results stopped appearing as of 2026-05-07, FAQ Search Console/Rich Results Test support drops in June 2026, and Search Console API support ends in August 2026. Re-check before future edits.
- Use one `FAQPage` block per URL with all questions in one `mainEntity` array.
- Mark up only FAQ content visible on the source page.
- Do not use FAQ answers as advertising copy. Remove promotional CTAs, urgency, exaggerated superlatives, and sales claims from `Answer.text`.
- If the same FAQ repeats across pages, mark up only one instance sitewide unless there is a clear page-specific reason.

## Article And Author Rules

- `BlogPosting` / `Article` can use an `Organization` author or a `Person` author. Do not claim a Person author stack exists unless the visible byline/profile and JSON-LD both support it.
- If using a named `Person`, show the same named author visibly on the article page and add a real author URL, bio/profile page, or `sameAs` URL when available.
- Keep publisher separate from author. Do not put job titles, "posted by", or publisher names inside `author.name`.
- If adding a structured bio, make it factual and consistent with the visible author bio.

## Product And Software Rules

- For SaaS, prefer `SoftwareApplication` / `WebApplication` over generic `Product` unless the page is truly a product page and the required product facts are visible.
- If using product or offer markup, keep price, currency, availability, seller/provider, and tier names consistent with visible pricing copy.
- Do not invent aggregate ratings, reviews, return policies, or merchant facts.

## Workflow

1. Identify the domain and entity: nxflo SaaS/brand, a local business, or another site.
2. Inspect existing code/content with `rg` before editing. Find JSON-LD blocks, page copy, author fields, pricing, FAQ arrays, and any local-business facts.
3. Verify any time-sensitive Google claim against official docs before repeating it.
4. Make minimal edits that align markup with visible truth.
5. Add checks when useful, especially for FAQ answer promo language or schema/content drift.
6. Validate by running the repo's typecheck/build or a focused script, and confirm generated JSON-LD is parseable.

## Hard Stops

- Do not add `LocalBusiness` schema to nxflo just because a GBP exists or is planned.
- Do not add unverified physical addresses, service areas, opening hours, or local phone claims.
- Do not promise rich results, rankings, AI citations, or AEO performance from schema alone.
- Do not duplicate structured-data blocks that declare conflicting entity facts.

## Official Source Anchors

- Google AI features: `https://developers.google.com/search/docs/appearance/ai-features`
- FAQPage: `https://developers.google.com/search/docs/appearance/structured-data/faqpage`
- Organization: `https://developers.google.com/search/docs/appearance/structured-data/organization`
- Article: `https://developers.google.com/search/docs/appearance/structured-data/article`
- Software app: `https://developers.google.com/search/docs/appearance/structured-data/software-app`
- Product: `https://developers.google.com/search/docs/appearance/structured-data/product`
- LocalBusiness: `https://developers.google.com/search/docs/appearance/structured-data/local-business`
- Google Business Profile guidelines: `https://support.google.com/business/answer/3038177`
