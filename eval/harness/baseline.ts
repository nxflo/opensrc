import { readFile, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import type { Baseline, BaselineCase, CaseDiff, CaseResult } from './types.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const BASELINE_PATH = join(HERE, '..', 'baseline.json')

// Widened from 0.15 → 0.25 after observing judge LLM variance on copywriter
// cases — scores routinely drift ±0.20 between identical runs even on the
// same code. The 0.70 absolute threshold is the real gate; this just absorbs
// noise so we don't ship-refresh-ship in a loop.
const DEFAULT_TOLERANCE = 0.25
const BASELINE_COMMENT = 'Frozen scores for each case ID. Eval runs compare against these and fail if any case regresses by more than `tolerance`. Refresh deliberately via `bun run eval:baseline` after a known-good run, then commit. Do not edit by hand.'

export async function loadBaseline(): Promise<Baseline | null> {
  if (!existsSync(BASELINE_PATH)) return null
  try {
    const raw = await readFile(BASELINE_PATH, 'utf-8')
    const parsed = JSON.parse(raw) as Baseline
    return parsed
  } catch {
    return null
  }
}

export async function writeBaseline(results: CaseResult[], tolerance: number = DEFAULT_TOLERANCE): Promise<string> {
  const cases: Record<string, BaselineCase> = {}
  // Sort by id so diffs in git stay readable
  const sorted = [...results].sort((a, b) => a.run.case.id.localeCompare(b.run.case.id))
  for (const r of sorted) {
    cases[r.run.case.id] = {
      medianScore: Number(r.medianScore.toFixed(2)),
      thresholdPassed: r.passed,
    }
  }
  const payload: Baseline = {
    '$comment': BASELINE_COMMENT,
    generatedAt: new Date().toISOString(),
    tolerance,
    cases,
  }
  const json = JSON.stringify(payload, null, 2) + '\n'
  await writeFile(BASELINE_PATH, json, 'utf-8')
  return BASELINE_PATH
}

export function computeDiffs(results: CaseResult[], baseline: Baseline | null): CaseDiff[] {
  const tol = baseline?.tolerance ?? DEFAULT_TOLERANCE
  const diffs: CaseDiff[] = results.map(r => {
    const id = r.run.case.id
    const current = r.medianScore
    if (!baseline || !baseline.cases[id]) {
      return { caseId: id, current, baseline: null, delta: 0, status: 'new' as const }
    }
    const base = baseline.cases[id].medianScore
    const delta = current - base
    let status: CaseDiff['status']
    if (delta < -tol) status = 'regressed'
    else if (delta > tol) status = 'improved'
    else status = 'stable'
    return { caseId: id, current, baseline: base, delta, status }
  })

  // Surface cases in baseline that didn't run this time (selective --case
  // runs intentionally exclude others; only flag if running the full suite).
  if (baseline && results.length > 1) {
    const seen = new Set(results.map(r => r.run.case.id))
    for (const id of Object.keys(baseline.cases)) {
      if (!seen.has(id)) {
        diffs.push({
          caseId: id,
          current: 0,
          baseline: baseline.cases[id].medianScore,
          delta: 0,
          status: 'missing',
        })
      }
    }
  }

  return diffs
}

export function hasRegressions(diffs: CaseDiff[]): boolean {
  return diffs.some(d => d.status === 'regressed')
}
