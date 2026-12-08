import { claimDueWorkflows, upsertWorkflow } from '../storage/postgres/workflows.js'
import { executeWorkflow } from './runner.js'
import type { Workflow } from './types.js'
import {
  recordSchedulerClaim,
  recordSchedulerDispatch,
  recordSchedulerError,
  recordSchedulerTick,
} from '../observability/safetyMetrics.js'

const TICK_MS = 30_000 // 30s — matches scheduler granularity n8n free tier uses

let timer: ReturnType<typeof setTimeout> | null = null
let running = false

// Compute the next-run timestamp for a workflow's schedule_trigger node.
// Supports cron via a tiny parser (5-field: m h dom mon dow) — common cases
// only (numeric values, lists, ranges, *). Falls back to intervalMinutes.
export function computeNextRun(workflow: Workflow, from: Date = new Date()): string | null {
  const trigger = workflow.nodes.find(n => n.type === 'schedule_trigger')
  if (!trigger) return null
  const data = trigger.data as { cron?: string; intervalMinutes?: number }

  if (typeof data.intervalMinutes === 'number' && data.intervalMinutes > 0) {
    return new Date(from.getTime() + data.intervalMinutes * 60_000).toISOString()
  }
  if (typeof data.cron === 'string' && data.cron.trim()) {
    const next = nextCronFire(data.cron.trim(), from)
    return next ? next.toISOString() : null
  }
  return null
}

// Minimal cron parser: supports *, N, N,N,N, N-N. No step (/N), no @keywords.
// For anything more complex, callers should switch to intervalMinutes.
function nextCronFire(cron: string, from: Date): Date | null {
  const fields = cron.split(/\s+/)
  if (fields.length !== 5) return null

  const [mF, hF, domF, monF, dowF] = fields

  const minutes = parseField(mF, 0, 59)
  const hours = parseField(hF, 0, 23)
  const doms = parseField(domF, 1, 31)
  const months = parseField(monF, 1, 12)
  const dows = parseField(dowF, 0, 6)
  if (!minutes || !hours || !doms || !months || !dows) return null

  // Brute-force scan up to 366 days ahead. Cheap, correct, easy to read.
  const start = new Date(from.getTime() + 60_000) // start at next minute
  start.setSeconds(0, 0)
  for (let i = 0; i < 366 * 24 * 60; i++) {
    const t = new Date(start.getTime() + i * 60_000)
    if (
      minutes.has(t.getMinutes()) &&
      hours.has(t.getHours()) &&
      doms.has(t.getDate()) &&
      months.has(t.getMonth() + 1) &&
      dows.has(t.getDay())
    ) {
      return t
    }
  }
  return null
}

function parseField(field: string, min: number, max: number): Set<number> | null {
  const out = new Set<number>()
  for (const part of field.split(',')) {
    if (part === '*') {
      for (let n = min; n <= max; n++) out.add(n)
      continue
    }
    const range = part.match(/^(\d+)-(\d+)$/)
    if (range) {
      const a = Number(range[1])
      const b = Number(range[2])
      if (Number.isNaN(a) || Number.isNaN(b)) return null
      for (let n = a; n <= b; n++) {
        if (n < min || n > max) return null
        out.add(n)
      }
      continue
    }
    const n = Number(part)
    if (Number.isNaN(n) || n < min || n > max) return null
    out.add(n)
  }
  return out.size > 0 ? out : null
}

export async function tickScheduler(): Promise<{ fired: number; errors: number }> {
  if (running) return { fired: 0, errors: 0 }
  recordSchedulerTick()
  running = true
  let fired = 0
  let errors = 0
  try {
    const due = await claimDueWorkflows(computeNextRun)
    recordSchedulerClaim(due.length)
    for (const wf of due) {
      try {
        // Already claimed and rescheduled atomically by storage. Fire-and-forget;
        // runner persists its own state to nxflo_workflow_runs.
        void executeWorkflow({ workflow: wf, trigger: 'schedule', triggerData: {} })
          .catch((err) => {
            recordSchedulerError()
            console.error(`[workflow scheduler] run failed for ${wf.id}:`, err)
          })
        fired++
        recordSchedulerDispatch()
      } catch (err) {
        errors++
        recordSchedulerError()
        console.error(`[workflow scheduler] dispatch failed for ${wf.id}:`, err)
      }
    }
  } catch (err) {
    errors++
    recordSchedulerError()
    console.error('[workflow scheduler] tick failed:', err)
  } finally {
    running = false
  }
  return { fired, errors }
}

export function startScheduler(): void {
  if (timer) return
  const loop = async () => {
    await tickScheduler()
    timer = setTimeout(loop, TICK_MS)
  }
  timer = setTimeout(loop, TICK_MS)
}

export function stopScheduler(): void {
  if (timer) {
    clearTimeout(timer)
    timer = null
  }
}

// Convenience: when a workflow with schedule_trigger is saved, set next_run_at.
export async function rescheduleWorkflow(workflow: Workflow): Promise<void> {
  const next = computeNextRun(workflow)
  await upsertWorkflow({
    id: workflow.id,
    client: workflow.client,
    name: workflow.name,
    description: workflow.description,
    nodes: workflow.nodes,
    edges: workflow.edges,
    enabled: workflow.enabled,
    nextRunAt: next,
    lastValidatedPolicyVersion: workflow.lastValidatedPolicyVersion,
    lastPolicyValidatedAt: workflow.lastPolicyValidatedAt,
    lastPolicyFailures: workflow.lastPolicyFailures,
  })
}
