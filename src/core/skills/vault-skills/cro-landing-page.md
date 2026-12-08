---
skill_id: cro-landing-page
description: "The nxflo conversion + trust playbook for SMB/lead-gen landing pages. Use when building, reviewing, or revising ANY client landing page (current clients or new prospects) — hero sections, quote forms, section copy, schema, or a full page. Encodes the CRO rules, the honesty/ad-policy tier-0 rules, the de-AI design rules, and the mobile verification gates learned from shipped client work. Trigger on \"landing page\", \"lander\", \"hero section\", \"quote form\", \"conversion\", \"client site\", or any new client-page build."
whenToUse: "When building or reviewing a landing page for a local service business ahead of paid traffic."
context: inline
status: live
audience: client
substrate: landing-page
tools: []
---
<!-- generated from skills-corpus/cro-landing-page @ fda57768711e — do not edit; edit skills-corpus/ and run scripts/export-skills-corpus.ts -->

## Procedure


Every rule below was either paid for with ad spend or found in a shipped-page audit. They are not aesthetic preferences.

## 0. Verification loop (the whole game)

Build → **Playwright screenshot at 390px AND 1440px** → critique against this file → fix → repeat. Never call a page done from code alone.

Mobile gate (hard, non-negotiable):
- `document.documentElement.scrollWidth === clientWidth` at 390px after full scroll-walk. A single overflowing grid/button drags the whole page sideways and reads as "broken site" (one site shipped 507px wide on a 375px viewport — a 3-col comparison table + one 379px button).
- Tables/multi-col grids must **stack per-row on mobile** (with inline labels) or scroll inside their own `overflow-x-auto` container — never widen the page.
- Headless screenshots without device emulation are NOT mobile verification. Use Playwright with a real viewport; walk the page first so lazy sections mount.
- Fixed elements collide on phones: check sticky CTA bar vs. chat bubble overlap.

## 1. Above the fold

- Benefit-led H1 (outcome, not service name), subhead with specificity, ONE primary CTA, trust strip (real review stars + count, years, licensed/insured/veteran badges — sourced, never invented).
- The form (if any) must be visible or one tap away at 390px. Hero body copy ≤ 4-5 lines on mobile — cut until it fits.
- Dense "spec/HUD" chrome is desktop-only; hide it below `md`.

## 2. Forms

- **≤ 2 required fields** (name + phone for callback businesses). Email/zip optional, shared row. Each extra required field costs 10-25% completion.
- Phone still gives Meta CAPI / Google Enhanced Conversions a hashed match key — dropping required email does not break attribution.
- Inline validation (React Hook Form + Zod on new builds), phone-tap CTA on mobile, thank-you route fires the conversion event (GTM → GA4 + Meta CAPI server-side).
- Promo/offer boxes: the code must NEVER truncate (`flex-wrap` + `min-w-[12ch]`, not `flex-1 min-w-0`). The offer qualifier ("1,000+ sq ft") must be visible at every breakpoint — a qualifier inside `hidden sm:inline` is a deceptive-promo policy risk on mobile ad traffic.
- Consent line + Privacy link under submit (TCPA/10DLC). Merge microcopy into ONE human line: "No spam — Pat calls you directly, usually within 15 minutes during business hours."

## 3. Honesty / ad-policy tier-0 (fix BEFORE spending on traffic)

- **No unverifiable superlatives** ("#1", "best") — FTC + Google Ads LP-quality risk. Replace with a provable line (real rating + license #) which doubles as above-fold proof.
- **Absolute claims must not contradict your own measured numbers.** "Zero odor, guaranteed" next to "removes 99% of odor-causing bacteria" reads deceptive and triggers LP review. State the measured claim; keep the category word ("odor-free") as brand.
- **Qualifiers travel with claims** at every breakpoint.
- **Service-area business schema**: NO per-city `PostalAddress` (never mint fake local ZIPs). One `LocalBusiness` entity, one canonical `@id` (`/#business`), referenced via `provider: {"@id"}` from every page. Rating attaches once, there.
- **Named third-party brands** ("trusted by Example Hotels"): state work-performed facts ("we ran this protocol in an occupied luxury hotel"), never implied endorsement — unless permission is documented. Real jobs are defensible; endorsement framing is not.
- Alt text describes what is IN the photo. Never bake claims into alts the pixels don't support.

## 4. De-AI design rules (the 2026 tells — budget, don't ban)

- **Colored-accent-word headline: max 2 per page** (hero + final CTA). Every section using `<span class="text-accent">WORD</span>` in a giant uppercase headline is the #1 LLM fingerprint.
- **More than one typographic register.** Mid-page sections (FAQ, testimonials, process, coverage) drop to mixed-case bold. ALL-CAPS-900 everywhere = monotone loudness.
- **No fake precision.** No invented sheet numbers ("SH 05/11 · REV A"), doc IDs, "± 0 TOLERANCE", fig numbers. Real credentials only (license #, OSHA cite, measured %, EST year). A skeuomorphic conceit (work-order form) is allowed exactly where it is semantically true — a quote form, a printable checklist — never page-wide.
- **Zinger budget**: one staccato triad per page, one signature epigram. Em-dash ≤ 1 per 150 words. Let sentences carry information; FAQ answers end on facts, not mic-drops (they mirror into FAQPage JSON-LD where the cadence is machine-visible).
- **Real photos or nothing.** No AI-generated "proof" imagery, ever. One photo must not carry five sections. Faces of the real owner/crew are the single cheapest credibility upgrade. Pull from the client's phone/Facebook/GBP (ask — the assets usually exist).
- Vary the section skeleton: at least one headline-less section (photo or one giant stat carries it), one asymmetric/overlapping layout moment. Regular label→headline→body→CTA ×10 reads generated.
- Reviews: verbatim from the platform, bound to source (never paraphrase, never invent), rating-count sourced from GBP.

## 5. Motion + performance

- Restraint: kinetic type on hero only, one signature scroll moment per page, glass/blur on nav+cards only (backdrop-filter costs 15-30% FPS on mid-tier Android = real conversion risk).
- Root `<MotionConfig reducedMotion="user">` (motion/react) or CSS `prefers-reduced-motion` reset — content must land visible with animations off. Entrance animations: `viewport={{ once: true }}` always.
- Only animate transform/opacity. LCP < 2.0s on 4G: LCP image `fetchPriority=high` + preload; video `preload="none"`, desktop-only gate, poster fallback; fonts self-hosted (Fontsource).
- GSAP (all plugins now free) for scroll-storytelling; Motion for component-level; CSS scroll-driven animations for zero-JS pages. Default-motion hit-test the primary CTA (reduced-motion testing hides GSAP/ScrollSmoother bugs).

## 6. Schema / AEO

- JSON-LD: LocalBusiness (single entity, see §3) + Service + FAQPage + AggregateRating. Static crawlable HTML fallback inside `#root` for CSR pages (no AI crawler runs JS) + llms.txt + robots allowing AI crawlers.
- The canonical GBP phone number goes in static/crawlable text; CallRail DNI swaps only the live DOM. Otherwise AI engines cite the ad-tracking number as the business phone.
- Per-city/service pages: unique intros (real housing stock/access facts), unique meta descriptions, 1-2 city-specific FAQs — variable-swap templates get suppressed as thin.

## 7. Stack defaults (new builds, July 2026)

- SMB lander: **Astro 6** + Tailwind v4 + React island for the form/booking widget only. SaaS/app: **Next.js 16** App Router.
- shadcn/ui structure → Magic UI motion polish → one Aceternity-grade hero max. React Bits for CSS-first animated bits (has reduced-motion support).
- Deploy: Cloud Run (or GCS+CDN for static). Tracking: existing GTM → sGTM → GA4 + Meta CAPI stack; conversions fire from the thank-you route.
- Icons lucide-react. Forms react-hook-form + zod. Lighthouse CI budget in the pipeline.

## Companion skills

Load `frontend-design` for the design-direction pass, `nxflo-brand` for nxflo-owned properties, `seo-audit`/`programmatic-seo` for the search layer, `webapp-testing`/Playwright MCP for the loop in §0.
