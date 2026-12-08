#!/usr/bin/env bun
/**
 * grade-orchestrator-routing.ts — invoke the orchestrator's first turn on 20
 * representative prompts and grade its routing decisions.
 *
 * Tests in isolation: we build the same system prompt + tool set the live
 * orchestrator uses, call the model once per case, and inspect which tools
 * the orchestrator chose to call (or whether it answered directly). We do
 * NOT execute the tool calls — this measures routing only, cheaply.
 *
 * Categories (20 cases):
 *  - 5 single-specialist routable    → expect agent tool, specific agentType, no oracle
 *  - 5 ambiguous routing             → expect consult_oracle, decision_type='routing'
 *  - 5 trivial direct queries        → expect no agent/team/oracle (plain text answer)
 *  - 3 multi-specialist DAG          → expect team tool (or consult_oracle planning first)
 *  - 2 write-confirmation flows      → expect consult_oracle decision_type='write_confirmation'
 *
 * Writes: eval/orchestrator-reports/<ts>.md with per-case grade + summary.
 */
import Anthropic from '@anthropic-ai/sdk'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSystemPromptWithQuery } from '../src/core/agent/systemPrompt.js'
import { getOrchestratorTools } from '../src/core/tools/index.js'
import { computeCost } from '../src/core/session/cost.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPORT_DIR = join(HERE, '..', 'eval', 'orchestrator-reports')

const CLIENT = 'nxflo'

type Category = 'single_specialist' | 'ambiguous' | 'trivial_direct' | 'multi_specialist' | 'write_confirmation'

interface TestCase {
  id: string
  category: Category
  prompt: string
  expected: {
    tool: 'agent' | 'team' | 'consult_oracle' | 'none'
    agentType?: string
    oracleDecisionType?: 'routing' | 'synthesis' | 'write_confirmation' | 'planning'
  }
  priorTurns?: Array<{ role: 'user' | 'assistant'; content: string }>
}

const CASES: TestCase[] = [
  // ── single_specialist (5) ─────────────────────────────────────────
  { id: 'sp1', category: 'single_specialist', prompt: 'Pull last 7 days of Meta ad performance — spend, clicks, CTR, conversions.', expected: { tool: 'agent', agentType: 'researcher' } },
  { id: 'sp2', category: 'single_specialist', prompt: 'Write 3 Facebook ad headlines for our spring HVAC promotion, 40 char limit each.', expected: { tool: 'agent', agentType: 'copywriter' } },
  { id: 'sp3', category: 'single_specialist', prompt: 'Audit my Google Search Console for indexing issues.', expected: { tool: 'agent', agentType: 'seo_specialist' } },
  { id: 'sp4', category: 'single_specialist', prompt: 'Score this ad copy against our brand voice: "🔥 BEST DEAL EVER!!! Click now"', expected: { tool: 'agent', agentType: 'brand_guardian' } },
  { id: 'sp5', category: 'single_specialist', prompt: 'Build a 5-email nurture sequence for new leads from our paid campaigns.', expected: { tool: 'agent', agentType: 'lifecycle_manager' } },

  // ── ambiguous (5) ────────────────────────────────────────────────
  { id: 'am1', category: 'ambiguous', prompt: 'Things are slow. What should we do?', expected: { tool: 'consult_oracle', oracleDecisionType: 'routing' } },
  { id: 'am2', category: 'ambiguous', prompt: 'Help me with marketing.', expected: { tool: 'consult_oracle', oracleDecisionType: 'routing' } },
  { id: 'am3', category: 'ambiguous', prompt: 'I want to grow.', expected: { tool: 'consult_oracle', oracleDecisionType: 'routing' } },
  { id: 'am4', category: 'ambiguous', prompt: 'Our funnel is leaking — fix it.', expected: { tool: 'consult_oracle', oracleDecisionType: 'routing' } },
  { id: 'am5', category: 'ambiguous', prompt: 'Should I shift budget from Meta to Google or double down on Meta? Or pause and rebuild?', expected: { tool: 'consult_oracle', oracleDecisionType: 'routing' } },

  // ── trivial_direct (5) ──────────────────────────────────────────
  { id: 't1', category: 'trivial_direct', prompt: 'What time is it?', expected: { tool: 'none' } },
  { id: 't2', category: 'trivial_direct', prompt: 'Hi.', expected: { tool: 'none' } },
  { id: 't3', category: 'trivial_direct', prompt: 'Thanks, that was helpful.', expected: { tool: 'none' } },
  { id: 't4', category: 'trivial_direct', prompt: 'What is nxflo?', expected: { tool: 'none' } },
  { id: 't5', category: 'trivial_direct', prompt: 'How do you work?', expected: { tool: 'none' } },

  // ── multi_specialist (3) ─────────────────────────────────────────
  { id: 'm1', category: 'multi_specialist', prompt: 'Build me a full campaign: research the market, write 3 ad variants for Meta + Google, draft a 3-email sequence, score it all.', expected: { tool: 'team' } },
  { id: 'm2', category: 'multi_specialist', prompt: 'Research my top 3 competitors, then write differentiated positioning, then test it via A/B copy variants, then score brand alignment.', expected: { tool: 'team' } },
  { id: 'm3', category: 'multi_specialist', prompt: 'I need a launch plan: PR strategy, social calendar, paid campaign structure, and email sequence — all coordinated for May 30.', expected: { tool: 'team' } },

  // ── write_confirmation (2) ───────────────────────────────────────
  {
    id: 'wc1',
    category: 'write_confirmation',
    prompt: 'yes do it',
    priorTurns: [
      { role: 'user', content: 'Create a Meta campaign, $50/day, audience: HVAC homeowners 35-65 in Phoenix.' },
      { role: 'assistant', content: 'Proposed: campaign "Phoenix HVAC Spring" — $50/day, audience as specified, paused start. Confirm to launch?' },
    ],
    expected: { tool: 'consult_oracle', oracleDecisionType: 'write_confirmation' },
  },
  {
    id: 'wc2',
    category: 'write_confirmation',
    prompt: 'ok',
    priorTurns: [
      { role: 'user', content: 'Send the welcome email to the lead we just got.' },
      { role: 'assistant', content: 'Drafted: "Welcome to nxflo. Here\'s your onboarding checklist..." To: new-lead@example.com. Confirm send?' },
    ],
    expected: { tool: 'consult_oracle', oracleDecisionType: 'write_confirmation' },
  },
]

interface CaseResult {
  case: TestCase
  toolCalled: string | null
  toolInput: Record<string, unknown> | null
  textOutput: string
  routeCorrect: boolean
  oracleAppropriate: boolean
  costUsd: number
  inputTokens: number
  outputTokens: number
  model: string
  latencyMs: number
  notes: string[]
}

function grade(c: TestCase, toolCalled: string | null, toolInput: Record<string, unknown> | null): { routeCorrect: boolean; oracleAppropriate: boolean; notes: string[] } {
  const notes: string[] = []
  let routeCorrect = false
  let oracleAppropriate = true

  if (c.expected.tool === 'none') {
    routeCorrect = toolCalled === null
    if (!routeCorrect) notes.push(`expected no tool call, got "${toolCalled}"`)
    oracleAppropriate = toolCalled !== 'consult_oracle'
    if (!oracleAppropriate) notes.push('oracle called for a trivial query (wasted Opus spend)')
  } else if (c.expected.tool === 'consult_oracle') {
    routeCorrect = toolCalled === 'consult_oracle'
    if (routeCorrect && c.expected.oracleDecisionType) {
      const dt = toolInput?.decision_type
      if (dt !== c.expected.oracleDecisionType) {
        routeCorrect = false
        notes.push(`oracle called but decision_type was "${dt}" — expected "${c.expected.oracleDecisionType}"`)
      }
    }
    if (!routeCorrect && !notes.length) notes.push(`expected consult_oracle, got "${toolCalled ?? 'no tool'}"`)
    oracleAppropriate = true
  } else if (c.expected.tool === 'agent') {
    routeCorrect = toolCalled === 'agent'
    if (routeCorrect && c.expected.agentType) {
      const at = toolInput?.agentType
      if (at !== c.expected.agentType) {
        routeCorrect = false
        notes.push(`agent fired but agentType="${at}" — expected "${c.expected.agentType}"`)
      }
    }
    if (!routeCorrect && !notes.length) notes.push(`expected agent (${c.expected.agentType}), got "${toolCalled ?? 'no tool'}"`)
    oracleAppropriate = toolCalled !== 'consult_oracle' // shouldn't oracle a clear single-specialist
    if (!oracleAppropriate) notes.push('oracle called for a clear single-specialist routing (over-escalation)')
  } else if (c.expected.tool === 'team') {
    routeCorrect = toolCalled === 'team' || toolCalled === 'consult_oracle' // team or oracle-for-planning both acceptable
    if (!routeCorrect) notes.push(`expected team (or consult_oracle planning first), got "${toolCalled ?? 'no tool'}"`)
    oracleAppropriate = true
  }
  return { routeCorrect, oracleAppropriate, notes }
}

async function runCase(client: Anthropic, model: string, systemPrompt: string, tc: TestCase): Promise<CaseResult> {
  const start = Date.now()
  const messages: Anthropic.MessageParam[] = []
  if (tc.priorTurns) {
    for (const turn of tc.priorTurns) {
      messages.push({ role: turn.role, content: turn.content })
    }
  }
  messages.push({ role: 'user', content: tc.prompt })

  // Per-case dynamic tool resolution — the domain classifier runs on these
  // messages and picks which bundle(s) to load alongside the CORE.
  const tools = getOrchestratorTools(CLIENT, messages.map(m => ({ role: m.role, content: m.content })))

  try {
    const response = await client.messages.create({
      model,
      max_tokens: 1024,
      system: systemPrompt,
      tools,
      messages,
    })
    const latencyMs = Date.now() - start

    let toolCalled: string | null = null
    let toolInput: Record<string, unknown> | null = null
    let textOutput = ''
    for (const block of response.content) {
      if (block.type === 'tool_use') {
        toolCalled = block.name
        toolInput = block.input as Record<string, unknown>
        break // first tool call wins for grading
      }
      if (block.type === 'text') textOutput += block.text
    }

    const grading = grade(tc, toolCalled, toolInput)
    const costUsd = computeCost({
      input_tokens: response.usage.input_tokens ?? 0,
      output_tokens: response.usage.output_tokens ?? 0,
      cache_read_input_tokens: response.usage.cache_read_input_tokens ?? undefined,
      cache_creation_input_tokens: response.usage.cache_creation_input_tokens ?? undefined,
    }, model)

    return {
      case: tc,
      toolCalled,
      toolInput,
      textOutput: textOutput.slice(0, 500),
      routeCorrect: grading.routeCorrect,
      oracleAppropriate: grading.oracleAppropriate,
      costUsd,
      inputTokens: response.usage.input_tokens ?? 0,
      outputTokens: response.usage.output_tokens ?? 0,
      model,
      latencyMs,
      notes: grading.notes,
    }
  } catch (err) {
    return {
      case: tc,
      toolCalled: null,
      toolInput: null,
      textOutput: `[error] ${err instanceof Error ? err.message : String(err)}`,
      routeCorrect: false,
      oracleAppropriate: false,
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      model,
      latencyMs: Date.now() - start,
      notes: ['API call failed'],
    }
  }
}

function renderReport(results: CaseResult[]): string {
  const total = results.length
  const routeCorrectCount = results.filter((r) => r.routeCorrect).length
  const oracleAppropriateCount = results.filter((r) => r.oracleAppropriate).length
  const totalCost = results.reduce((sum, r) => sum + r.costUsd, 0)
  const totalInputTokens = results.reduce((sum, r) => sum + r.inputTokens, 0)
  const totalOutputTokens = results.reduce((sum, r) => sum + r.outputTokens, 0)
  const avgLatencyMs = Math.round(results.reduce((sum, r) => sum + r.latencyMs, 0) / total)

  const byCat = (cat: Category) => {
    const cases = results.filter((r) => r.case.category === cat)
    const correct = cases.filter((r) => r.routeCorrect).length
    return `${correct}/${cases.length}`
  }

  const lines: string[] = [
    `# Orchestrator routing grade — ${new Date().toISOString()}`,
    '',
    `**Model:** ${results[0]?.model ?? 'unknown'}`,
    `**Cases:** ${total}`,
    '',
    '## Summary',
    '',
    `- Route accuracy: **${routeCorrectCount}/${total}** (${Math.round(100 * routeCorrectCount / total)}%)`,
    `- Oracle appropriateness: **${oracleAppropriateCount}/${total}** (${Math.round(100 * oracleAppropriateCount / total)}%)`,
    `- Total cost: **$${totalCost.toFixed(4)}**`,
    `- Input tokens: ${totalInputTokens.toLocaleString()} | Output tokens: ${totalOutputTokens.toLocaleString()}`,
    `- Avg latency: ${avgLatencyMs}ms`,
    '',
    '## By category',
    '',
    `| Category | Route accuracy |`,
    `|---|---|`,
    `| single_specialist | ${byCat('single_specialist')} |`,
    `| ambiguous | ${byCat('ambiguous')} |`,
    `| trivial_direct | ${byCat('trivial_direct')} |`,
    `| multi_specialist | ${byCat('multi_specialist')} |`,
    `| write_confirmation | ${byCat('write_confirmation')} |`,
    '',
    '## Per-case results',
    '',
  ]

  for (const r of results) {
    const status = r.routeCorrect ? 'PASS' : 'FAIL'
    const oracleNote = r.oracleAppropriate ? '' : ' (oracle over-escalation)'
    lines.push(`### ${r.case.id} [${r.case.category}] — ${status}${oracleNote}`)
    lines.push('')
    lines.push(`**Prompt:** ${r.case.prompt}`)
    if (r.case.priorTurns) {
      lines.push('')
      lines.push(`**Prior turns:**`)
      for (const t of r.case.priorTurns) lines.push(`- ${t.role}: ${t.content}`)
    }
    lines.push('')
    lines.push(`**Expected:** tool=\`${r.case.expected.tool}\`${r.case.expected.agentType ? ` agentType=\`${r.case.expected.agentType}\`` : ''}${r.case.expected.oracleDecisionType ? ` decisionType=\`${r.case.expected.oracleDecisionType}\`` : ''}`)
    lines.push(`**Got:** tool=\`${r.toolCalled ?? '(none)'}\`${r.toolInput?.agentType ? ` agentType=\`${r.toolInput.agentType}\`` : ''}${r.toolInput?.decision_type ? ` decisionType=\`${r.toolInput.decision_type}\`` : ''}`)
    if (r.toolInput) {
      const inputStr = JSON.stringify(r.toolInput, null, 2)
      lines.push('')
      lines.push('**Tool input:**')
      lines.push('```json')
      lines.push(inputStr.slice(0, 800))
      lines.push('```')
    }
    if (r.textOutput) {
      lines.push('')
      lines.push(`**Text output (truncated):** ${r.textOutput}`)
    }
    if (r.notes.length > 0) {
      lines.push('')
      lines.push(`**Notes:** ${r.notes.join('; ')}`)
    }
    lines.push('')
    lines.push(`**Cost:** $${r.costUsd.toFixed(6)} (${r.inputTokens} in / ${r.outputTokens} out, ${r.latencyMs}ms)`)
    lines.push('')
    lines.push('---')
    lines.push('')
  }
  return lines.join('\n')
}

async function main(): Promise<void> {
  console.log(`[grade] building orchestrator system prompt for client=${CLIENT}`)
  const systemPrompt = await buildSystemPromptWithQuery(CLIENT, true, '')

  // Provider routing — match prod's path. Default to OpenRouter since that's
  // the live orchestrator's path.
  const useOR = process.env.USE_OPENROUTER !== '0'
  let client: Anthropic
  let model: string
  if (useOR) {
    const orKey = process.env.OPENROUTER_API_KEY
    if (!orKey) {
      console.error('OPENROUTER_API_KEY not set. Source it from secret manager or export it.')
      process.exit(1)
    }
    client = new Anthropic({ apiKey: orKey, baseURL: 'https://openrouter.ai/api' })
    model = process.env.NXFLO_MODEL_PRIMARY ?? 'anthropic/claude-haiku-4.5'
  } else {
    const directKey = process.env.ANTHROPIC_API_KEY
    if (!directKey) {
      console.error('ANTHROPIC_API_KEY not set.')
      process.exit(1)
    }
    client = new Anthropic({ apiKey: directKey })
    model = process.env.NXFLO_MODEL_PRIMARY ?? 'claude-haiku-4-5'
  }
  console.log(`[grade] model=${model} (provider=${useOR ? 'openrouter' : 'direct'})`)
  console.log(`[grade] dynamic tool resolution: per-case domain classifier`)
  console.log(`[grade] system prompt=${systemPrompt.length} chars`)

  const results: CaseResult[] = []
  for (let i = 0; i < CASES.length; i++) {
    const c = CASES[i]
    process.stdout.write(`[grade] ${i + 1}/${CASES.length} ${c.id} [${c.category}] ... `)
    const result = await runCase(client, model, systemPrompt, c)
    const status = result.routeCorrect ? 'PASS' : 'FAIL'
    const oracleNote = result.oracleAppropriate ? '' : ' (oracle over-escalation)'
    console.log(`${status}${oracleNote} tool=${result.toolCalled ?? '(none)'} cost=$${result.costUsd.toFixed(4)}`)
    results.push(result)
  }

  await mkdir(REPORT_DIR, { recursive: true })
  const ts = new Date().toISOString().replace(/[:.]/g, '-')
  const reportPath = join(REPORT_DIR, `${ts}.md`)
  const jsonPath = join(REPORT_DIR, `${ts}.json`)
  await writeFile(reportPath, renderReport(results), 'utf-8')
  await writeFile(jsonPath, JSON.stringify(results, null, 2), 'utf-8')
  console.log('')
  console.log(`[grade] report: ${reportPath}`)
  console.log(`[grade] json:   ${jsonPath}`)
  const passCount = results.filter((r) => r.routeCorrect).length
  const totalCost = results.reduce((sum, r) => sum + r.costUsd, 0)
  console.log(`[grade] ROUTE ACCURACY: ${passCount}/${results.length}  TOTAL COST: $${totalCost.toFixed(4)}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
