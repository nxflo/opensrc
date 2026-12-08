import { describe, expect, test } from 'bun:test'
import {
  getSafetyMetricsSnapshot,
  recordAuthMetric,
  recordInviteMetric,
  recordRouteErrorMetric,
  recordSchedulerClaim,
  recordSchedulerDispatch,
  recordSchedulerError,
  recordSchedulerTick,
  recordWorkflowRunBlocked,
  recordWorkflowRunFinished,
  recordWorkflowRunStarted,
  resetSafetyMetricsForTest,
} from '../src/core/observability/safetyMetrics.js'

describe('safety metrics', () => {
  test('records workflow, scheduler, invite, auth, and route counters', () => {
    resetSafetyMetricsForTest()

    recordWorkflowRunStarted('manual')
    recordWorkflowRunBlocked('schedule')
    recordWorkflowRunFinished('success')
    recordSchedulerTick()
    recordSchedulerClaim(2)
    recordSchedulerDispatch()
    recordSchedulerError()
    recordInviteMetric('issued')
    recordInviteMetric('expired')
    recordAuthMetric('loginSuccess')
    recordAuthMetric('exchangeFailure')
    recordRouteErrorMetric('/api/workflows/wf-1/run', 500)

    const metrics = getSafetyMetricsSnapshot()
    expect(metrics.workflowRuns.started).toBe(1)
    expect(metrics.workflowRuns.completed).toBe(1)
    expect(metrics.workflowRuns.blocked).toBe(1)
    expect(metrics.workflowRuns.byTrigger.manual).toBe(1)
    expect(metrics.workflowRuns.byTrigger['schedule:blocked']).toBe(1)
    expect(metrics.scheduler.claimed).toBe(2)
    expect(metrics.scheduler.dispatched).toBe(1)
    expect(metrics.scheduler.errors).toBe(1)
    expect(metrics.invites.issued).toBe(1)
    expect(metrics.invites.expired).toBe(1)
    expect(metrics.auth.loginSuccess).toBe(1)
    expect(metrics.auth.exchangeFailure).toBe(1)
    expect(metrics.routeErrors['workflows:500']).toBe(1)
  })
})
