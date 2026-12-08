---
type: skill
skill_id: 06-client-onboard
description: Bootstrap a new client — folder tree, memory schemas, autonomous intake.
whenToUse: Use when a new client is being set up. Creates the full vault subtree and seeds the 5 memory domains.
context: inline
status: live
updated: 2026-04-22
tags:
  - nxflo
  - skill
  - client
  - onboarding
  - intake
verification:
  - type: file_exists
    path: "{{inputs.client_folder}}/Roadmap/Stage 0 - Onboarding Complete.md"
  - type: budget_under
    usd_per_invocation: 1
---

# 06. Client Onboard

Bootstrap a new client — folder tree, memory schemas, intake conversation. Runs autonomously. 15–30 minutes to a fully populated workspace.

## Trigger

- User says "onboard client X" / "new client X"
- Brief or proposal lands in `00 Now/Inbox/` with `category: client` + no existing client folder
- `10 Clients/<new-name>/` folder appears without the standard subtree

## Inputs

| Input | Required | Source |
|---|---|---|
| `client_name` | yes | user or brief |
| `client_slug` | no | lowercased, hyphen-separated; default: derived from name |
| `intake_mode` | no | "guided" (conversation with user) \| "from-brief" (extract from existing doc) \| "stub" (skeleton only); default: guided |
| `brief_path` | if `intake_mode: from-brief` | path to proposal / intake doc |
| `industry` | no | hint for persona/competitor research |

## Procedure

1. **Check for existing.** Look for `10 Clients/<client_name>/` or any near-match (fuzzy). If found, stop and ask user to confirm — avoid accidental duplicates. An abbreviation and a full slug for the same business (`acme` vs `acme-plumbing`) are exactly the duplicate this step is here to catch.
2. **Create folder tree:**
   ```
   10 Clients/<client_name>/
   ├── Brand/
   │   ├── Context.md
   │   ├── Voice.md
   │   ├── Offers/
   │   ├── Personas/
   │   └── Competitors/
   ├── Integrations/
   │   ├── Meta.md
   │   ├── Google.md (if applicable)
   │   ├── Tracking.md
   │   └── DNS.md (if applicable)
   ├── Campaigns/
   ├── Roadmap/
   ├── Postmortems/
   ├── Proposals/
   └── Memory  → symlink to ~/.nxflo/clients/<client_slug>/memory/
   ```
3. **Create Memory symlink target:** `mkdir -p ~/.nxflo/clients/<client_slug>/memory/` + `ln -s` from client folder. If ~/.nxflo doesn't exist yet, initialize it.
4. **Seed stub files** with frontmatter + the 5-memory-domain structure:
   - `Brand/Context.md` — `{ type: client, status: stub, client: X }` + section stubs
   - `Brand/Voice.md` — stub referencing [[../../20 Product/Brand/Brand Voice]] as fallback
   - `Memory/MEMORY.md` — index file for the Memory folder
5. **Branch on `intake_mode`:**
   - **guided** → begin conversational intake. 5 memory domains, one at a time: Brand, Personas, Competitive, Operational, Offers. Each domain: 3–5 questions. Save answers to memory files as conversation proceeds.
   - **from-brief** → parse `brief_path` for each memory domain. Fill what's available. Mark gaps with `status: gap` in the relevant memory file.
   - **stub** → leave everything `status: stub`. Human will fill later.
6. **Call [[01-research]]** with `subject = "<client_name> competitive landscape"`, `client = <slug>`, `depth = deep` (if `industry` provided) or `standard`. Dossier lands in client's `Brand/Competitors/`.
7. **Fire [[05-canon-sync]]** scoped to the new client — make sure no canon claims contradict what intake captured.
8. **Call [[08-memory-consolidate]]** to cross-link new client memory to relevant canon + ops notes.
9. **Write onboarding summary** to `10 Clients/<client_name>/Roadmap/Stage 0 - Onboarding Complete.md`, linking to the vault's client launch playbook if it has one, so the new client folder is not orphaned.

## Output

- Fully populated client folder at `10 Clients/<client_name>/`
- Memory symlink pointing at `~/.nxflo/clients/<slug>/memory/`
- Stage 0 onboarding summary note
- Competitive research dossier in `Brand/Competitors/`

## Verification

- [ ] All 7 subfolders exist (Brand, Integrations, Campaigns, Roadmap, Postmortems, Proposals, Memory)
- [ ] `Memory` is a symlink, not a regular folder (`test -L` passes)
- [ ] Symlink target exists (`test -e` passes)
- [ ] All stub files have valid frontmatter with `client: <name>`
- [ ] `Roadmap/Stage 0 - Onboarding Complete.md` exists, with a link back to the vault's client launch playbook if it has one
- [ ] If `intake_mode: guided`, all 5 memory domains have entries (even if "no info yet" placeholder with `status: gap`)
- [ ] No unresolved wikilinks created by this skill

## Failure modes

- **Client already exists** (step 1 hit). Stop. Don't merge. Ask user: "Do you mean `<existing>` or is this a separate entity?"
- **~/.nxflo/ doesn't exist.** Initialize it: `mkdir -p ~/.nxflo/clients`. Log the initialization to Learnings.
- **Symlink creation fails** (permission, cross-device). Fall back to regular folder with explicit warning in `Memory/README.md`: "not symlinked — edits here won't sync to ~/.nxflo." Flag to the operator.
- **User abandons guided intake mid-way.** Save whatever's captured. Mark remaining domains `status: gap`. Don't discard partial input.
- **Brief parsing returns garbage** (`intake_mode: from-brief`). Fall back to `stub` mode + flag: "brief parsing yielded no structured data, stub created, human should review."

## Learnings Hook

On completion:

```yaml
skill: 06-client-onboard
client: <name>
intake_mode: <guided|from-brief|stub>
duration_seconds: <n>
memory_domains_filled: <count out of 5>
memory_domains_gapped: <count>
research_depth_used: <quick|standard|deep>
symlink_succeeded: <true|false>
pre-existing_conflict: <true if step 1 found ambiguity>
notable: <unexpected — client had pre-existing docs elsewhere, industry had no existing nxflo knowledge, intake style needed adjustment>
```

Tracking `memory_domains_gapped` across clients reveals the intake template's weaknesses — domains that consistently gap are under-prompted.

## See also

- [[01-research]] — competitive scan sub-step
- [[05-canon-sync]] — verifies no canon conflict with new client
- [[08-memory-consolidate]] — cross-links new memory to existing
- The vault's client launch playbook, if it has one — the human-operable counterpart
- [[../../20 Product/Canon/Use Cases]] §"Autonomous Client Onboarding"
