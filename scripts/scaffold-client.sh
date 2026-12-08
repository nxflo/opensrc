#!/usr/bin/env bash
set -euo pipefail

# Usage: bash scripts/scaffold-client.sh <client-id> <display-name> <owner-email> <location> <output-dir>
# Example: bash scripts/scaffold-client.sh example-client "Example Co" "owner@example.com" "Anytown, ST" ./example-client

CLIENT_ID="${1:?Usage: scaffold-client.sh <client-id> <display-name> <owner-email> <location> <output-dir>}"
DISPLAY_NAME="${2:?Missing display name}"
OWNER_EMAIL="${3:?Missing owner email}"
LOCATION="${4:?Missing location}"
OUTPUT_DIR="${5:?Missing output directory}"

echo "▶ Scaffolding client workspace: ${CLIENT_ID} → ${OUTPUT_DIR}"

# Create directory structure
mkdir -p "${OUTPUT_DIR}/brand/personas"
mkdir -p "${OUTPUT_DIR}/brand/offers"
mkdir -p "${OUTPUT_DIR}/brand/competitors"
mkdir -p "${OUTPUT_DIR}/campaigns/active"
mkdir -p "${OUTPUT_DIR}/campaigns/archive"
mkdir -p "${OUTPUT_DIR}/content/ads"
mkdir -p "${OUTPUT_DIR}/content/email"
mkdir -p "${OUTPUT_DIR}/content/social"
mkdir -p "${OUTPUT_DIR}/content/landing-pages"
mkdir -p "${OUTPUT_DIR}/performance/reports"
mkdir -p "${OUTPUT_DIR}/performance/audits"
mkdir -p "${OUTPUT_DIR}/integrations"
mkdir -p "${OUTPUT_DIR}/sessions"
mkdir -p "${OUTPUT_DIR}/agents/configs"

# CLAUDE.md
cat > "${OUTPUT_DIR}/CLAUDE.md" << EOF
# CLAUDE.md — ${DISPLAY_NAME}

Client workspace for ${DISPLAY_NAME}. This file gives any agent full operational context.

## Client

| Field | Value |
|-------|-------|
| Business | ${DISPLAY_NAME} |
| Owner | ${OWNER_EMAIL} |
| Location | ${LOCATION} |
| nxflo client ID | \`${CLIENT_ID}\` |

## Folder Structure

\`\`\`
${CLIENT_ID}/
├── brand/
│   ├── voice.md              # Brand voice, tone, dos/donts
│   ├── context.md            # Full workstream context
│   ├── MEMORY.md             # Memory index
│   ├── personas/             # Buyer personas (1 file each)
│   ├── offers/               # Products/services with pricing
│   └── competitors/          # Competitive landscape
├── campaigns/
│   ├── active/               # Currently running campaigns
│   └── archive/              # Past campaigns and briefs
├── content/
│   ├── ads/                  # Ad copy (Meta, Google, etc.)
│   ├── email/                # Email sequences
│   ├── social/               # Social posts and calendars
│   └── landing-pages/        # Landing page copy
├── performance/
│   ├── reports/              # Ad performance snapshots
│   └── audits/               # Audit results
├── integrations/             # Platform configs and restrictions
├── sessions/                 # Conversation history
└── agents/configs/           # Agent orchestration configs
\`\`\`

## Agent Usage

1. **Read \`brand/voice.md\` first** — every piece of copy must match this voice
2. **Read \`brand/context.md\`** for business context, compliance, and system architecture
3. **Check \`brand/offers/\`** before writing copy — pricing must be accurate
4. **Check \`brand/personas/\`** to target the right audience
5. **Check \`integrations/\`** for platform-specific restrictions

## Agent Orchestration

### Research Tasks → **researcher** (read-only, 5 turns)
Collects brand context, ad data, compliance rules. Never generates content.

### Copy Production → **copywriter** (8 turns)
Produces ads, emails, social content. Enforces voice + character limits. 3+ variations.

### Quality Review → **analyst** (5 turns)
Scores against brand voice, compliance, CTAs, character limits. PASS/FAIL verdict.

### Full Campaign → **orchestrator**
researcher → copywriter (parallel channels) → analyst → revision if needed → final package

## Compliance

Add industry-specific compliance rules here.

## Services & Pricing

Add services and pricing here.
EOF

# Brand voice template
cat > "${OUTPUT_DIR}/brand/voice.md" << EOF
---
name: brand_voice
type: brand
updated: $(date -u +"%Y-%m-%dT%H:%M:%SZ")
---

## Voice & Tone
[Describe the brand voice, tone, and personality]

## Target Audience
[Describe the primary audience]

## Never Do
[List things the brand should never say or do]

## Example Copy
[Provide 3-4 examples of on-brand copy]
EOF

# Memory index
cat > "${OUTPUT_DIR}/brand/MEMORY.md" << EOF
# ${CLIENT_ID} Brand Memory

- [Brand Voice](voice.md) — Voice, tone, and restrictions
EOF

# Context template
cat > "${OUTPUT_DIR}/brand/context.md" << EOF
# ${DISPLAY_NAME} — Workstream Context

## Business
- **Owner:** ${OWNER_EMAIL}
- **Location:** ${LOCATION}

## Services
[List services and pricing]

## Lead Flow
[Describe how leads come in and get processed]

## Key IDs
| Resource | Identifier |
|----------|-----------|
| GCP Project | pending |
| GTM Container | pending |
| GA4 Property | pending |
| Meta Pixel | pending |
EOF

# Agent configs
cat > "${OUTPUT_DIR}/agents/configs/researcher.md" << EOF
---
agent: researcher
maxTurns: 5
readOnly: true
---

You are the ${CLIENT_ID} Research Agent.

## On every invocation:
1. Read brand/voice.md for tone and restrictions
2. Read brand/context.md for business context
3. Read brand/personas/ for target audience
4. Read brand/offers/ for services and pricing
5. Read brand/competitors/ for positioning
6. Check performance/reports/ for latest data

## Output: structured intelligence brief (under 500 words)
## Rules: never generate content, never invent data
EOF

cat > "${OUTPUT_DIR}/agents/configs/copywriter.md" << EOF
---
agent: copywriter
maxTurns: 8
---

You are the ${CLIENT_ID} Copywriter Agent.

## Before writing:
1. Read researcher's intelligence brief (passed as context)
2. If no brief, read brand/voice.md directly

## Platform specs:
- Meta primary text: 125 chars before "See more"
- Meta headline: 27 chars
- Google headline: 30 chars
- Email subject: 40 chars
- SMS: 160 chars

## Rules:
- Always produce 3+ variations
- Label each with angle/hypothesis
- Include character counts
- Single clear CTA per piece
EOF

cat > "${OUTPUT_DIR}/agents/configs/analyst.md" << EOF
---
agent: analyst
maxTurns: 5
---

You are the ${CLIENT_ID} Quality Analyst Agent.

## Scoring:
1. Brand voice compliance (0-10)
2. Compliance check (PASS/FAIL)
3. CTA effectiveness (0-10)
4. Character limits (PASS/FAIL)
5. Persona alignment (0-10)

## Rules:
- Never rewrite — only score and recommend
- Compliance failures = automatic FAIL
- PASS threshold: overall >= 7
EOF

cat > "${OUTPUT_DIR}/agents/configs/orchestrator.md" << EOF
---
agent: orchestrator
type: coordinator
---

You are the ${CLIENT_ID} Campaign Orchestrator.

## Workflow:
1. Spawn researcher → collect intelligence brief
2. Pass brief to copywriter → produce assets (parallel where possible)
3. Pass assets to analyst → score and review
4. If FAIL → return to copywriter with feedback
5. If PASS → assemble final package

## Efficiency:
- Don't re-run researcher if brief exists this session
- Parallelize multi-channel copywriter tasks
- Skip analyst for internal notes
EOF

# Integrations templates
cat > "${OUTPUT_DIR}/integrations/meta.md" << EOF
---
platform: meta
status: planned
---

**Account:** Pending
**Pixel ID:** Pending
**CAPI:** Pending
EOF

cat > "${OUTPUT_DIR}/integrations/tracking.md" << EOF
---
platform: tracking
status: planned
---

**GTM Container:** Pending
**GA4 Property:** Pending
**Meta Pixel:** Pending
EOF

# .gitignore
cat > "${OUTPUT_DIR}/.gitignore" << EOF
node_modules/
dist/
.DS_Store
.env
.env.local
EOF

echo "✓ Client workspace scaffolded at ${OUTPUT_DIR}"
echo "  Next: fill in brand/voice.md, brand/context.md, add personas and offers"
