import Anthropic from '@anthropic-ai/sdk'
import { readFile, readdir } from 'fs/promises'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { getApiKey } from '../../src/shared/config/index.js'
import { runCase } from './runCase.js'
import { judgeWithSamples, median } from './judge.js'
import { renderMarkdown, writeReport } from './report.js'
import { computeDiffs, hasRegressions, loadBaseline, writeBaseline } from './baseline.js'
import type { EvalCase, CaseResult } from './types.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const CASES_DIR = join(HERE, '..', 'cases')

async function loadCases(filter?: string): Promise<EvalCase[]> {
  const files = await readdir(CASES_DIR)
  const cases: EvalCase[] = []
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    const raw = await readFile(join(CASES_DIR, file), 'utf-8')
    const parsed = JSON.parse(raw) as EvalCase
    // A stray non-case JSON in this dir used to build an empty Messages request
    // and crash the report renderer, failing the whole ship pipeline at layer 7.
    if (!parsed.id || !parsed.agentType) {
      console.warn(`[eval] skipping ${file}: not an agent eval case (missing id/agentType)`)
      continue
    }
    if (filter && parsed.id !== filter) continue
    cases.push(parsed)
  }
  return cases
}

function parseArgs(argv: string[]): { caseId?: string; refreshBaseline: boolean } {
  let caseId: string | undefined
  const idx = argv.indexOf('--case')
  if (idx >= 0 && argv[idx + 1]) caseId = argv[idx + 1]
  const refreshBaseline = argv.includes('--baseline') || argv.includes('--update-baseline')
  return { caseId, refreshBaseline }
}

async function main(): Promise<void> {
  const { caseId, refreshBaseline } = parseArgs(process.argv.slice(2))
  const useOpenRouter = process.env.USE_OPENROUTER === '1'
  let anthropic: Anthropic
  if (useOpenRouter) {
    const orKey = process.env.OPENROUTER_API_KEY
    if (!orKey) {
      console.error('[eval] USE_OPENROUTER=1 but OPENROUTER_API_KEY is not set')
      process.exit(2)
    }
    const baseURL = process.env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api'
    anthropic = new Anthropic({ apiKey: orKey, baseURL })
  } else {
    const apiKey = await getApiKey()
    if (!apiKey) {
      console.error('[eval] no Anthropic API key found (env ANTHROPIC_API_KEY or ~/.nxflo/config.json)')
      process.exit(2)
    }
    anthropic = new Anthropic({ apiKey })
  }
  const cases = await loadCases(caseId)
  if (cases.length === 0) {
    console.error(`[eval] no cases found${caseId ? ` matching id=${caseId}` : ''}`)
    process.exit(2)
  }

  console.log(`[eval] running ${cases.length} case(s)`)
  const results: CaseResult[] = []

  for (const evalCase of cases) {
    console.log(`[eval] → ${evalCase.id} (agent=${evalCase.agentType})`)
    const run = await runCase(anthropic, evalCase)
    if (run.error) {
      console.log(`[eval]   error: ${run.error}`)
      results.push({ run, verdicts: [], medianScore: 0, passed: false })
      continue
    }
    const samples = evalCase.judge_samples ?? 3
    const verdicts = await judgeWithSamples(anthropic, evalCase, run.output, samples)
    const medianScore = median(verdicts.map(v => v.score))
    const passed = medianScore >= evalCase.pass_threshold
    console.log(
      `[eval]   median=${medianScore.toFixed(2)} threshold=${evalCase.pass_threshold.toFixed(2)} → ${passed ? 'PASS' : 'FAIL'}`,
    )
    results.push({ run, verdicts, medianScore, passed })
  }

  const baseline = await loadBaseline()
  const diffs = computeDiffs(results, baseline)
  const regressed = hasRegressions(diffs)

  const markdown = renderMarkdown(results, diffs, baseline)
  const reportPath = await writeReport(markdown)
  console.log(`\n[eval] report: ${reportPath}`)

  if (regressed) {
    console.log('\n[eval] REGRESSIONS:')
    for (const d of diffs.filter(x => x.status === 'regressed')) {
      console.log(`  ${d.caseId}: ${d.current.toFixed(2)} (was ${d.baseline?.toFixed(2)}, delta ${d.delta.toFixed(2)})`)
    }
  }

  if (refreshBaseline) {
    if (regressed) {
      console.error('\n[eval] refusing to refresh baseline while regressions present.')
      console.error('[eval] resolve regressions first, or pass --baseline --force to override.')
      const force = process.argv.includes('--force')
      if (!force) process.exit(1)
    }
    const path = await writeBaseline(results)
    console.log(`[eval] baseline written: ${path}`)
    process.exit(0)
  }

  // Exit code is gated on regression vs baseline, NOT on absolute pass_threshold.
  // The threshold remains informational so individual case authors can call out
  // "this case should be ≥ 0.7," but a stable-but-failing case (e.g. a known
  // bug we haven't fixed yet) doesn't break CI on every PR.
  process.exit(regressed ? 1 : 0)
}

main().catch((err) => {
  console.error('[eval] fatal:', err)
  process.exit(2)
})
