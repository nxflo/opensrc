import type { RunStatus, RunTrigger } from '../workflows/types.js'

type CounterMap = Record<string, number>

interface SafetyMetrics {
  workflowRuns: {
    started: number
    completed: number
    failed: number
    cancelled: number
    blocked: number
    workspaceWriteConfirmed: number
    byTrigger: CounterMap
    byStatus: CounterMap
  }
  scheduler: {
    ticks: number
    claimed: number
    dispatched: number
    errors: number
  }
  invites: {
    issued: number
    consumed: number
    expired: number
    rejected: number
    inactiveWorkspace: number
  }
  auth: {
    loginSuccess: number
    loginFailure: number
    exchangeSuccess: number
    exchangeFailure: number
    refreshSuccess: number
    refreshFailure: number
  }
  routeErrors: CounterMap
}

const metrics: SafetyMetrics = {
  workflowRuns: {
    started: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    blocked: 0,
    workspaceWriteConfirmed: 0,
    byTrigger: {},
    byStatus: {},
  },
  scheduler: {
    ticks: 0,
    claimed: 0,
    dispatched: 0,
    errors: 0,
  },
  invites: {
    issued: 0,
    consumed: 0,
    expired: 0,
    rejected: 0,
    inactiveWorkspace: 0,
  },
  auth: {
    loginSuccess: 0,
    loginFailure: 0,
    exchangeSuccess: 0,
    exchangeFailure: 0,
    refreshSuccess: 0,
    refreshFailure: 0,
  },
  routeErrors: {},
}

function inc(target: CounterMap, key: string, amount = 1): void {
  target[key] = (target[key] ?? 0) + amount
}

function routeGroup(pathname: string): string {
  if (pathname.startsWith('/api/auth/')) return 'auth'
  if (pathname.startsWith('/api/admin/')) return 'admin'
  if (pathname.startsWith('/api/billing/')) return 'billing'
  if (pathname.startsWith('/api/workspace/')) return 'workspace'
  if (pathname.startsWith('/api/workflows')) return 'workflows'
  if (pathname.startsWith('/api/integrations/')) return 'integrations'
  if (pathname.startsWith('/api/intel/')) return 'intel'
  if (pathname.startsWith('/api/webhooks/')) return 'webhooks'
  if (pathname.startsWith('/api/')) return 'api_other'
  return 'static'
}

export function recordWorkflowRunStarted(trigger: RunTrigger): void {
  metrics.workflowRuns.started += 1
  inc(metrics.workflowRuns.byTrigger, trigger)
}

export function recordWorkflowRunFinished(status: RunStatus): void {
  inc(metrics.workflowRuns.byStatus, status)
  if (status === 'success') metrics.workflowRuns.completed += 1
  else if (status === 'cancelled') metrics.workflowRuns.cancelled += 1
  else if (status === 'failed') metrics.workflowRuns.failed += 1
}

export function recordWorkflowRunBlocked(trigger: RunTrigger): void {
  metrics.workflowRuns.blocked += 1
  inc(metrics.workflowRuns.byTrigger, `${trigger}:blocked`)
}

export function recordWorkflowWorkspaceWriteConfirmed(): void {
  metrics.workflowRuns.workspaceWriteConfirmed += 1
}

export function recordSchedulerTick(): void {
  metrics.scheduler.ticks += 1
}

export function recordSchedulerClaim(count: number): void {
  metrics.scheduler.claimed += Math.max(0, count)
}

export function recordSchedulerDispatch(): void {
  metrics.scheduler.dispatched += 1
}

export function recordSchedulerError(): void {
  metrics.scheduler.errors += 1
}

export function recordInviteMetric(status: 'issued' | 'consumed' | 'expired' | 'rejected' | 'inactiveWorkspace'): void {
  metrics.invites[status] += 1
}

export function recordAuthMetric(status: keyof SafetyMetrics['auth']): void {
  metrics.auth[status] += 1
}

export function recordRouteErrorMetric(pathname: string, status: number): void {
  if (status < 400) return
  inc(metrics.routeErrors, `${routeGroup(pathname)}:${status}`)
}

export function getSafetyMetricsSnapshot(): SafetyMetrics {
  return structuredClone(metrics)
}

export function resetSafetyMetricsForTest(): void {
  metrics.workflowRuns.started = 0
  metrics.workflowRuns.completed = 0
  metrics.workflowRuns.failed = 0
  metrics.workflowRuns.cancelled = 0
  metrics.workflowRuns.blocked = 0
  metrics.workflowRuns.workspaceWriteConfirmed = 0
  metrics.workflowRuns.byTrigger = {}
  metrics.workflowRuns.byStatus = {}
  metrics.scheduler.ticks = 0
  metrics.scheduler.claimed = 0
  metrics.scheduler.dispatched = 0
  metrics.scheduler.errors = 0
  metrics.invites.issued = 0
  metrics.invites.consumed = 0
  metrics.invites.expired = 0
  metrics.invites.rejected = 0
  metrics.invites.inactiveWorkspace = 0
  metrics.auth.loginSuccess = 0
  metrics.auth.loginFailure = 0
  metrics.auth.exchangeSuccess = 0
  metrics.auth.exchangeFailure = 0
  metrics.auth.refreshSuccess = 0
  metrics.auth.refreshFailure = 0
  metrics.routeErrors = {}
}
