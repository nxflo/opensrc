import { mkdir, writeFile } from 'fs/promises'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import type { Baseline, CaseDiff, CaseResult } from './types.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPORTS_DIR = join(HERE, '..', 'reports')

function statusBadge(status: CaseDiff['status']): string {
  switch (status) {
    case 'regressed': return 'REGRESSED'
    case 'improved':  return 'IMPROVED'
    case 'new':       return 'NEW'
    case 'missing':   return 'NOT RUN'
    default:          return 'stable'
  }
}

function deltaCell(d: CaseDiff): string {
  if (d.status === 'new') return 'new'
  if (d.status === 'missing') return '—'
  const sign = d.delta >= 0 ? '+' : ''
  return `${sign}${d.delta.toFixed(2)}`
}

export function renderMarkdown(
  results: CaseResult[],
  diffs: CaseDiff[] = [],
  baseline: Baseline | null = null,
): string {
  const lines: string[] = []
  const total = results.length
  const passed = results.filter(r => r.passed).length
  const failed = total - passed
  const ts = new Date().toISOString()

  const diffByCase = new Map(diffs.map(d => [d.caseId, d]))
  const regressed = diffs.filter(d => d.status === 'regressed')
  const improved = diffs.filter(d => d.status === 'improved')
  const newCases = diffs.filter(d => d.status === 'new')
  const missing = diffs.filter(d => d.status === 'missing')

  lines.push(`# nxflo eval report — ${ts}`)
  lines.push('')
  lines.push(`**Total:** ${total}  **Passed (vs threshold):** ${passed}  **Failed (vs threshold):** ${failed}`)
  if (baseline) {
    lines.push(`**Baseline:** ${baseline.generatedAt} · tolerance ±${baseline.tolerance.toFixed(2)}`)
  } else {
    lines.push(`**Baseline:** none (run with \`--baseline\` to seed)`)
  }
  lines.push('')

  if (regressed.length > 0) {
    lines.push('## ⚠ Regressions')
    lines.push('')
    lines.push('| id | baseline | current | delta |')
    lines.push('|---|---|---|---|')
    for (const d of regressed) {
      lines.push(`| ${d.caseId} | ${d.baseline?.toFixed(2)} | ${d.current.toFixed(2)} | ${d.delta.toFixed(2)} |`)
    }
    lines.push('')
  }
  if (improved.length > 0) {
    lines.push('## ↑ Improvements (consider refreshing baseline)')
    lines.push('')
    lines.push('| id | baseline | current | delta |')
    lines.push('|---|---|---|---|')
    for (const d of improved) {
      lines.push(`| ${d.caseId} | ${d.baseline?.toFixed(2)} | ${d.current.toFixed(2)} | +${d.delta.toFixed(2)} |`)
    }
    lines.push('')
  }
  if (newCases.length > 0) {
    lines.push('## + New cases (not yet baselined)')
    lines.push('')
    for (const d of newCases) lines.push(`- ${d.caseId} (${d.current.toFixed(2)})`)
    lines.push('')
  }
  if (missing.length > 0) {
    lines.push('## − Missing from this run')
    lines.push('')
    for (const d of missing) lines.push(`- ${d.caseId} (baseline ${d.baseline?.toFixed(2)})`)
    lines.push('')
  }

  lines.push('## All cases')
  lines.push('')
  lines.push('| id | agent | current | baseline | delta | threshold | status |')
  lines.push('|---|---|---|---|---|---|---|')
  for (const r of results) {
    const d = diffByCase.get(r.run.case.id)
    const base = d?.baseline?.toFixed(2) ?? '—'
    const delta = d ? deltaCell(d) : 'n/a'
    const status = d ? statusBadge(d.status) : (r.passed ? 'pass' : 'fail')
    lines.push(
      `| ${r.run.case.id} | ${r.run.case.agentType} | ${r.medianScore.toFixed(2)} | ${base} | ${delta} | ${r.run.case.pass_threshold.toFixed(2)} | ${status} |`,
    )
  }
  lines.push('')
  for (const r of results) {
    const d = diffByCase.get(r.run.case.id)
    const status = d ? statusBadge(d.status) : (r.passed ? 'PASS' : 'FAIL')
    lines.push(`## ${r.run.case.id} — ${status}`)
    lines.push('')
    if (r.run.error) {
      lines.push('**Error:** ' + r.run.error)
      lines.push('')
      continue
    }
    lines.push('**Prompt:**')
    lines.push('```')
    lines.push(r.run.case.prompt)
    lines.push('```')
    lines.push('')
    lines.push('**Output:**')
    lines.push('```')
    lines.push(r.run.output)
    lines.push('```')
    lines.push('')
    lines.push('**Judge verdicts:**')
    for (const v of r.verdicts) {
      lines.push(`- score=${v.score.toFixed(2)} — ${v.reasoning}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

export async function writeReport(markdown: string): Promise<string> {
  await mkdir(REPORTS_DIR, { recursive: true })
  const ts = new Date().toISOString().replace(/[:.]/g, '-')
  const path = join(REPORTS_DIR, `${ts}.md`)
  await writeFile(path, markdown, 'utf-8')
  return path
}
