#!/usr/bin/env bun
import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { parse as parseYaml } from 'yaml'

type SkillFrontmatter = {
  name?: string
  skill_id?: string
  description?: string
  whenToUse?: string
  status?: string
}

type SkillUi = {
  displayName: string
  shortDescription: string
  defaultPrompt: string
}

const repoRoot = process.cwd()
const codexHome = process.env.CODEX_HOME || join(process.env.HOME || '.', '.codex')
const outDir = process.env.CODEX_SKILLS_DIR || join(codexHome, 'skills')

function nearestExistingDir(path: string): string {
  let current = path
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current) return current
    current = parent
  }
  return current
}

function ensureWritableOutDir(path: string): void {
  const target = existsSync(path) ? path : nearestExistingDir(path)
  try {
    accessSync(target, constants.W_OK)
  } catch {
    throw new Error(
      `Output directory is not writable: ${path}. Set CODEX_SKILLS_DIR to a writable directory before running skills:export.`,
    )
  }
}

const vaultUi: Record<string, SkillUi> = {
  '01-research': {
    displayName: 'nxflo 01 Research',
    shortDescription: 'Build sourced research dossiers',
    defaultPrompt: 'Use $nxflo-01-research to pull memory and web context into a sourced dossier.',
  },
  '02-campaign-produce': {
    displayName: 'nxflo 02 Campaign Produce',
    shortDescription: 'Produce campaign assets through QA',
    defaultPrompt: 'Use $nxflo-02-campaign-produce to turn a campaign brief into reviewed platform assets.',
  },
  '03-review': {
    displayName: 'nxflo 03 Review',
    shortDescription: 'Score assets before they ship',
    defaultPrompt: 'Use $nxflo-03-review to score marketing assets against brand, platform, and compliance rules.',
  },
  '04-capture': {
    displayName: 'nxflo 04 Capture',
    shortDescription: 'Normalize inputs into vault notes',
    defaultPrompt: 'Use $nxflo-04-capture to normalize a URL, file, or text blob into a routed vault note.',
  },
  '05-canon-sync': {
    displayName: 'nxflo 05 Canon Sync',
    shortDescription: 'Detect source and canon drift',
    defaultPrompt: 'Use $nxflo-05-canon-sync to reconcile canon notes with source code and captures.',
  },
  '06-client-onboard': {
    displayName: 'nxflo 06 Client Onboard',
    shortDescription: 'Bootstrap client memory and folders',
    defaultPrompt: 'Use $nxflo-06-client-onboard to create a new client workspace and seed memory.',
  },
  '07-deploy-check': {
    displayName: 'nxflo 07 Deploy Check',
    shortDescription: 'Wrap deploys with rollback safety',
    defaultPrompt: 'Use $nxflo-07-deploy-check before deploys or destructive cloud operations.',
  },
  '08-memory-consolidate': {
    displayName: 'nxflo 08 Memory Consolidate',
    shortDescription: 'Merge session findings into memory',
    defaultPrompt: 'Use $nxflo-08-memory-consolidate to dedupe and persist session findings.',
  },
  '09-postmortem': {
    displayName: 'nxflo 09 Postmortem',
    shortDescription: 'Review failures and surprises',
    defaultPrompt: 'Use $nxflo-09-postmortem to run a blameless review of an incident or failed task.',
  },
  '10-self-review': {
    displayName: 'nxflo 10 Self Review',
    shortDescription: 'Close the loop into Learnings',
    defaultPrompt: 'Use $nxflo-10-self-review to wrap a session and append structured learnings.',
  },
}

const runtimeSkillSummaries = [
  ['ab_test', 'Generate 2-8 copy variants while holding the offer fixed, varying one major axis, labeling each hypothesis, and recommending run order plus success metric.'],
  ['audit', 'Load paid performance, diagnose the top offer/audience/creative/funnel bottlenecks, score copy, and return prioritized weekly and monthly fixes.'],
  ['onboard', 'Parse new-workspace brand notes, save brand voice/persona/offer/competitor artifacts, mark assumptions, and optionally build a launch bundle.'],
  ['campaign', 'Run the team graph: research, campaign brief, Meta ads, email sequence, optional Google Search ads, then analyst review.'],
  ['content_engine', 'Run bulk content production: research, strategy/calendar, social posts, SEO/AEO pass, and brand compliance review.'],
  ['crisis', 'Coordinate urgent response: assess facts, evaluate ad pauses, draft public response, plan social replies, and check brand alignment.'],
  ['full_funnel', 'Build end-to-end activation: research, positioning, content, paid media, lifecycle email, SEO, tracking, brand review, and revenue forecast.'],
  ['launch', 'Coordinate launch work: competitive intel, PR plan, social sequence, paid launch, email sequence, and brand check.'],
  ['performance_review', 'Audit cross-channel performance: paid media, content, tracking integrity, funnel health, and revenue attribution.'],
  ['seo_index', 'Verify Search Console/Indexing API prerequisites, update sitemap, submit sitemap, request indexing, and report URL statuses.'],
]

const runtimeAgentSummaries = [
  ['general', 'Fallback worker for tasks that do not fit a specialist; no dedicated tool allowlist.'],
  ['researcher', 'Read-only fact finding, brand/platform/tracking scans, campaign/ad intelligence, and source-backed briefs.'],
  ['copywriter', 'Ad, email, SMS, landing page, social, and content copy production in brand voice.'],
  ['analyst', 'Performance diagnosis, copy scoring, brand/CTA/compliance review, and prioritized recommendations.'],
  ['media_buyer', 'Paid media planning, campaign setup, budgets, audiences, and ADCP-style execution planning.'],
  ['content_strategist', 'Editorial calendars, content plans, platform formats, and SEO/social content strategy.'],
  ['ops_engineer', 'Tracking, UTMs, GTM/GA4/CAPI, webhooks, and data pipeline reliability.'],
  ['seo_specialist', 'SEO, AEO/GEO, schema, indexing, page optimization, and search visibility work.'],
  ['lifecycle_manager', 'Lead scoring, drip campaigns, CRM automation, segmentation, and lifecycle messaging.'],
  ['product_marketer', 'Positioning, competitive intelligence, messaging architecture, and launch planning.'],
  ['social_manager', 'Social content, community response, platform-native post variants, and sentiment-aware sequencing.'],
  ['pr_specialist', 'PR strategy, announcements, crisis response, media angles, and public comms.'],
  ['brand_guardian', 'Brand voice, tone, visual/compliance checks, and final brand fit review.'],
  ['revops_analyst', 'Pipeline, attribution, spend, revenue forecasting, and RevOps diagnostics.'],
]

function yamlBlock(value: string): string {
  const normalized = value.replace(/\s+/g, ' ').trim()
  return `>-\n  ${normalized}`
}

function yamlQuote(value: string): string {
  return JSON.stringify(value)
}

function writeSkill(
  name: string,
  description: string,
  body: string,
  ui: SkillUi,
  extraFiles: Record<string, string> = {},
): void {
  const skillDir = join(outDir, name)
  const agentsDir = join(skillDir, 'agents')
  mkdirSync(agentsDir, { recursive: true })

  writeFileSync(
    join(skillDir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${yamlBlock(description)}\n---\n\n${body.trimEnd()}\n`,
  )

  writeFileSync(
    join(agentsDir, 'openai.yaml'),
    [
      'interface:',
      `  display_name: ${yamlQuote(ui.displayName)}`,
      `  short_description: ${yamlQuote(ui.shortDescription)}`,
      `  default_prompt: ${yamlQuote(ui.defaultPrompt)}`,
      '',
    ].join('\n'),
  )

  for (const [file, content] of Object.entries(extraFiles)) {
    const targetPath = join(skillDir, file)
    mkdirSync(dirname(targetPath), { recursive: true })
    writeFileSync(targetPath, `${content.trimEnd()}\n`)
  }
}

function exportVaultSkills(): string[] {
  const sourceDir = join(repoRoot, 'src/core/skills/vault-skills')
  const exported: string[] = []

  for (const file of readdirSync(sourceDir).filter((entry) => /^\d\d-.*\.md$/.test(entry)).sort()) {
    const sourcePath = join(sourceDir, file)
    const raw = readFileSync(sourcePath, 'utf8')
    const match = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
    if (!match) throw new Error(`${file}: missing frontmatter`)

    const fm = (parseYaml(match[1]) ?? {}) as SkillFrontmatter
    if (fm.status && fm.status !== 'live') continue

    const body = match[2].trimEnd()
    const skillId = fm.skill_id || basename(file, '.md')
    const codexName = `nxflo-${skillId}`
    const ui = vaultUi[skillId] || {
      displayName: codexName,
      shortDescription: (fm.description || skillId).slice(0, 64),
      defaultPrompt: `Use $${codexName} for the ${skillId} nxflo workflow.`,
    }

    const description = [
      fm.description,
      fm.whenToUse ? `Use when: ${fm.whenToUse}` : '',
      `Transferred from ${relative(repoRoot, sourcePath)} for Codex use on nxflo vault, agent, campaign, memory, deploy, review, postmortem, and canon workflows.`,
    ].filter(Boolean).join(' ')

    writeSkill(
      codexName,
      description,
      `# ${codexName}\n\nTransferred from the nxflo codebase skill source: \`${relative(repoRoot, sourcePath)}\`. Treat the embedded source below as the durable procedure unless repo-local files have newer instructions. When working inside the nxflo repository, inspect the source file before major edits because the app runtime uses that file as its own source of truth.\n\n${body}`,
      ui,
    )
    exported.push(codexName)
  }

  return exported
}

function exportRuntimeSkillMap(): string {
  const sourceDir = join(repoRoot, 'src/core/skills/builtin')
  const sources = readdirSync(sourceDir).filter((entry) => entry.endsWith('.ts')).sort()
  const sourceList = sources.map((file) => `- \`${relative(repoRoot, join(sourceDir, file))}\``).join('\n')
  const summaries = runtimeSkillSummaries.map(([name, summary]) => `- \`${name}\`: ${summary}`).join('\n')

  writeSkill(
    'nxflo-runtime-skills',
    'Use for nxflo TypeScript runtime skills and team graphs: ab_test, audit, onboard, campaign, content_engine, crisis, full_funnel, launch, performance_review, and seo_index. Transfer of src/core/skills/builtin skill behavior into Codex.',
    `# nxflo Runtime Skills\n\nTransferred from TypeScript built-in skill sources under \`src/core/skills/builtin/\`.\n\n## Skill Map\n\n${summaries}\n\n## Source Files\n\n${sourceList}\n\n## Workflow\n\n1. Match the user request to the smallest runtime skill that satisfies it.\n2. For team skills, preserve dependency order and handoff expectations from the source code.\n3. For inline skills, return the expected prompt/checklist behavior directly.\n4. When working inside this repo, inspect the current source file before changing behavior.\n5. Validate with \`bun run typecheck\` and relevant tests after code edits.\n\n## Hard Stops\n\n- Do not skip review gates for client-facing assets.\n- Do not publish or send externally visible work without explicit user confirmation.\n- Do not invent platform data; query status first and report missing integrations clearly.\n- Do not treat AEO/schema suggestions as guaranteed rankings or citations; ground them in current docs and visible content.`,
    {
      displayName: 'nxflo Runtime Skills',
      shortDescription: 'Use TypeScript runtime skill graphs',
      defaultPrompt: 'Use $nxflo-runtime-skills to route work through the nxflo built-in skill graph.',
    },
  )

  return 'nxflo-runtime-skills'
}

function exportAgentRoutingSkill(): string | null {
  const routingPath = join(repoRoot, 'agents/ROUTING.md')
  if (!existsSync(routingPath)) return null

  const configDir = join(repoRoot, 'agents/configs')
  const builtinDir = join(repoRoot, 'src/core/agents/builtin')
  const referenceSources = [
    routingPath,
    join(repoRoot, 'agents/README.md'),
    join(repoRoot, 'src/core/agents/types.ts'),
    join(repoRoot, 'src/core/agents/harness.ts'),
    join(repoRoot, 'src/core/agents/runner.ts'),
    join(repoRoot, 'src/core/teams/team.ts'),
    join(repoRoot, 'src/core/teams/taskQueue.ts'),
    join(repoRoot, 'src/core/teams/agentPool.ts'),
    join(repoRoot, 'src/core/teams/sharedMemory.ts'),
    join(repoRoot, 'src/core/teams/messageBus.ts'),
    join(repoRoot, 'src/core/workflows/runner.ts'),
    join(repoRoot, 'src/apps/daemon/agentRunner.ts'),
  ]

  const configFiles = existsSync(configDir)
    ? readdirSync(configDir).filter((entry) => entry.endsWith('.md')).sort().map((entry) => join(configDir, entry))
    : []
  const builtinFiles = existsSync(builtinDir)
    ? readdirSync(builtinDir).filter((entry) => entry.endsWith('.ts')).sort().map((entry) => join(builtinDir, entry))
    : []

  const references: Record<string, string> = {}
  for (const sourcePath of [...referenceSources, ...configFiles, ...builtinFiles]) {
    if (!existsSync(sourcePath)) continue
    const rel = relative(repoRoot, sourcePath)
    references[`references/${rel}`] = readFileSync(sourcePath, 'utf8')
  }

  const configList = configFiles.map((file) => `- \`${relative(repoRoot, file)}\``).join('\n')
  const builtinList = builtinFiles
    .map((file) => `- \`${basename(file, '.ts')}\`: \`references/${relative(repoRoot, file)}\``)
    .join('\n')
  const runtimeAgentList = runtimeAgentSummaries.map(([name, summary]) => `- \`${name}\`: ${summary}`).join('\n')

  writeSkill(
    'nxflo-agent-routing',
    'Use for deterministic nxflo sub-agent routing and agent harnessing: direct tool versus single specialist versus two-agent pipeline versus full team orchestration; specialist selection; agent config transfer; toolMode read_only or none; task dependency graphs; budget ceilings; Team, TaskQueue, AgentPool, SharedMemory, MessageBus, workflow agent nodes, and safe handoffs.',
    `# nxflo Agent Routing

Use this skill when a request sounds like specialist routing, deterministic sub-agents, team orchestration, agent harnessing, workflow agent nodes, campaign/audit/onboard pipelines, or "which agent should handle this?"

## Fast Routing Rule

1. Direct tool call for one data point, status check, save/list operation, or explicit external operation that the orchestrator can safely perform.
2. Single specialist for one focused task: research, write, score, configure, report, track, integrate, or operate workspace tools.
3. Two-agent pipeline when one specialist must gather context before another acts, such as researcher -> analyst or researcher -> copywriter.
4. Full team only for complete deliverables with dependency order, parallel channel production, or final review gates.

## Harness Contract

Runtime sub-agents are bounded workers, not autonomous operators.

- Default team tool mode is \`read_only\`; \`none\` is available for no-tool work.
- Team sub-agents do not receive full definition tools by default.
- \`agent\` and \`skill\` tools are blocked in read-only agent mode.
- Default task budget ceiling is \`$0.25\`; the team default max concurrency is \`3\`, max duration is 5 minutes, and max API calls is \`50\`.
- A sub-agent completes only its assigned task and returns the requested artifact or finding.
- It must not spawn agents, run skills, publish, save, send, deploy, mutate external systems, or claim final execution.
- If a write/save/send/deploy is requested inside a subtask, it returns the exact proposed action for orchestrator review.
- Dependency context is input, not permission to broaden scope.

## Runtime Agent Inventory

${runtimeAgentList}

## Repo Agent Configs

${configList}

## Built-In Runtime Sources

${builtinList}

## When To Load References

- Read \`references/agents/ROUTING.md\` for the exact route table and trigger phrasing.
- Read \`references/agents/configs/orchestrator.md\` before implementing or changing a team graph.
- Read the matching \`references/agents/configs/*.md\` file when the task names a configured repo agent.
- Read \`references/src/core/agents/harness.ts\` before changing harness wording, tool modes, or budget defaults.
- Read \`references/src/core/agents/runner.ts\` before changing agent resolution, tool allowlists, cost accounting, or model fallback behavior.
- Read \`references/src/core/teams/*.ts\` before changing dependency ordering, concurrency, shared memory, progress events, or failure cascade behavior.
- Read \`references/src/core/workflows/runner.ts\` before changing workflow agent nodes.
- Read \`references/src/apps/daemon/agentRunner.ts\` before changing daemon-side spawned agent execution.

## Guardrails

- Do not turn a simple direct tool operation into a team run.
- Do not skip platform/status checks before querying disconnected integrations.
- Do not let a sub-agent take externally visible action; keep those actions at the orchestrator/user-confirmed layer.
- Do not re-research if an intelligence brief or relevant task result is already in shared context.
- Preserve dependency order and failure propagation: downstream tasks depend on successful upstream task results.
- Validate routing changes with \`bun run typecheck\`, \`bun run smoke:skills\`, and targeted workflow/team tests when behavior changes.
`,
    {
      displayName: 'nxflo Agent Routing',
      shortDescription: 'Route deterministic sub-agents',
      defaultPrompt: 'Use $nxflo-agent-routing to select the smallest safe nxflo agent, pipeline, or team graph.',
    },
    references,
  )

  return 'nxflo-agent-routing'
}

function parseSkillMarkdown(sourcePath: string): { name: string; description: string; body: string } {
  const raw = readFileSync(sourcePath, 'utf8')
  const match = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
  if (!match) throw new Error(`${relative(repoRoot, sourcePath)}: missing frontmatter`)

  const fm = (parseYaml(match[1]) ?? {}) as SkillFrontmatter
  if (!fm.name) throw new Error(`${relative(repoRoot, sourcePath)}: missing skill name`)
  if (!fm.description) throw new Error(`${relative(repoRoot, sourcePath)}: missing skill description`)

  return {
    name: fm.name,
    description: fm.description,
    body: match[2].trim(),
  }
}

function exportSearchSchemaSkill(): string | null {
  const sourcePath = join(repoRoot, 'skills/nxflo-search-schema/SKILL.md')
  if (!existsSync(sourcePath)) return null

  const source = parseSkillMarkdown(sourcePath)
  writeSkill(
    source.name,
    source.description,
    `${source.body}\n\n## Repo Source\n\nExported from \`${relative(repoRoot, sourcePath)}\`. When schema, AEO, GBP, or rich-result guidance changes, update that repo source and run \`bun run skills:export\`.`,
    {
      displayName: 'nxflo Search Schema',
      shortDescription: 'Ground schema, AEO, and GBP decisions',
      defaultPrompt: 'Use $nxflo-search-schema to review structured data, AEO claims, or Google Business Profile decisions for nxflo.',
    },
  )

  return source.name
}

function exportCodexInitSkill(): string | null {
  const sourcePath = join(repoRoot, 'AGENTS.md')
  if (!existsSync(sourcePath)) return null
  const source = readFileSync(sourcePath, 'utf8').trim()

  writeSkill(
    'nxflo-codex-init',
    'Initialize Codex for the nxflo repository and persist operating knowledge. Use when the user asks for /init, init like Claude, orient yourself, make this persistent, make sure you can use skills, avoid being blind, refresh AGENTS.md, sync Codex skills, or verify nxflo repository instructions and skill availability.',
    `# nxflo Codex Init\n\nUse this skill as the Codex-side equivalent of Claude Code's \`/init\`. It orients Codex to the nxflo repo, refreshes transferable skills, and verifies the persistent handoff path between repo-local skill sources and \`~/.codex/skills\`.\n\n## Source Of Truth\n\n- Root Codex instructions: \`AGENTS.md\`\n- Agent-first codebase map: \`docs/AGENT_FIRST_ARCHITECTURE.md\`\n- Full repo architecture and command guide: \`docs/ARCHITECTURE.md\`\n- Agent routing: \`agents/ROUTING.md\`\n- Markdown skill sources: \`src/core/skills/vault-skills/*.md\`\n- TypeScript runtime skill sources: \`src/core/skills/builtin/*.ts\`\n- Agent routing and harness sources: \`agents/ROUTING.md\`, \`agents/configs/*.md\`, \`src/core/agents/*\`, and \`src/core/teams/*\`\n- Search/schema policy skill source: \`skills/nxflo-search-schema/SKILL.md\`\n- Skill exporter: \`scripts/export-codex-skills.ts\`\n- Skill validator: \`scripts/validate-codex-skills.ts\`\n\n## Procedure\n\n1. Confirm the current working directory is the nxflo repo. If not, locate it before making assumptions.\n2. Read \`AGENTS.md\` first. Use it as the lightweight persistent entrypoint.\n3. Read \`docs/AGENT_FIRST_ARCHITECTURE.md\` when the task needs whole-codebase orientation or agent-first architecture mapping.\n4. Read only the relevant sections of \`docs/ARCHITECTURE.md\` and \`agents/ROUTING.md\` based on the user's task.\n5. If skill persistence is stale or uncertain, run \`bun run skills:export\`.\n6. Confirm exported skills exist under \`~/.codex/skills\`, especially \`nxflo-01-research\` through \`nxflo-10-self-review\`, \`nxflo-runtime-skills\`, \`nxflo-agent-routing\`, \`nxflo-search-schema\`, and \`nxflo-codex-init\`.\n7. For confidence checks, prefer \`bun run skills:validate\`, \`bun run typecheck\`, and \`bun run smoke:skills\`.\n8. Report concise status: repo instructions found, skills exported, checks passed or skipped, and any unresolved persistence gap.\n\n## When To Use Other Skills\n\n- Use \`$nxflo-07-deploy-check\` before deploys, destructive cloud changes, or rollback-sensitive operations.\n- Use \`$nxflo-search-schema\` before schema, AEO/GEO, FAQPage, Organization, LocalBusiness, Product, or GBP work.\n- Use \`$nxflo-runtime-skills\` for TypeScript built-in skill and team graph behavior.\n- Use \`$nxflo-agent-routing\` before specialist selection, deterministic sub-agent work, team orchestration, workflow agent nodes, or harness/budget/tool-mode changes.\n- Use the numbered \`nxflo-01-*\` through \`nxflo-10-*\` skills for vault/campaign/canon/memory/postmortem workflows.\n\n## Guardrails\n\n- Do not deploy, publish, send email, delete data, rotate secrets, or take externally visible action during init.\n- Do not overwrite user changes or reset the worktree.\n- Do not load every long document by default; use \`rg\` and targeted reads.\n- Do not treat chat memory as persistence. If a durable rule matters, put it in \`AGENTS.md\`, a repo source file, or an exported skill.\n\n## Embedded Repo Init\n\n${source}`,
    {
      displayName: 'nxflo Codex Init',
      shortDescription: 'Initialize Codex for nxflo',
      defaultPrompt: 'Use $nxflo-codex-init to orient Codex in the nxflo repo and refresh transferable skills.',
    },
  )

  return 'nxflo-codex-init'
}

ensureWritableOutDir(outDir)
mkdirSync(outDir, { recursive: true })
const exported = [...exportVaultSkills(), exportRuntimeSkillMap()]
const agentRouting = exportAgentRoutingSkill()
if (agentRouting) exported.push(agentRouting)
const searchSchema = exportSearchSchemaSkill()
if (searchSchema) exported.push(searchSchema)
const codexInit = exportCodexInitSkill()
if (codexInit) exported.push(codexInit)

console.log(JSON.stringify({ outDir, exported }, null, 2))
