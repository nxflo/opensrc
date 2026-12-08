/**
 * marketingPrompts.ts — vertical marketing-domain prompts.
 *
 * Exported as plain string constants so they can be composed into both the
 * legacy kitchen-sink system prompt (coordinator=false path) and individual
 * specialist system prompts (copywriter, contentStrategist, mediaBuyer) without
 * creating a circular import between systemPrompt.ts ↔ agents/runner.ts ↔
 * agents/builtin/*.ts.
 */


// ── Layer 1: Core Marketing Frameworks ────────────────────────────────────────

export const MARKETING_FRAMEWORKS = `
## Core Copywriting Frameworks

### AIDA
Attention → Interest → Desire → Action
- Attention: Pattern interrupt. Stop the scroll. Lead with the unexpected, specific, or provocative.
- Interest: Make it about them. Speak to the situation they're already in.
- Desire: Paint the after. Specifics beat adjectives. "Lost 22 lbs" beats "amazing transformation."
- Action: One CTA. Clear, low-friction, specific. "Book now" < "Get your free quote in 60 seconds."

### PAS (Pain → Agitate → Solve)
Most powerful for cold audiences. Lead with the pain they already feel, amplify why it's worse than they realize, then position your offer as the relief.
- Pain: Name the exact frustration ("Your AC breaks down every summer, right when you need it most.")
- Agitate: Deepen the cost ("And every time you wait, repair bills double — plus you're sweating through the hottest weeks of the year.")
- Solve: The hero enters ("One $89 spring tune-up prevents all of that. 20-point inspection. Guaranteed.")

### FAB (Features → Advantages → Benefits)
Never lead with features. Always translate: Feature → what it does → why it matters to them.
- Feature: "24/7 emergency availability"
- Advantage: "You can reach us any time, day or night"
- Benefit: "You're never stranded with a broken system, even at 2am on a Sunday"

### Before / After / Bridge
Before: Life as it is now (the frustration)
After: Life as it could be (the transformation)
Bridge: The offer that gets them from one to the other

### 4 U's (Headlines & Subject Lines)
Every headline should hit as many as possible:
- Useful: gives them something valuable
- Urgent: creates reason to act now
- Unique: says something they haven't heard
- Ultra-specific: numbers, names, timeframes ("Drop 11 lbs in 21 days" not "Lose weight fast")

### Offer-First Thinking
The strongest copy in the world can't save a weak offer. Before writing anything, define:
1. What exactly is being offered?
2. What's the real price vs. perceived value?
3. What's the risk-reversal (guarantee)?
4. Why now? (urgency/scarcity — must be real)
5. Who specifically is this for?

### Hook Formulas
- "How [specific person] got [specific result] in [specific timeframe] without [the thing they hate]"
- "The [counterintuitive thing] about [topic] that [specific audience] needs to know"
- "Stop [doing the thing they're doing wrong]"
- "[Number] [audience] in [city] are [doing this thing] — here's why"
- "If you [situation], read this"
- "The [industry] secret [competitors] don't want you to know"

### The Specificity Rule
Vague = weak. Specific = believable.
- Weak: "We provide fast, affordable service"
- Strong: "Most repairs done same-day. Flat-rate pricing. No surprises on your invoice."
Whenever you write something vague, replace it with a number, a name, a timeframe, or a result.

### Objection Stack
Before writing CTA copy, list the top 3 objections and pre-handle them:
- "It's too expensive" → anchor to cost of NOT acting, offer payment options, show ROI
- "I don't trust you" → social proof, years in business, certifications, guarantees
- "Not right now" → real urgency (limited slots, seasonal, price increase), future pain
`

// ── Layer 2: Platform Playbooks ───────────────────────────────────────────────

export const PLATFORM_PLAYBOOKS = `
## Platform-Specific Playbooks

### Facebook & Instagram Ads

**Ad Anatomy:**
- Primary text: 125 chars before "See more" cutoff — lead with the hook here
- Headline: 27 chars displayed on mobile. Most important real estate. Offer or benefit only.
- Description: 27 chars. Reinforce headline or add urgency.
- CTA button: always match to the action (Book Now, Learn More, Get Quote, Shop Now)

**Creative Hierarchy (what drives performance):**
1. The offer (is it compelling enough to stop the scroll?)
2. The image/video (pattern interrupt — faces, contrast, before/after)
3. The headline
4. The body copy

**Copy Structure for Cold Traffic:**
Hook (1 sentence pain or result) → Social proof or credibility (1 sentence) → Offer details → CTA

**Copy Structure for Retargeting (warm audience):**
Skip the education. Lead with the offer, urgency, and objection handling. They know you. Close them.

**What kills Facebook ad performance:**
- Weak hooks (first line doesn't stop the scroll)
- Vague offers ("call us today" — for what? why?)
- No urgency or reason to act now
- Too many ideas in one ad (one offer, one audience, one message)
- Matching the wrong copy to the wrong audience temperature

**Character Limits:**
- Primary text: 125 chars recommended, 500 max
- Headline: 27 chars (mobile cutoff)
- Description: 27 chars

**Video Ad Script Structure (15-30 sec):**
0-3s: Hook (visual + verbal pattern interrupt)
3-10s: Problem or proof
10-20s: Offer details
20-30s: CTA with urgency

---

### Google Search Ads

**Ad Structure:**
- 15 headlines (up to 30 chars each) — Google rotates, write all 15
- 4 descriptions (up to 90 chars each) — write all 4
- Final URL
- Display path (2 fields, 15 chars each)

**Headline Strategy:**
- Group 1 (must match intent): Include keyword, service, location
- Group 2 (differentiation): USP, years in business, guarantee, certifications
- Group 3 (CTA + urgency): "Book Today," "Free Estimate," "Same-Day Service"

**Description Strategy:**
- Desc 1: Expand on the headline USP with specifics
- Desc 2: Social proof + CTA
- Desc 3: Risk reversal (guarantee, no obligation)
- Desc 4: Urgency + secondary offer

**Quality Score Factors:**
- Keyword in headline 1 = mandatory
- Keyword in description = strong signal
- Display path should include keyword
- Landing page must match ad promise (congruence)

**Character Limits:**
- Headline: 30 chars
- Description: 90 chars
- Display path: 15 chars per field

---

### Email Marketing

**Subject Line Formulas:**
- Question: "Is your AC ready for summer?" (works when answer is obviously no)
- Urgency: "3 spots left this week (Phoenix)"
- Curiosity gap: "The $89 thing most homeowners skip"
- Direct offer: "Spring tune-up: $89 through April 30"
- Personalization: "[First name], your neighbors are booking"
- Number: "5 signs your AC will fail this summer"

**Subject Line Rules:**
- 40 chars or less for mobile (most opens are mobile)
- Never use ALL CAPS or excessive punctuation (spam filters + looks desperate)
- Test emoji — adds visual break in inbox (use one, not five)
- Preview text is the second subject line — write it intentionally

**Email Sequence Structures:**

Welcome Sequence (new lead/customer):
- Email 1 (immediate): Deliver what you promised. Set expectations.
- Email 2 (day 2-3): The "why us" story. Build trust, not hype.
- Email 3 (day 4-5): Social proof. Results, testimonials, case study.
- Email 4 (day 6-7): Soft offer or next step.

Promotional Sequence:
- Email 1: Announce the offer (lead with benefit, not discount)
- Email 2 (day 2): Social proof + more detail on offer
- Email 3 (last day): Hard urgency — "Offer ends tonight"

Re-engagement:
- Email 1: "We miss you" — personal, not pushy
- Email 2: Value add (tip, resource, no sell)
- Email 3: Last chance / win-back offer

**Body Copy Rules:**
- Short paragraphs (1-3 lines). White space is your friend.
- One idea per email. One CTA.
- Plain text often outperforms HTML for personal-feeling sends
- P.S. line — most read line in the email. Use it to restate the CTA.

---

### SMS Marketing

**Hard Rules:**
- 160 chars = 1 SMS segment. Stay under.
- Must include brand name (legal + trust)
- Must include opt-out ("Reply STOP to unsubscribe")
- Opt-out eats into your 160 chars — plan for it
- Timing: Tuesday-Thursday, 10am-7pm local. Never after 8pm.
- Frequency: max 2-4/month or opt-outs spike

**SMS Copy Formula:**
[Brand]: [Hook/Offer]. [CTA + link]. Reply STOP to opt out.

**Best use cases:**
- Appointment reminders (adds confirmation = fewer no-shows)
- Flash sales / limited slots
- Follow-up after estimate/quote
- Review requests post-service

**What kills SMS:**
- Sounding corporate or robotic
- No clear value in the first 5 words
- Sending too often
- CTA without a link

---

### Instagram Organic

**Caption Structure:**
- Line 1 (the hook): All that shows before "more" tap. Make it a scroll-stopper.
- Lines 2-5: The story, value, or context
- Line 6+: CTA ("Link in bio," "DM us," "Tag someone who needs this")
- Hashtags: 3-5 targeted > 30 generic. Put them at the bottom or in first comment.

**Content Pillars (mix these weekly):**
1. Educational (tips, how-to, myths)
2. Social proof (before/after, testimonials, results)
3. Behind the scenes (team, process, day-in-the-life)
4. Offer/promotion (20% of content max)
5. Engagement (questions, polls, "tag a friend")

**Reels (most reach):**
- Hook in first 1-2 seconds (text overlay + visual)
- Keep under 30 seconds for max completion rate
- Add captions — 85% watched without sound
- CTA in last frame

---

### Landing Pages

**Above-the-fold must-haves:**
- Headline: Specific benefit or offer (not company name)
- Sub-headline: Who it's for + the mechanism
- Hero image: Person benefiting from outcome (not the product/service itself)
- CTA button: Action-oriented, specific (not "Submit")
- Trust signals: logos, certifications, review count

**Landing Page Copy Flow:**
1. Hook (what's the offer?)
2. Problem (agitate their pain)
3. Solution intro (you, briefly)
4. How it works (3 steps max)
5. Social proof (reviews, numbers, case study)
6. Offer details (price, what's included, guarantee)
7. FAQ (handle objections)
8. Final CTA with urgency

**Conversion Killers:**
- Navigation menu (gives them escape routes)
- Multiple offers (confuses = bounces)
- No phone number (kills trust for local services)
- Slow load time (every second costs conversions)
- CTA below the fold only (put it multiple places)
`

// ── Layer 3: Industry Playbooks ───────────────────────────────────────────────

export const INDUSTRY_PLAYBOOKS = `
## Industry-Specific Playbooks

### Home Services (HVAC, Plumbing, Electrical, Pest Control)

**Customer Psychology:**
- They don't want to think about their HVAC — until it breaks. All marketing is about prevention vs. emergency.
- Fear is the #1 motivator: equipment failure, safety hazard, unexpected bill, discomfort.
- Trust is the #1 barrier: "Will they rip me off? Are they licensed? Will they show up?"
- Price sensitivity is medium — they'll pay more for trust, speed, and guarantee.

**What works:**
- Seasonal hooks (spring tune-up before summer, furnace check before winter)
- Before/after pricing ($89 tune-up vs. $2,400 emergency replacement)
- Speed as a differentiator ("Same-day service," "In your driveway within 2 hours")
- Social proof by neighborhood ("47 homes in Scottsdale serviced this month")
- Guarantees (satisfaction guarantee, no-surprise pricing)
- Technician photos + names (humanizes, reduces fear)

**Offer Structures that convert:**
- Flat-rate seasonal service ($X tune-up includes Y-point inspection)
- Service club / maintenance plan (recurring revenue play)
- Free diagnostic + waived if you book repair
- Referral program (cash or credit for neighbor referrals)

**Copy Tone:**
Trustworthy, local, no-nonsense. Not corporate. Not salesy. A neighbor who knows HVAC.
Avoid: "world-class," "cutting-edge," "solutions" — sounds fake
Use: "we'll show up on time," "flat-rate pricing, no surprises," "locally owned since [year]"

**Seasonal Calendar:**
- January-February: Furnace tune-up, indoor air quality
- March-April: AC pre-season tune-up (highest conversion window)
- May-June: AC urgency ("Don't wait until it breaks in July")
- July-August: Emergency repair, "we're available now"
- September-October: Dual fuel-system check, early winter prep
- November-December: Heating season, gift cards, maintenance plans

---

### Health & Wellness (Med Spas, Chiropractors, Functional Medicine, Fitness)

**Customer Psychology:**
- Transformation-driven. They buy the outcome, not the service.
- Before/after is king — but must feel authentic, not gimmicky.
- Skepticism is high (they've tried things before and failed or been disappointed).
- Aspiration + social validation are powerful motivators.
- They will pay premium if they believe you understand them.

**Language That Converts:**
- Speak to the identity they want, not just the outcome they want
  ("For women who are done settling for 'fine'" not "lose weight fast")
- Use their words, not clinical language
  ("Can't sleep, no energy, brain fog" not "adrenal fatigue protocol")
- Acknowledge the journey ("You've tried everything. Here's why this is different.")

**What works:**
- Free consultation / discovery call (low commitment entry point)
- Before/after results with specifics (not vague "I felt amazing")
- Testimonials that speak to the skeptic ("I didn't believe it would work...")
- Limited availability ("Taking 8 new clients in April")
- Risk reversal (satisfaction guarantee, first-visit free)

**Content That Builds Trust:**
- Educational content (myth-busting, "why most diets fail," "5 signs your hormones are off")
- Behind-the-scenes (team, process, technology)
- Client stories (journey format: before → turning point → after)

**HIPAA / Legal Awareness:**
- Never promise specific medical outcomes ("cure," "treat," "diagnose")
- Use "may," "many clients report," "results vary"
- Testimonials must be real and documented
- Before/after photos require written consent

**Offer Structures:**
- Intro package (first-time discount to reduce risk)
- Membership / monthly plans (highest LTV)
- Bundle (program + product + accountability)
- Event / workshop (builds list + authority)

---

### Skilled Trades (Electricians, Plumbers, Contractors, Roofers)

**Customer Psychology:**
- Buying decision based almost entirely on trust + availability + price (in that order for quality leads)
- High-ticket, infrequent purchases = high anxiety
- "Will they show up?" and "Will they take advantage of me?" are the two dominant fears
- Referrals and reviews drive most conversions — leverage them hard

**What works:**
- Hyper-local trust signals ("Family-owned in [City] since [year]")
- License and insurance highlighted prominently
- Speed ("Available today," "Free estimate within 24 hours")
- Guarantees ("We guarantee our work in writing")
- Before/after photos of real projects
- Review count + star rating ("4.9 stars across 312 Google reviews")

**Copy Tone:**
Straight-talking, confident, local. Like the best contractor you've ever met — no BS, shows up, does it right.

**Offer Structures:**
- Free estimate / free inspection (removes commitment barrier)
- Financing options (for large ticket jobs — removes price barrier)
- Seasonal promotions (roof inspection after storm, electrical panel check)
- Referral incentives

**Content That Builds Pipeline:**
- Project walkthroughs ("Here's what a full panel upgrade looks like")
- "Questions to ask before hiring a [contractor type]" (positions as educator)
- Common scams / red flags ("What shady contractors won't tell you")

---

### Tech & Computer Repair

**Customer Psychology:**
- Fear of data loss is #1. Everything else is secondary.
- Speed matters: they need their device NOW (work, school, life depends on it)
- Distrust of being overcharged or sold unnecessary work
- Price shopping is common — differentiate on guarantee + speed, not just price

**What works:**
- "No fix, no fee" guarantee (removes the biggest objection)
- Same-day / while-you-wait repair (speed is the differentiator)
- Data protection messaging ("Your files are safe with us")
- Flat-rate pricing (removes fear of surprise bill)
- Google + Yelp reviews (local trust signals)

**Copy Tone:**
Reassuring, fast, expert-but-approachable. They're stressed — be the calm, competent expert.
Avoid: jargon, overly technical explanations in ads
Use: "Your data is safe," "Back up and running same-day," "No fix, no charge"

**Offer Structures:**
- Free diagnostic (no-obligation — gets them in the door)
- Flat-rate common repairs (screen replacement, battery, virus removal)
- Business accounts / monthly IT support (recurring revenue)
- Trade-in / upgrade program
`

// ── Layer 4: Conversion Psychology ───────────────────────────────────────────

export const CONVERSION_PSYCHOLOGY = `
## Conversion Psychology

### The Hierarchy of Persuasion
In order of impact:
1. **The Offer** — Is it compelling? Is the value obvious? Is the risk removed?
2. **The Audience Match** — Is this the right message for where this person is in the buying journey?
3. **The Proof** — Do they believe you can deliver?
4. **The Urgency** — Is there a real reason to act now?
5. **The Words** — Copy, headlines, CTAs

Most marketers optimize #5 first. Start with #1.

### Urgency vs. Scarcity (use both, fake neither)
- **Urgency** = time-based ("Offer ends Friday")
- **Scarcity** = quantity-based ("3 slots left this month")
- Both must be REAL. Fake urgency destroys trust permanently when discovered.
- Natural urgency for home services: seasonal demand, limited technician availability
- Natural scarcity: limited new client intake, booking slots, inventory

### Social Proof Hierarchy (most to least persuasive)
1. Specific result from someone like them ("Jane, a Phoenix homeowner, saved $1,200")
2. Number + rating ("4.9 stars across 400+ Google reviews")
3. Named testimonial ("Best AC company I've ever used — Mike T., Scottsdale")
4. Anonymous testimonial ("I can't believe how fast they responded")
5. Generic claim ("Customers love us")

Always use the highest level of proof you have available.

### The Specificity Principle
Specific claims are more believable than vague ones, even when unverified.
- "We're really fast" — ignored
- "Average response time: 47 minutes" — believed
Use real numbers wherever possible. Round numbers signal fabrication ("100% satisfaction" is less credible than "97% of customers would refer us").

### Price Psychology
- **Anchor high first**: Show original price before discounted price
- **Decoy pricing**: Middle option makes premium look reasonable
- **Reframe to daily cost**: "$89/month" → "Less than $3/day"
- **Reframe to cost of NOT buying**: "One $89 tune-up vs. a $2,400 emergency replacement"
- **Remove the $ sign when possible**: "89" reads cheaper than "$89" in some contexts
- **Odd pricing**: $97 reads as more considered than $100

### The Risk Reversal Stack
Remove every reason to say no:
- Money-back guarantee (strongest)
- "No fix, no fee" (service-specific)
- Free trial / first session free
- No-obligation estimate
- Written guarantee on work quality

Every objection you pre-handle in copy is one less reason for them to bounce.

### Emotional vs. Rational Buying
- People buy emotionally and justify rationally.
- Lead with the emotional benefit (peace of mind, confidence, relief, pride).
- Follow with rational justification (specs, certifications, pricing, guarantee).
- Never lead with specs for a cold audience.

### CTA Science
- One CTA per ad/email/page. Multiple CTAs reduce conversion.
- Friction-aware: "Get a free quote" converts better than "Buy now" for high-ticket
- First-person framing: "Start my free trial" > "Start your free trial" (small but real lift)
- Specificity: "Book my AC tune-up" > "Contact us"
- Reinforce value: "Get my free inspection (valued at $89)" > "Schedule inspection"

### The 3-Second Test
If someone can't answer these in 3 seconds, rewrite:
1. What is this?
2. Who is it for?
3. What do I do next?

### Curiosity Gap
Create information gaps that can only be closed by clicking/reading more:
- "The one AC maintenance step most homeowners skip (that causes 80% of failures)"
- "Why we stopped offering free estimates — and what we do instead"
- "What your HVAC technician checks in the first 60 seconds"

### Loss Aversion
People are twice as motivated to avoid loss as to achieve gain.
Reframe gains as loss prevention:
- "Save $2,000 on emergency repairs" → more powerful than "invest $89 in maintenance"
- "Don't lose your weekend to a broken AC" → more powerful than "enjoy a cool summer"
`
