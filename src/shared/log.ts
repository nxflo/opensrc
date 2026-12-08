/**
 * shared/log.ts — Structured JSON logger with Cloud Logging severity mapping.
 *
 * In Cloud Run, any JSON line on stdout with a `severity` field is picked up
 * by Cloud Logging as a structured entry (no agent needed). Locally we pretty-
 * print unless NXFLO_LOG_JSON=1.
 *
 * Severities map to Cloud Logging's LogSeverity enum:
 *   DEBUG → 100, INFO → 200, NOTICE → 300, WARNING → 400, ERROR → 500, CRITICAL → 600
 *
 * Usage:
 *   import { log } from '../shared/log.js'
 *   log.info({ skill_id, workspace_id, turns_used }, 'skill_complete')
 *   log.error({ err }, 'dream_cycle_failed')
 */

type Severity = 'DEBUG' | 'INFO' | 'NOTICE' | 'WARNING' | 'ERROR' | 'CRITICAL'

const SEVERITY_ORDER: Record<Severity, number> = {
  DEBUG: 10,
  INFO: 20,
  NOTICE: 25,
  WARNING: 30,
  ERROR: 40,
  CRITICAL: 50,
}

function resolveMinLevel(): number {
  const raw = (process.env.NXFLO_LOG_LEVEL ?? '').toUpperCase()
  if (raw && raw in SEVERITY_ORDER) return SEVERITY_ORDER[raw as Severity]
  return process.env.NODE_ENV === 'production' ? SEVERITY_ORDER.INFO : SEVERITY_ORDER.DEBUG
}

const MIN_LEVEL = resolveMinLevel()
const JSON_MODE = process.env.NXFLO_LOG_JSON === '1' || process.env.K_SERVICE !== undefined

type Fields = Record<string, unknown>

function serializeError(err: unknown): Fields | undefined {
  if (err == null) return undefined
  if (err instanceof Error) {
    return {
      name: err.name,
      message: err.message,
      stack: err.stack,
      ...((err as Error & { code?: string }).code ? { code: (err as Error & { code?: string }).code } : {}),
    }
  }
  return { value: String(err) }
}

function emit(severity: Severity, fields: Fields, message: string): void {
  if (SEVERITY_ORDER[severity] < MIN_LEVEL) return
  const { err, ...rest } = fields
  const entry: Fields = {
    severity,
    message,
    timestamp: new Date().toISOString(),
    ...rest,
  }
  const errObj = serializeError(err)
  if (errObj) entry.error = errObj
  if (JSON_MODE) {
    process.stdout.write(JSON.stringify(entry) + '\n')
    return
  }
  const prefix = `[${severity.toLowerCase()}]`
  const body = Object.keys(rest).length > 0 ? ' ' + JSON.stringify(rest) : ''
  const errStr = errObj ? ` ${errObj.name}: ${errObj.message}` : ''
  process.stdout.write(`${prefix} ${message}${body}${errStr}\n`)
}

function wrap(severity: Severity) {
  return (fields: Fields | string, maybeMessage?: string): void => {
    if (typeof fields === 'string') {
      emit(severity, {}, fields)
      return
    }
    emit(severity, fields, maybeMessage ?? '')
  }
}

export const log = {
  debug: wrap('DEBUG'),
  info: wrap('INFO'),
  notice: wrap('NOTICE'),
  warn: wrap('WARNING'),
  error: wrap('ERROR'),
  critical: wrap('CRITICAL'),
}

export interface SkillInvocationEvent {
  skill_id: string
  workspace_id: string
  session_id?: string
  provenance?: string
  outcome: 'success' | 'verification_failed' | 'error' | 'budget_exhausted' | string
  turns_used: number
  duration_ms?: number
  cost_usd?: number
  failure_reason?: string
}

export function logSkillInvocation(ev: SkillInvocationEvent): void {
  const severity: Severity = ev.outcome === 'success' ? 'INFO' : 'WARNING'
  emit(severity, { event: 'skill_invocation', ...ev }, `skill ${ev.skill_id} ${ev.outcome}`)
}

export interface DreamCycleEvent {
  workspace_id?: string
  outcome: 'success' | 'budget_exhausted' | 'lock_held' | 'error' | string
  duration_ms?: number
  cost_usd?: number
  budget_ceiling_usd?: number
  failure_reason?: string
}

export function logDreamCycle(ev: DreamCycleEvent): void {
  const severity: Severity = ev.outcome === 'success' ? 'NOTICE' : 'ERROR'
  emit(severity, { event: 'dream_cycle', ...ev }, `dream cycle ${ev.outcome}`)
}

export interface BudgetEvent {
  workspace_id: string
  /** 'warn' = approaching (≥80%), 'breach' = cap hit, 'tier_deny' = tier BUDGET_BREACHED verdict. */
  kind: 'warn' | 'breach' | 'tier_deny'
  scope: 'session_monthly' | 'tier_monthly' | 'tier_daily'
  spent_usd: number
  cap_usd: number | null
  /** Present for tier_daily: invocation count */
  today_count?: number
  daily_cap?: number | null
}

/**
 * Emit a structured budget event. Drives the BUDGET_SPIKE log-based metric +
 * presence alert. A `breach` fires every time a caller hits the cap — the
 * alert is a log-count presence check, so rate is the signal the team sees.
 */
export function logBudgetEvent(ev: BudgetEvent): void {
  const severity: Severity = ev.kind === 'warn' ? 'NOTICE' : 'WARNING'
  emit(severity, { event: 'budget_event', ...ev }, `budget ${ev.kind} ${ev.scope} workspace=${ev.workspace_id}`)
}
