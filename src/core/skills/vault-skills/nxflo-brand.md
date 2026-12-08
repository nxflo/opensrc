---
skill_id: nxflo-brand
description: "nxflo brand system — tokens, voice, logo rules, and the platform-vs-tenant boundary. Use when designing or writing ANYTHING nxflo-owned (nxflo.io, app.nxflo.io, decks, ads, emails, social) and when scaffolding client work that must NOT inherit nxflo branding. Trigger on \"nxflo brand\", \"nxflo site\", \"nxflo landing\", \"app UI\", or any nxflo-owned visual/copy work."
whenToUse: "When producing anything nxflo-branded: app UI, site, decks, social. Never applies to client deliverables."
context: inline
status: live
audience: platform
substrate: memory-file
tools: []
---
<!-- generated from skills-corpus/nxflo-brand @ c18781e82f5c — do not edit; edit skills-corpus/ and run scripts/export-skills-corpus.ts -->

## Procedure


## Identity

- **Mark**: there is **NO delta mark**. The logo is the **wordmark only — the word `nxflo`**, set in Handel Gothic. No Δ symbol, no draftsman construction lines, no tagline.
  - *Superseded 2026-07-18 (owner call):* the delta mark and the line "delta you can measure" are **retired**. Do not reintroduce either. Treat any staged `logo-delta.png` / `logo-delta.svg` / `logo-delta-white.svg` in the marketing site's `public/`, this repo's `src/apps/web/`, or the logo masters as **stale assets**, not the brand. (Verified: zero `logo-delta` references remain in `nxflo-site/app`+`components`.)
  - ⚠️ **"Delta" is still a live PRICING TIER** — `nxflo Delta`, $600/mo, between Alpha ($300) and Charlie ($900). The *mark* is retired; the *tier name* is not. Never scrub "Delta" from pricing/FAQ copy thinking it's dead branding.
  - Implementation: the wordmark renders via the `.brand-wordmark` class (an `@font-face` for Handel Gothic in the marketing site's stylesheet). Handel Gothic is a commercially licensed font and is not distributed with this repository — wordmark use only, never body text.
- Keep the wordmark restrained in chrome — no oversized `nxflo` hero wordmark in the app's chat empty state.
- **Positioning**: AI Marketing Infrastructure. The cockpit, not the monolith. Copy register: operator-grade, measured, no hype. We sell deltas (measured lift), not magic.
- **Legal**: copy uses `Nxflo LLC`.

## Two visual systems (do not mix)

### 1. App (app.nxflo.io) — Claude-Code-dark chrome
- Background **warm #141413** (never cool black; never reintroduce a black first-paint flash).
- **Clay #d97757 for primary actions ONLY** — do not spread clay across the UI, do not copy the cream marketing aesthetic into the app.
- Shell background is guardrailed: changing `--background` requires updating `prod-web-contract.ts` assertShell + the index.html first-paint token, or ship fails at layer 7.
- Dark mode is the mode. Density: instrument panel, not brochure.

### 2. Marketing site (nxflo.io) — technical-premium dark
- Tokens (verified live in the marketing site's `app/globals.css`, 2026-07-18): `--black: #050507` (bg) · `--surface: #0a0a0f` · `--surface-raised: #111118` · `--border: rgba(255,255,255,0.06)` · `--text: #e8e8ed` · **`--accent: #4f6ef7` (electric blue)** · `--green: #34d399` (live/success only).
- **Accent is blue `#4f6ef7`, NOT grey.** `#d9dde5` is muted TEXT — never use it as the accent. (The `#090a0d / #d9dde5 / #9fc7ad` set is the OLD app SPA's tokens — a different, superseded surface. Don't apply them to nxflo.io.)
- Fonts: **Handel Gothic** = the `nxflo` wordmark ONLY. **Inter** = headlines (bold 700) + body. **Space Grotesk** = uppercase labels / chips / CTA text / meta only. Headlines are Inter, NOT Space Grotesk. Inter + Space Grotesk load via `next/font/google` in `layout.tsx`.
- Motifs: **zero border-radius (square corners everywhere)**, 2px accent bar left of status labels, `◆` diamond before status lines, slash separators in meta (`/ capabilities_v2.4`), thin 1px white/12% no-fill chips. Signature is draftsman/instrument precision — go light on aurora glow; it's a blueprint aesthetic, not a soft-gradient one.
- Slogan metadata in JSON-LD: `AI Marketing Infrastructure`. Positioning: the cockpit, not the monolith.

## Voice

- Short declaratives. Specific numbers over adjectives. "Measured" claims only — if we can't show the number, we don't say the claim (same tier-0 honesty rules as client pages — see `cro-landing-page` §3).
- Anti-agency angle is a campaign register (the-90-percent / stopadfraud), not the default site voice.
- No emoji in product UI. No exclamation-mark enthusiasm in copy.

## Platform vs tenant (hard boundary)

- Agents/capabilities/design-system = **platform**. Client voices, scripts, brand tokens, secrets, offer copy = **tenant-scoped only** — they live in the client workspace, never in nxflo repos or skills.
- Never write client-named agent files into platform code. Never let a client lander inherit nxflo tokens: clients get their OWN brand system (scaffolded from the client workspace template), and every client page is an nxflo tracking showcase (GTM → sGTM → GA4 + Meta CAPI), not an nxflo-branded page.

## Where things are

- Brand assets: org repo `nxflo/brand-assets`.
- Marketing site: https://nxflo.io (Next.js). Product app: https://app.nxflo.io (SPA source in this repo's `src/apps/web/`).
