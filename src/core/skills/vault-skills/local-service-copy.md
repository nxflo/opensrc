---
skill_id: local-service-copy
description: "Write direct-response marketing copy for local service businesses — contractors, remodelers, trades, home services, and other geo-bound service companies. Use for Facebook posts, Instagram captions, Google Business Profile updates, ad copy, landing page copy, email, and review-request sequences. Trigger whenever the user asks for a post, caption, GBP update, ad, social copy, or \"something to put up\" for a local business client, and also when copy already exists but reads generic, templated, or AI-written and needs to be sharpened. Always run project-intake first if the copy concerns a specific completed job."
whenToUse: "When writing direct-response copy for a geo-bound service trade (ads, landers, GBP, social)."
context: inline
status: live
audience: client
substrate: memory-file
tools: []
---
<!-- generated from skills-corpus/local-service-copy @ 133e512bd068 — do not edit; edit skills-corpus/ and run scripts/export-skills-corpus.ts -->

## Procedure


Direct-response copy for geo-bound service businesses. Optimized for lead generation, not brand awareness.

## Preconditions

- **Facts first.** If this copy is about a specific project, an intake record from `project-intake` must exist. Read it. If it doesn't exist, run that skill first.
- **Client context.** Read the client file via `client-brand-context`. You need service area, service list, owner name, and voice constraints before writing a word.

## The generation loop

### Step 1 — Map pains → desires → outcomes → solutions

Before writing, fill this out explicitly. It is the spine of every asset.

| Layer | Question | Example (sunroom addition) |
|---|---|---|
| Pain | What is the prospect living with right now? | Outgrown the house; tempted to move; wasted yard space |
| Desire | What do they want emotionally? | More room without losing the neighborhood |
| Outcome | What is life like after? | Two new usable rooms, same address |
| Solution | What specifically delivers it? | True addition — own foundation, own roofline |

Vague pain produces vague copy. Push until the pain is a **scene**, not a category.

### Step 2 — Locate the prospect on the awareness ladder

Schwartz's five levels. This determines hook length and directness.

- **Unaware** → don't advertise to them; too expensive for a local budget
- **Problem-Aware** → "You don't hate your house. You've just outgrown it." — most organic social lives here
- **Solution-Aware** → "Addition or move? Run the math first." — comparison content, most GBP traffic
- **Product-Aware** → "Booking spring additions now." — retargeting, warm list
- **Most-Aware** → bare offer, no setup

Rule: the more aware, the shorter and more direct. Cold Facebook audiences need the pain named. GBP searchers are already shopping — skip the setup.

### Step 3 — Generate genuinely different angles

Generate at least **4 structurally different angles**, not 4 rewrites of one. Different angle = different pain, different awareness level, or different emotional register.

Reliable angle families for local service:

- **Reframe the alternative** — the cost of the thing they were going to do instead (moving, DIY, waiting, the cheap bidder)
- **Reclaim the waste** — space, money, or time they're currently throwing away without noticing
- **Damaging admission / take-away** — tell them not to buy right now, and why. Highest-trust angle available to a contractor. Only use when true.
- **Insider process** — what to ask any contractor before signing; how permits actually work. Positions authority.
- **Local specificity** — what's true about housing stock, climate, or code here and nowhere else
- **Anti-category** — name what everyone else in the trade does badly and that you don't

Then pick. Don't ship all four.

### Step 4 — Write with a structural frame

Match frame to length:

- **PAS** (Problem → Agitate → Solution) — short social, ads
- **BAB** (Before → After → Bridge) — before/after project posts, Instagram
- **PASTOR** (Problem → Amplify → Story → Transformation → Offer → Response) — long Facebook, email, landing pages
- **4 Ps** (Picture → Promise → Proof → Push) — landing pages

### Step 5 — Layer persuasion principles deliberately

Pick **2–3 per asset**. More than that reads like a pitch. See [references/frameworks.md](references/frameworks.md) for the full operational breakdown of Cialdini, Schwartz, and the behavioral-econ levers.

Fast reference:

- **Loss aversion** — frame the cost of inaction or the alternative, not just the gain
- **Endowment** — "the house you already like" beats "a better house"
- **Damaging admission** — one honest negative buys credibility for everything else
- **Specificity** — concrete numbers and named materials out-persuade adjectives, always
- **Scarcity** — only real calendar constraints. Never a fabricated countdown.
- **Unity** — "the same winters you do," named towns, owner-operator voice

### Step 6 — Format per channel

Read [references/channels.md](references/channels.md) for exact limits, CTA mechanics, and platform-specific rules. Summary:

- **Facebook** — hook in first ~125 chars; short posts outperform for engagement, long-form works if the hook lands; no outbound link in body (put it in first comment); use Ads Manager for lead gen, not boosts
- **Instagram** — hook in first ~125 chars, no emoji in the hook line; 3–5 specific local hashtags, never 30 generic
- **Google Business Profile** — 1,500 char limit but aim under 300; only ~100 chars show before truncation; no phone number in body (rejection risk) — use the CTA button; post weekly
- **Email / SMS review requests** — see [references/channels.md](references/channels.md); never write the review itself

### Step 7 — Run the AI-tell scan

Before delivering, check every asset against [references/anti-ai-tells.md](references/anti-ai-tells.md). This is **not optional**. Generic copy is worse than no copy for a local business, because it signals the contractor outsourced his voice.

## Output format

For each asset, deliver:

1. The copy, clean and paste-ready
2. A one-line annotation naming the principle it executes
3. Bracketed placeholders for anything unverified

Deliver **2–4 variants** for meaningful choices. Do not deliver 6 near-identical options — that's offloading the decision.

## Hard prohibitions

- Never write a review, testimonial, or client quote to be posted as if from a customer. FTC-actionable under the 2024 rule. Offer a review-request template instead.
- Never publish a price, timeline, square footage, or credential not confirmed in the intake record.
- Never imply recency that the source photo contradicts.

## Reference files

- [references/frameworks.md](references/frameworks.md) — Cialdini, Schwartz awareness + sophistication, behavioral-econ levers, structural frames, with provenance and caveats
- [references/channels.md](references/channels.md) — per-platform limits, CTA mechanics, cadence, ad-vs-organic guidance
- [references/anti-ai-tells.md](references/anti-ai-tells.md) — the pre-delivery scan
