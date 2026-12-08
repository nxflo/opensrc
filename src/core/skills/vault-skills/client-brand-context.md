---
skill_id: client-brand-context
description: "Load and maintain durable per-client facts for a local service business — legal name, service area, service list, owner name and voice, and the hard split between verified and unverified claims. Use before writing any marketing copy, ad, post, or page for a client, and whenever a new fact about a client is confirmed or contradicted. Also use when setting up a new client, when copy needs to know \"do they even do that,\" or when a licensing, insurance, warranty, or credential claim is about to be published."
whenToUse: "Before writing any marketing copy for a client, and whenever a client fact is confirmed or contradicted."
context: inline
status: live
audience: platform
substrate: memory-file
tools: []
---
<!-- generated from skills-corpus/client-brand-context @ 651c3c7aeb05 — do not edit; edit skills-corpus/ and run scripts/export-skills-corpus.ts -->

## Procedure


Durable facts, one file per client, at `clients/<client>.md`.

Intake records are per-project and disposable. This is the opposite: the things that stay true between jobs. Service area, what they actually sell, how the owner talks, and — the part that matters most — **what has been verified versus what somebody once assumed**.

## Why the verified/unverified split is the whole point

A copywriter's instinct on a thin fact is to write around it. That instinct is wrong here, because the fabrications that survive review are never the outlandish ones. They are the plausible ones: a credential the business probably holds, a service they'd obviously offer, a warranty everyone in the trade gives.

Two real failure modes this file exists to prevent:

- **Claiming a service the client does not sell.** On one contractor site, "deck and fence builders" was a live search term with real volume and a high bid. It was never written, because "fence" appeared zero times in the entire fact base — they don't build them. Without a service list you can check against, that term becomes a page, and the first call is a fence quote they have to turn down.
- **Publishing an unverified credential.** Licensing language is the one that bites. "Licensed and insured" is four words and a legal exposure. It cannot ship on assumption.

## File format

```markdown
# <Legal Name>
Slug: <client>
Updated: <date>

## Identity
- Legal name / DBA
- Owner, and how the owner is referred to in copy
- Based in
- Phone / booking mechanism, and whether the line accepts SMS

## Service area
- Primary towns, in the order the client would say them
- What the region is called LOCALLY (this is a real trap — see below)
- Travel exceptions, and what justifies them

## Services — sells
- <service> — <any scope limits>

## Services — explicitly does NOT sell
- <service> — <why it matters that copy never implies it>

## Subcontracted, not in-house
- <trade> — <the exact disclosure language approved for copy>

## Verified claims — safe to publish
- <claim> — <source, and where it can be checked>

## Unverified — DO NOT PUBLISH until confirmed in writing
- [ ] <claim> — <who must confirm, and what evidence closes it>

## Voice
- <constraints, registers, banned words, sentence rhythm>

## Established phrasing (already live — do not "fix")
- <phrase> — <count / where it appears>
```

## Rules

1. **Nothing moves from Unverified to Verified without a source.** A source is: a government or public registry page, a document the client sent, or the client's explicit confirmation in writing. "The owner said so on a call" is fine — record it as such, with the date.

2. **The "Established phrasing" section is a shield.** When an automated check flags live copy as a violation, check here first. A fact-check run against an incomplete client file will confidently demand removal of true, approved, already-published language. Verify against this section before deleting anything.

3. **Record what the region is called locally.** Getting this wrong is a fast way to sound like an out-of-towner. Picture a site that ships "Springfield Valley Region" — a hybrid nobody says — on every page, when the metro is locally "the **Valley**" and the *search* term is "Springfield". Both are correct, for different surfaces: title tags and meta descriptions want the search term, body copy and voice want the local one. Record both and say which goes where.

4. **Separate the license from the approval.** Trades collect credentials that sound interchangeable and are not. A competency license with an exam behind it is a different thing from a bonded registration or an approved-vendor listing, and calling the second one a "license" is a claim you cannot support. Record the exact issuing body and the exact noun.

5. **Update on contradiction, not just on addition.** If a job reveals that a listed service is out of scope, edit the file in the same session. A stale client file is worse than no client file, because it is trusted.

## Bootstrapping a new client

Ask for, in this order:

1. Legal name, owner name, phone, and whether the line takes texts
2. The towns they serve, in their own words
3. What they sell — and push for what they *don't*, which nobody volunteers
4. Which trades are subcontracted
5. Licensing and insurance: issuing body, number, expiry, and whether the number may be published
6. Anything already published that copy must stay consistent with

Write the file with everything unconfirmed sitting in **Unverified**. It is normal and correct for a new client file to be mostly unverified on day one. Copy can still be written — unverified items appear as `[bracketed placeholders]`, which is the same contract `project-intake` uses for UNKNOWN.
