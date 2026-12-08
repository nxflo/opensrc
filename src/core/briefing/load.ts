/**
 * briefing/load.ts — Loads Today.md + Today.delta.md + memory_facts for injection
 * into the system prompt.
 *
 * Flag-gated by NXFLO_BRIEFING=1 (see callers). Default off until validated.
 *
 * Failure policy: any loader error returns an empty briefing string. Callers
 * MUST treat this module as best-effort — it never throws into the prompt path.
 */
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { withDbClient, isPostgresStorageEnabled } from '../storage/postgres/connection.js'
import { logSilentFallback } from '../observability/silentFallback.js'
import { getVaultRoot } from '../../shared/config/paths.js'

const todayPath = () => join(getVaultRoot(), '_daemon', 'Today.md')
const deltaPath = () => join(getVaultRoot(), '_daemon', 'Today.delta.md')

const MAX_TODAY_BYTES = 8 * 1024
const MAX_DELTA_LINES = 40
const MAX_MEMORY_FACTS = 50
const TODAY_STALE_HOURS = 48
// Hard cap on the rendered briefing block injected into the system prompt.
// Today.md alone can be 8 KB; delta + facts can push the total past 12 KB.
// Most of the agent's value is the headline numbers + delta tail; full
// Today.md is noise once the agent has loaded it once. Truncate to bound
// per-turn token cost (every turn pays for this).
const MAX_BRIEFING_BYTES = 3 * 1024

function safeRead(path: string, maxBytes: number): string | null {
  try {
    if (!existsSync(path)) {
      logSilentFallback({
        component: 'briefing.safeRead',
        reason: 'file_missing',
        context: { path },
      })
      return null
    }
    const content = readFileSync(path, 'utf8')
    return content.length > maxBytes ? content.slice(0, maxBytes) : content
  } catch (err) {
    logSilentFallback({
      component: 'briefing.safeRead',
      reason: 'read_error',
      context: { path, error: err instanceof Error ? err.message : String(err) },
    })
    return null
  }
}

function extractGeneratedAt(todayMd: string): Date | null {
  // Match unquoted or quoted ISO-ish timestamps. Strips optional wrapping
  // quotes and trailing YAML comment (`# note`).
  const match = todayMd.match(/^generated_at:\s*["']?([^\s"'#]+)["']?/m)
  if (!match) return null
  const d = new Date(match[1])
  return isNaN(d.valueOf()) ? null : d
}

function tailDelta(generatedAt: Date | null, maxLines: number): string {
  const raw = safeRead(deltaPath(), 32 * 1024)
  if (!raw) return ''
  const cutoff = generatedAt?.valueOf() ?? 0
  const lines: string[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    const tsMatch = line.match(/^(\d{4}-\d{2}-\d{2}T[^\s·]+)/)
    if (!tsMatch) continue // skip malformed lines explicitly
    const ts = new Date(tsMatch[1]).valueOf()
    if (isNaN(ts)) continue
    if (ts >= cutoff) lines.push(line)
  }
  return lines.slice(-maxLines).join('\n')
}

interface MemoryFactRow {
  domain: string
  key: string
  value: unknown
  confidence: string | null
  updated_at: string
}

async function loadMemoryFacts(workspaceId: string): Promise<MemoryFactRow[]> {
  if (!isPostgresStorageEnabled()) return []
  try {
    return await withDbClient(async (db) => {
      const result = await db.query<MemoryFactRow>(
        `SELECT domain, key, value, confidence::text, updated_at::text
         FROM nxflo_memory_facts
         WHERE workspace_id = $1
         ORDER BY updated_at DESC
         LIMIT $2`,
        [workspaceId, MAX_MEMORY_FACTS],
      )
      return result.rows
    })
  } catch (err) {
    logSilentFallback({
      component: 'briefing.loadMemoryFacts',
      reason: 'pg_query_failed',
      context: { workspace_id: workspaceId, error: err instanceof Error ? err.message : String(err) },
    })
    return []
  }
}

function renderMemoryFacts(rows: MemoryFactRow[]): string {
  if (rows.length === 0) return ''
  const byDomain = new Map<string, MemoryFactRow[]>()
  for (const r of rows) {
    const list = byDomain.get(r.domain) ?? []
    list.push(r)
    byDomain.set(r.domain, list)
  }
  const out: string[] = []
  for (const [domain, list] of byDomain) {
    out.push(`### ${domain}`)
    for (const r of list) {
      const val = typeof r.value === 'string' ? r.value : JSON.stringify(r.value)
      out.push(`- **${r.key}**: ${val}`)
    }
  }
  return out.join('\n')
}

export interface Briefing {
  today: string
  delta: string
  facts: string
  stale: boolean
  empty: boolean
}

export async function loadBriefing(workspaceId: string): Promise<Briefing> {
  const todayRaw = safeRead(todayPath(), MAX_TODAY_BYTES) ?? ''
  const generatedAt = todayRaw ? extractGeneratedAt(todayRaw) : null
  const stale = generatedAt
    ? Date.now() - generatedAt.valueOf() > TODAY_STALE_HOURS * 3600 * 1000
    : Boolean(todayRaw)
  const delta = tailDelta(generatedAt, MAX_DELTA_LINES)
  const factsRows = await loadMemoryFacts(workspaceId)
  const facts = renderMemoryFacts(factsRows)
  const empty = !todayRaw && !delta && !facts
  // Post-condition: surface briefing degradation. Empty = nothing loaded
  // (dream cycle didn't run OR mount is wrong OR PG is down OR fresh workspace).
  // Stale = Today.md older than 48h (dream cycle broken — the exact bug class
  // that hid for 5 weeks). Either case lets monitoring catch it without
  // breaking the prompt path.
  if (empty) {
    logSilentFallback({
      component: 'briefing.loadBriefing',
      reason: 'empty_briefing',
      context: { workspace_id: workspaceId, today_path_existed: !!todayRaw },
    })
  } else if (stale) {
    logSilentFallback({
      component: 'briefing.loadBriefing',
      reason: 'stale_briefing',
      context: {
        workspace_id: workspaceId,
        generated_at: generatedAt?.toISOString() ?? 'unknown',
        age_hours: generatedAt ? Math.round((Date.now() - generatedAt.valueOf()) / 3_600_000) : null,
      },
    })
  }
  return {
    today: todayRaw,
    delta,
    facts,
    stale,
    empty,
  }
}

export function renderBriefing(b: Briefing): string {
  if (b.empty) return ''
  const parts: string[] = ['## Daily Briefing']
  if (b.stale) parts.push('_(Today.md is stale — dream cycle may have failed)_')
  if (b.today) parts.push(b.today.trim())
  if (b.delta) parts.push('### Since briefing\n' + b.delta)
  if (b.facts) parts.push('## Structured Memory\n' + b.facts)
  const rendered = parts.join('\n\n')
  if (rendered.length <= MAX_BRIEFING_BYTES) return rendered
  // Hard cap. Leave room for the truncation marker. Suffix is grep-able.
  return rendered.slice(0, MAX_BRIEFING_BYTES - 40) + '\n\n_(briefing truncated)_'
}

export function isBriefingEnabled(): boolean {
  // Default-on as of 2026-05-28 — dream cycle has been live since 2026-04-23
  // (~5 weeks validated). Explicit NXFLO_BRIEFING=0 disables for break-glass.
  return process.env.NXFLO_BRIEFING !== '0'
}
