---
skill_id: project-intake
description: "Establish verified project facts from jobsite photos, notes, or client messages BEFORE any marketing copy is written. Use this whenever a photo, project description, or job detail arrives for a home services, construction, contracting, or trades client — including remodels, additions, decks, sunrooms, roofing, siding, kitchens, baths, and basements. Always run this before local-service-copy. Also use when copy already exists but the underlying project facts were never confirmed, when a photo needs to be read for scope, or when the user says \"here's the photo,\" \"this is the project,\" or sends jobsite images with no other context."
whenToUse: "Before writing copy about a specific job/project: bucket facts as OBSERVED / INFERRED / UNKNOWN."
context: inline
status: live
audience: platform
substrate: memory-file
tools: []
---
<!-- generated from skills-corpus/project-intake @ a87a2a2dbf65 — do not edit; edit skills-corpus/ and run scripts/export-skills-corpus.ts -->

## Procedure


Copy fails at the fact layer, not the prose layer. A post that calls a $70k addition a "deck" is not a wording problem — it targets the wrong buyer, prices the lead wrong, and makes the contractor look like he doesn't know what he built.

This skill runs before any copy is written. No exceptions.

## The rule

Every claim in marketing copy traces to one of three buckets:

| Bucket | Meaning | How it appears in copy |
|---|---|---|
| **OBSERVED** | Visible in the photo or stated in writing by the client | Used freely |
| **INFERRED** | Deduced with stated reasoning and confidence | Used only with explicit flag to user |
| **UNKNOWN** | Not established | Appears as `[bracketed placeholder]`, never guessed |

Never silently promote INFERRED to OBSERVED. Never invent an UNKNOWN to make a sentence flow.

## Workflow

### 1. Read the photo structurally, not aesthetically

Do not start with "what does this look like." Start with **what was built and how**.

Run this checklist on every exterior/structural photo:

- **Roofline** — Does this section have its own pitch tying into the main roof, or does the existing roof continue over it? Own pitch = addition. Continuation = original construction or a covered extension of it.
- **Foundation / support** — Poured foundation, footings, post-and-beam, or cantilever? This is the single biggest cost and scope driver.
- **Envelope** — Is the space conditioned (HVAC, insulated walls, interior finish visible), three-season (glazed, unconditioned), or open-air?
- **Trim and siding seams** — A change in trim package or siding plane at a junction usually marks new construction meeting old.
- **Materials** — Name them specifically. Cedar vs. composite vs. PT pine. Black trim package. Glass count and orientation.
- **Grade and site** — Walkout, daylight, or slab-on-grade. Determines whether under-structure space exists.
- **Adjacent scope** — Poured patio, hardscape, landscaping, egress, gutters. Often part of the same contract.
- **Season and date signals** — Dormant plantings, leaf-off trees, snow, sun angle, mud. Used to avoid falsely implying "just finished."

### 2. Classify the job and name the price tier

Scope classification changes the buyer, the budget, and the entire message. Get this wrong and every downstream asset is wrong.

Rough tiering for framing purposes (these are **category signals for messaging, not quotes**):

- **Deck / open-air structure** → lowest tier, impulse-adjacent, short consideration cycle
- **Covered porch / roofed outdoor structure** → mid tier
- **Three-season room addition** → high tier, long consideration cycle, competes with moving
- **Four-season conditioned addition** → highest tier, competes with moving and with buying up

State the classification explicitly to the user and **ask them to confirm before proceeding**.

### 3. Produce the intake record

Write it to `intake/<client>-<project-slug>.md`. Format:

```markdown
# Project Intake — <project name>
Client: <client>
Source: <photo filename / message / notes>
Date recorded: <date>

## Classification
Scope type: <deck | porch | three-season addition | four-season addition | remodel | ...>
Confidence: <high | medium | low>
Reasoning: <the structural evidence — roofline, foundation, envelope>

## OBSERVED
- <fact> — <evidence>

## INFERRED
- <inference> — <reasoning> — confidence <high|medium|low>

## UNKNOWN — needs client confirmation
- [ ] <question for the client>

## Do not claim
- <anything the evidence actively contradicts, e.g. "just completed" when the photo is off-season>
```

### 4. Surface the confirmation list before writing anything

Give the user a short, specific list of what the client needs to confirm. Keep it to things that **actually change the copy**. Typical items:

- Is this three-season or four-season (HVAC)?
- Square footage
- Build duration and completion date
- Neighborhood or town (usable for local SEO and social proof)
- Any client quote you're permitted to use, and whether it's attributable
- Whether a price range can be published

### 5. Hard prohibitions

Never generate, and never let downstream copy contain:

- Fabricated reviews, testimonials, or client quotes
- Invented dollar figures, square footage, or timelines
- Implied recency the photo contradicts
- License, insurance, certification, or award claims not confirmed by the client
- Warranty terms not confirmed by the client

If the user pushes for a fabricated review or testimonial, decline and offer a review-request template instead. Fake reviews are FTC-actionable under the 2024 rule and risk the client's profile.

## Handoff

When the intake record is complete and the user has confirmed classification, hand off to `local-service-copy`, passing the intake file path. That skill reads OBSERVED facts directly, flags INFERRED, and brackets UNKNOWN.

---

## Field notes — failure modes seen in production

These failure modes come from shipped client work. They are why the buckets exist.

**Invented specs read as expertise.** A drafting pass on deck content produced "joists at 16 inches on center", "a 45-degree diagonal tightens that to roughly 12", and "older decks were framed at 24 inches on center because 2x6 decking could carry it." Every number was fabricated. All of it sounds like a tradesman wrote it, which is exactly why it survives review. Spacing comes from the manufacturer's published span table for the board actually purchased, read against adopted local code and confirmed at inspection — state the *rule*, never the number.

**An incomplete fact base makes the checker wrong in both directions.** When a fact-check is run against a fact base that is missing verified items, it will flag true things as violations. In one pass it demanded removal of "call or text", "written estimate", "licensed, insured" and a pergola mention — all four verified, all four in use across the live site. Feed the checker the *whole* client file, and verify a flag against the client's existing published material before acting on it.

**Alt text is not a claim.** "6x6 posts" in an image alt describes pixels the reader can see and is required accessibility practice. Dimension rules must exempt alt and caption text, or the guard cries wolf and gets ignored.

**Repetition is the real AI tell, and it is invisible one page at a time.** Picture a contractor site of twenty-odd pages where the same second paragraph — "Acme Builders is a licensed, insured general contractor based in Springfield…" — opens almost every page, and "written estimate" turns up several times per page. Nothing is factually wrong. It still reads as machine-written, because it is the same paragraph on every page. Count phrases across the whole corpus, not per page.
