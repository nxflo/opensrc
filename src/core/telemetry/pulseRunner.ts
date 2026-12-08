import { getRecentErrors, type ErrorLogRow } from '../storage/postgres/errorLog.js'
import { listInvocations, type AgentInvocationRecord } from '../storage/postgres/agentInvocations.js'
import { listFeedback, type AgentFeedbackRow } from '../storage/postgres/feedback.js'
import {
  insertPulseRow,
  markPulseRows,
  PULSE_GLOBAL_CLIENT,
  type PulseRow,
} from '../storage/postgres/telemetryPulse.js'
import { listWorkspaces } from '../auth/workspaces.js'
import { isEmailEnabled, sendEmail } from '../integrations/email.js'
import { renderPulseDigestEmail } from '../integrations/emails/pulseDigest.js'
import { isAutoPostmortemEnabled, isTelemetryPulseEnabled } from '../../shared/config/featureFlags.js'

// The telemetry pulse — the "read" half of the feedback loop. Every 5 minutes
// it reads what the platform already records (error log, agent invocations,
// user feedback), reduces it to threshold findings with PURE code (no LLM, no
// model spend), writes deduped rows to nxflo_telemetry_pulse, and emails the
// operator about newly inserted alerts. Dedupe keys are time-bucketed so a
// sustained incident produces one alert per bucket, not one per tick.
//
// Same worker pattern as src/core/bookings/automationRunner.ts: module-level
// timer + re-entrancy guard + setTimeout re-arm; booted from webServer.ts.

const TICK_MS = 300_000 // 5 minutes
const LOOKBACK_ERRORS_MS = 60 * 60_000 // 1h
const LOOKBACK_INVOCATIONS_MS = 60 * 60_000 // 1h
const LOOKBACK_FEEDBACK_MS = 24 * 60 * 60_000 // 24h

const FAILURE_STATUSES = new Set(['failed', 'budget_exceeded'])

function envInt(key: string, fallback: number): number {
  const raw = Number(process.env[key])
  return Number.isInteger(raw) && raw > 0 ? raw : fallback
}

// Thresholds — env-overridable so an operator can tune without a deploy.
function thresholds(): { fiveXxPerRoute: number; agentFailures: number; negativeFeedback: number } {
  return {
    fiveXxPerRoute: envInt('NXFLO_PULSE_5XX_THRESHOLD', 10),
    agentFailures: envInt('NXFLO_PULSE_AGENT_FAIL_THRESHOLD', 3),
    negativeFeedback: envInt('NXFLO_PULSE_NEG_FEEDBACK_THRESHOLD', 3),
  }
}

let timer: ReturnType<typeof setTimeout> | null = null
let running = false

export interface PulseInputs {
  now: Date
  errors: ErrorLogRow[]
  invocationsByClient: Map<string, AgentInvocationRecord[]>
  negativeFeedbackByClient: Map<string, AgentFeedbackRow[]>
}

export interface PulseFinding {
  client: string // PULSE_GLOBAL_CLIENT for route-level findings
  dedupeKey: string
  summary: string
  metrics: Record<string, unknown>
  periodStart: string
  periodEnd: string
}

export interface PulseTickResult {
  findings: number
  inserted: number
  postmortemsQueued: number
  emailed: boolean
}

function hourBucket(now: Date): string {
  return now.toISOString().slice(0, 13) // e.g. 2026-06-12T18
}

function dayBucket(now: Date): string {
  return now.toISOString().slice(0, 10)
}

/**
 * Pure reduction of raw telemetry into threshold findings — the unit-test
 * surface. No I/O, no clock reads (now comes in), no LLM.
 */
export function computePulseFindings(inputs: PulseInputs): PulseFinding[] {
  const t = thresholds()
  const findings: PulseFinding[] = []
  const hour = hourBucket(inputs.now)
  const day = dayBucket(inputs.now)
  const periodEnd = inputs.now.toISOString()
  const hourStart = new Date(inputs.now.getTime() - LOOKBACK_ERRORS_MS).toISOString()
  const dayStart = new Date(inputs.now.getTime() - LOOKBACK_FEEDBACK_MS).toISOString()

  // 1. 5xx spikes by route (global — the error log isn't reliably workspace-scoped).
  const byRoute = new Map<string, number>()
  for (const err of inputs.errors) {
    if ((err.status ?? 0) < 500) continue
    const route = err.route ?? 'unknown'
    byRoute.set(route, (byRoute.get(route) ?? 0) + 1)
  }
  for (const [route, count] of byRoute) {
    if (count < t.fiveXxPerRoute) continue
    findings.push({
      client: PULSE_GLOBAL_CLIENT,
      dedupeKey: `5xx:${route}:${hour}`,
      summary: `${count} server errors on ${route} in the last hour`,
      metrics: { kind: '5xx_spike', route, count, threshold: t.fiveXxPerRoute },
      periodStart: hourStart,
      periodEnd,
    })
  }

  // 2. Agent failure streaks by (workspace, agentType).
  for (const [client, invocations] of inputs.invocationsByClient) {
    const failuresByType = new Map<string, AgentInvocationRecord[]>()
    for (const inv of invocations) {
      if (!FAILURE_STATUSES.has(inv.status)) continue
      const type = inv.agentType ?? 'unknown'
      const bucket = failuresByType.get(type) ?? []
      bucket.push(inv)
      failuresByType.set(type, bucket)
    }
    for (const [agentType, failures] of failuresByType) {
      if (failures.length < t.agentFailures) continue
      findings.push({
        client,
        dedupeKey: `agentfail:${agentType}:${hour}`,
        summary: `${failures.length} ${agentType} agent failures in the last hour`,
        metrics: {
          kind: 'agent_failure_streak',
          agentType,
          count: failures.length,
          threshold: t.agentFailures,
          invocationIds: failures.map((f) => f.id).slice(0, 20),
        },
        periodStart: hourStart,
        periodEnd,
      })
    }
  }

  // 3. Negative-feedback clusters by workspace (24h window).
  for (const [client, feedback] of inputs.negativeFeedbackByClient) {
    if (feedback.length < t.negativeFeedback) continue
    findings.push({
      client,
      dedupeKey: `negfb:${day}`,
      summary: `${feedback.length} negative ratings on agent outputs in the last 24h`,
      metrics: {
        kind: 'negative_feedback_cluster',
        count: feedback.length,
        threshold: t.negativeFeedback,
        sessions: [...new Set(feedback.map((f) => f.sessionId))].slice(0, 20),
      },
      periodStart: dayStart,
      periodEnd,
    })
  }

  return findings
}

/** Gather raw inputs. Each read fails soft to empty — a broken read must never kill the tick. */
async function gatherPulseInputs(now: Date): Promise<PulseInputs> {
  const errors = await getRecentErrors({
    sinceIso: new Date(now.getTime() - LOOKBACK_ERRORS_MS).toISOString(),
    minStatus: 500,
    limit: 500,
  }).catch(() => [] as ErrorLogRow[])

  const invocationsByClient = new Map<string, AgentInvocationRecord[]>()
  const negativeFeedbackByClient = new Map<string, AgentFeedbackRow[]>()
  const clients = await listWorkspaces()
    .then((rows) => [...new Set(rows.map((w) => w.client))])
    .catch(() => [] as string[])

  for (const client of clients) {
    const invocations = await listInvocations({
      workspaceId: client,
      since: new Date(now.getTime() - LOOKBACK_INVOCATIONS_MS),
      limit: 200,
    }).catch(() => [] as AgentInvocationRecord[])
    if (invocations.length) invocationsByClient.set(client, invocations)

    const negative = await listFeedback(client, {
      rating: -1,
      since: new Date(now.getTime() - LOOKBACK_FEEDBACK_MS).toISOString(),
      limit: 100,
    }).catch(() => [] as AgentFeedbackRow[])
    if (negative.length) negativeFeedbackByClient.set(client, negative)
  }

  return { now, errors, invocationsByClient, negativeFeedbackByClient }
}

export async function tickTelemetryPulse(now: Date = new Date()): Promise<PulseTickResult> {
  if (!isTelemetryPulseEnabled()) return { findings: 0, inserted: 0, postmortemsQueued: 0, emailed: false }
  if (running) return { findings: 0, inserted: 0, postmortemsQueued: 0, emailed: false }
  running = true
  try {
    const inputs = await gatherPulseInputs(now)
    const findings = computePulseFindings(inputs)

    const freshAlerts: PulseRow[] = []
    for (const finding of findings) {
      const result = await insertPulseRow({ ...finding, kind: 'alert' }).catch(() => null)
      if (result?.inserted) freshAlerts.push(result.row)
    }

    const freshTasks = await queuePostmortemTasks(findings, now)

    // One synthesis row per day — first tick of the day wins, the rest no-op.
    await insertPulseRow({
      client: PULSE_GLOBAL_CLIENT,
      kind: 'daily',
      dedupeKey: `daily:${dayBucket(now)}`,
      summary: dailySummary(inputs),
      metrics: {
        errors5xxLastHour: inputs.errors.length,
        workspacesWithFailures: inputs.invocationsByClient.size,
        workspacesWithNegativeFeedback: inputs.negativeFeedbackByClient.size,
      },
      periodStart: new Date(now.getTime() - LOOKBACK_FEEDBACK_MS).toISOString(),
      periodEnd: now.toISOString(),
    }).catch(() => null)

    const emailed = freshAlerts.length > 0 || freshTasks.length > 0
      ? await emailDigest(freshAlerts, freshTasks)
      : false
    if (emailed) {
      await markPulseRows([...freshAlerts, ...freshTasks].map((r) => r.id), 'notified').catch(() => 0)
    }
    return { findings: findings.length, inserted: freshAlerts.length, postmortemsQueued: freshTasks.length, emailed }
  } catch (err) {
    console.error('[telemetry pulse] tick failed:', err instanceof Error ? err.message : String(err))
    return { findings: 0, inserted: 0, postmortemsQueued: 0, emailed: false }
  } finally {
    running = false
  }
}

/**
 * Auto-postmortem: an agent failure streak also queues a postmortem TASK row
 * (max one per workspace+agentType per day). Deliberately not an unattended
 * agent run — the digest carries a ready-to-paste skill command and the
 * operator's paste routes through the existing skill machinery,
 * post-conditions included (D-016: scheduled LLM spend stays off).
 * Exported for tests; the tick is its only production caller.
 */
export async function queuePostmortemTasks(findings: PulseFinding[], now: Date): Promise<PulseRow[]> {
  if (!isAutoPostmortemEnabled()) return []
  const freshTasks: PulseRow[] = []
  for (const finding of findings) {
    if (finding.metrics.kind !== 'agent_failure_streak') continue
    const agentType = String(finding.metrics.agentType ?? 'unknown')
    const task = await insertPulseRow({
      client: finding.client,
      kind: 'postmortem_task',
      dedupeKey: `postmortem:${agentType}:${dayBucket(now)}`,
      summary: `Postmortem queued: ${finding.summary} (${finding.client})`,
      metrics: {
        kind: 'postmortem_task',
        incident: `${finding.summary} (workspace: ${finding.client})`,
        severity: 'p2',
        detectedAt: finding.periodEnd,
        agentType,
        evidence: finding.metrics.invocationIds ?? [],
      },
      periodStart: finding.periodStart,
      periodEnd: finding.periodEnd,
    }).catch(() => null)
    if (task?.inserted) {
      freshTasks.push(task.row)
      console.warn(`[telemetry pulse] postmortem queued — paste into chat:\n${buildPostmortemCommand(task.row)}`)
    }
  }
  return freshTasks
}

/**
 * Render the ready-to-paste chat command for a queued postmortem task. The
 * operator pastes this into chat; the orchestrator dispatches the existing
 * 09-postmortem vault skill through the normal resolve → post-conditions →
 * settle machinery. Exported for the digest email + tests.
 */
export function buildPostmortemCommand(task: PulseRow): string {
  const inputs = {
    incident: String(task.metrics.incident ?? task.summary),
    severity: String(task.metrics.severity ?? 'p2'),
    detected_at: String(task.metrics.detectedAt ?? task.periodEnd),
    evidence_paths: (Array.isArray(task.metrics.evidence) ? task.metrics.evidence : []).map(
      (id) => `nxflo_agent_invocations:${String(id)}`,
    ),
    ...(task.client !== PULSE_GLOBAL_CLIENT ? { client: task.client } : {}),
  }
  return `Run the 09-postmortem skill with inputs: ${JSON.stringify(inputs)}`
}

function dailySummary(inputs: PulseInputs): string {
  return [
    `${inputs.errors.length} 5xx in the last hour`,
    `${inputs.invocationsByClient.size} workspace(s) with agent activity incl. failures`,
    `${inputs.negativeFeedbackByClient.size} workspace(s) with negative feedback (24h)`,
  ].join(' · ')
}

/** Email is the operator notification channel — gated by the existing email
 *  config (no-op when Resend isn't configured) + an explicit recipient env. */
async function emailDigest(alerts: PulseRow[], postmortemTasks: PulseRow[] = []): Promise<boolean> {
  const to = process.env.NXFLO_PULSE_ALERT_EMAIL?.trim()
  if (!to || !isEmailEnabled()) return false
  const rendered = renderPulseDigestEmail({
    alerts,
    postmortems: postmortemTasks.map((task) => ({ task, command: buildPostmortemCommand(task) })),
  })
  const result = await sendEmail({
    to,
    subject: rendered.subject,
    html: rendered.html,
    text: rendered.text,
  }).catch(() => ({ ok: false }))
  return result.ok === true
}

export function startTelemetryPulse(): void {
  if (timer) return
  if (!isTelemetryPulseEnabled()) return
  const loop = async () => {
    await tickTelemetryPulse().catch((err) => console.error('[telemetry pulse] loop error:', err))
    timer = setTimeout(loop, TICK_MS)
  }
  timer = setTimeout(loop, TICK_MS)
}

export function stopTelemetryPulse(): void {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
}
