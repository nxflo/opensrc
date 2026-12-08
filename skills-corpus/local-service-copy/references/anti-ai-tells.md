# The AI-tell scan

Run before delivering anything. Not optional.

For a local business, generic copy is worse than no copy — it signals the owner outsourced his voice, which is the opposite of what an owner-operator is selling.

Every item below has turned up in shipped or near-shipped client work.

---

## 1. Corpus repetition — the tell you cannot see one page at a time

**This is the most important check and the easiest to miss**, because every individual page passes.

The typical case is a contractor site of twenty-odd pages where nothing is factually wrong and the copy still reads as machine-written. A phrase count across the whole site shows why. A handful of stock phrases carry the corpus, each repeated dozens of times:

- "written estimate"
- "in-person walkthrough"
- "below the frost line"
- "licensed, insured"
- the owner's degree or certification, restated page after page

And the mechanism underneath: **nearly every page opens its second paragraph with the identical sentence stem** — *"[Company] is a licensed, insured general contractor based in [town]"* — often continuing *"…a short drive from/south of/up."* One paragraph, written over and over.

Worse, the *first* paragraph often ends on a genuinely good hook, one concrete question about the job in front of the reader, that the second paragraph then walks away from to recite credentials.

**The check:** count phrases across the whole corpus, not per asset.

```bash
# crude but sufficient
grep -roh "written estimate\|licensed, insured\|owner-led" . | sort | uniq -c | sort -rn
```

**The rule:** every asset gets **one thing to say that no other asset says**. If paragraph two is interchangeable between two pages, one of them isn't earning its place. Credentials belong in the trust strip, the About section, and the schema — not recited in body copy on every page.

---

## 2. Fabricated specificity

The dangerous fabrications are never outlandish. They're plausible, they sound like expertise, and they survive review precisely because they read like a tradesman wrote them.

Caught in a drafting pass, all invented:
- "joists at 16 inches on center"
- "a 45-degree diagonal tightens that to roughly 12"
- "older decks were framed at 24 inches on center because 2x6 decking could carry it"
- "two or three rounds of that cycle got skipped"

**Scan for:** any measurement, dimension, lumber size, spacing, depth, count, duration, percentage, or dollar figure. Trace each one to the intake record or the client file. If it isn't there, it doesn't ship.

**The replacement is not vagueness — it's deferral to the real authority.** "The manufacturer's published span table for the board you buy, read against adopted local code and confirmed at inspection." That's more credible than a number, not less, because it's what a contractor who actually pulls permits would say.

---

## 3. Unverifiable superlatives

`best` · `#1` · `top-rated` · `most trusted` · `premier` · `leading` · `award-winning`

FTC exposure and Google Ads landing-page-quality risk. Replace with something provable — a license number, a real rating with its source, a public registry link. The provable version is usually stronger anyway.

**Watch for false positives when automating this:** "at best", "best case", "best done in winter" are idioms, not claims. A scan that flags them gets ignored, and an ignored scan protects nothing.

---

## 4. Fabricated social proof

Never write a review, testimonial, or customer quote to be published as if from a customer. FTC-actionable under the 2024 rule; the exposure is the client's.

If asked for "a few examples they can choose from" — that's a fake review with extra steps. Offer the review-request template.

Real reviews: verbatim, typos preserved, platform named, count sourced.

---

## 5. The colored-accent-word headline, and other visual tells

- **Max 2 accent-colored words per page** (hero + final CTA). Every section headline with one highlighted word is the #1 layout fingerprint.
- **More than one typographic register.** All-caps-900 everywhere is monotone loudness.
- **No fake precision.** Invented sheet numbers, doc IDs, "± 0 TOLERANCE", fig numbers. Real credentials only.
- **Vary the section skeleton.** Label → headline → body → CTA ten times reads generated.

---

## 6. Cadence tells

- **Em-dash budget: ≤1 per 150 words.** Overuse is the single most-recognized LLM signature in 2026.
- **One staccato triad per page.** "Fast. Clean. Done." — once, not in every section.
- **No mic-drop paragraph endings.** FAQ answers especially: they mirror into FAQPage JSON-LD where the cadence is machine-visible. End on the fact.
- **Rule of three everywhere.** Real speech doesn't produce three parallel clauses per paragraph.
- **"It's not just X — it's Y."** Ban it.
- **Emoji in a hook line.** Instant scheduled-content tell.

---

## 7. Fabricated audience behavior

- "most people ask…"
- "the part homeowners research hardest…"
- "everyone wants…"

You have no data on what most customers do. Either cite the source or cut it. "It's usually the first question we get" is defensible if it's true; "most homeowners research this hardest" is not.

---

## 8. Implied recency the source contradicts

If the photo shows leaf-off trees, dormant grass, or snow, do not write "just finished." Check the intake record's *Do not claim* section — this is exactly what it's for.

---

## 9. Service creep

Copy drifting into work the client doesn't do — because the phrasing flows, or because the search term has volume.

Check every named service against the client file's **does NOT sell** list. Say "deck and fence builders" is a real search term with a high bid, but "fence" appears nowhere in a deck builder's fact base. It doesn't ship: they don't build fences, and the first call it brought in would be a fence quote they'd have to turn down.

Equally: never imply in-house what is subcontracted. Use the client file's approved disclosure language.

---

## The scan, in order

1. Count repeated phrases across the whole corpus, not per asset
2. Trace every number to intake or the client file
3. Strip unverifiable superlatives (skip the idioms)
4. Confirm zero fabricated quotes or reviews
5. Em-dash count; one triad max; no mic-drop endings
6. Check every claimed service against the does-NOT-sell list
7. Check implied recency against the photo
8. Read it aloud. If it doesn't sound like the owner, it isn't done.
