import { describe, expect, test } from 'bun:test'
import { executeWorkflow } from '../src/core/workflows/runner.js'
import { claimDueWorkflows, upsertWorkflow } from '../src/core/storage/postgres/workflows.js'
import { getNodeCatalog } from '../src/core/workflows/nodeCatalog.js'
import { CURRENT_WORKFLOW_POLICY_VERSION, validateWorkflowForConfiguredTriggers } from '../src/core/workflows/policy.js'
import type { Workflow } from '../src/core/workflows/types.js'

function baseWorkflow(nodes: Workflow['nodes'], edges: Workflow['edges']): Workflow {
  const now = new Date().toISOString()
  return {
    id: crypto.randomUUID(),
    client: `workflow_policy_${crypto.randomUUID()}`,
    name: 'Policy probe',
    enabled: true,
    nodes,
    edges,
    createdAt: now,
    updatedAt: now,
  }
}

function saveCampaignNode(id = 'save'): Workflow['nodes'][number] {
  return {
    id,
    type: 'tool',
    position: { x: 0, y: 120 },
    data: {
      tool: 'save_campaign',
      input: {
        name: 'Policy Test',
        type: 'brief',
        content: 'Safe test content',
      },
    },
  }
}

function externalWriteRoutine(connectors: string[]): Workflow {
  return baseWorkflow([
    { id: 'trigger', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { intervalMinutes: 60 } },
    {
      id: 'agent',
      type: 'agent_call',
      position: { x: 0, y: 120 },
      data: {
        agentType: 'lifecycle_manager',
        description: 'Send a digest',
        prompt: 'Email yesterday\'s lead digest.',
        toolMode: 'external_write',
        connectors,
        budgetCeilingUsd: 0.5,
      },
    },
  ], [{ id: 'e1', source: 'trigger', target: 'agent' }])
}

function restoreEnv(key: string, prev: string | undefined): void {
  if (prev === undefined) delete process.env[key]
  else process.env[key] = prev
}

describe('workflow policy', () => {
  test('catalog exposes risk metadata for workflow nodes', () => {
    const catalog = getNodeCatalog()
    expect(catalog.find(node => node.kind === 'tool' && node.tool === 'list_campaigns')?.risk).toBe('read')
    expect(catalog.find(node => node.kind === 'tool' && node.tool === 'save_campaign')?.risk).toBe('workspace_write')
    expect(catalog.find(node => node.kind === 'tool' && node.tool === 'crm_pipeline')?.risk).toBe('read')
    expect(catalog.find(node => node.kind === 'tool' && node.tool === 'crm_create_deal')?.risk).toBe('workspace_write')
    expect(catalog.find(node => node.kind === 'tool' && node.tool === 'adcp_get_products')?.risk).toBe('read')
    expect(catalog.find(node => node.kind === 'tool' && node.tool === 'adcp_build_media_plan')?.risk).toBe('read')
    expect(catalog.find(node => node.kind === 'tool' && node.tool === 'webhook_send')?.risk).toBe('external_write')
    expect(catalog.find(node => node.kind === 'tool' && node.tool === 'meta_ads_create_campaign')?.risk).toBe('external_write')
  })

  test('scheduled workflows cannot run workspace-write tools', async () => {
    const workflow = baseWorkflow([
      { id: 'trigger', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { intervalMinutes: 5 } },
      saveCampaignNode(),
    ], [
      { id: 'e1', source: 'trigger', target: 'save' },
    ])

    const run = await executeWorkflow({ workflow, trigger: 'schedule', triggerData: {} })
    expect(run.status).toBe('failed')
    expect(run.policyVersion).toBe(CURRENT_WORKFLOW_POLICY_VERSION)
    expect(run.policyFailures?.join('\n')).toContain('save_campaign')
    expect(run.error).toContain('Workflow policy blocked this run')
    expect(run.error).toContain('save_campaign')
  })

  test('scheduled read-only agent workflows pass policy', () => {
    const workflow = baseWorkflow([
      { id: 'trigger', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { intervalMinutes: 5 } },
      {
        id: 'agent',
        type: 'agent_call',
        position: { x: 0, y: 120 },
        data: {
          agentType: 'researcher',
          description: 'Daily research brief',
          prompt: 'Summarize workspace context.',
          toolMode: 'read_only',
          budgetCeilingUsd: 0.25,
        },
      },
    ], [
      { id: 'e1', source: 'trigger', target: 'agent' },
    ])

    const validation = validateWorkflowForConfiguredTriggers(workflow)

    expect(validation.policyVersion).toBe(CURRENT_WORKFLOW_POLICY_VERSION)
    expect(validation.failures).toEqual([])
  })

  test('scheduled read-only agent workflows require a per-run budget ceiling', () => {
    const workflow = baseWorkflow([
      { id: 'trigger', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { intervalMinutes: 5 } },
      {
        id: 'agent',
        type: 'agent_call',
        position: { x: 0, y: 120 },
        data: {
          agentType: 'researcher',
          description: 'Daily research brief',
          prompt: 'Summarize workspace context.',
          toolMode: 'read_only',
        },
      },
    ], [
      { id: 'e1', source: 'trigger', target: 'agent' },
    ])

    const validation = validateWorkflowForConfiguredTriggers(workflow)

    expect(validation.failures.join('\n')).toContain('budgetCeilingUsd')
  })

  test('scheduled default agent workflows remain blocked until tool mode is explicit', () => {
    const workflow = baseWorkflow([
      { id: 'trigger', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { intervalMinutes: 5 } },
      {
        id: 'agent',
        type: 'agent_call',
        position: { x: 0, y: 120 },
        data: {
          agentType: 'copywriter',
          description: 'Draft assets',
          prompt: 'Create campaign assets.',
          budgetCeilingUsd: 0.25,
        },
      },
    ], [
      { id: 'e1', source: 'trigger', target: 'agent' },
    ])

    const validation = validateWorkflowForConfiguredTriggers(workflow)

    expect(validation.failures.join('\n')).toContain('schedule: agent_call')
  })

  test('manual workspace-write tools require explicit confirmation', async () => {
    const workflow = baseWorkflow([
      { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      saveCampaignNode(),
    ], [
      { id: 'e1', source: 'trigger', target: 'save' },
    ])

    const denied = await executeWorkflow({ workflow, trigger: 'manual', triggerData: {} })
    expect(denied.status).toBe('failed')
    expect(denied.error).toContain('explicit confirmation')

    const allowed = await executeWorkflow({ workflow, trigger: 'manual', triggerData: {}, allowWorkspaceWrites: true })
    expect(allowed.status).toBe('success')
    expect(allowed.policyVersion).toBe(CURRENT_WORKFLOW_POLICY_VERSION)
    expect(allowed.policyFailures).toEqual([])
  })

  test('save-time policy validation records current policy version and configured trigger failures', () => {
    const workflow = baseWorkflow([
      { id: 'trigger', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { intervalMinutes: 5 } },
      saveCampaignNode(),
    ], [
      { id: 'e1', source: 'trigger', target: 'save' },
    ])

    const validation = validateWorkflowForConfiguredTriggers(workflow)

    expect(validation.policyVersion).toBe(CURRENT_WORKFLOW_POLICY_VERSION)
    expect(validation.failures.join('\n')).toContain('schedule: save_campaign')
  })

  test('routine connector writes (D-031): flag OFF blocks external_write even with a connector grant', () => {
    const prev = process.env.NXFLO_ROUTINE_EXTERNAL_WRITES
    process.env.NXFLO_ROUTINE_EXTERNAL_WRITES = '0'
    try {
      const validation = validateWorkflowForConfiguredTriggers(externalWriteRoutine(['google_apps']))
      expect(validation.failures.join('\n')).toContain('External-write')
    } finally {
      restoreEnv('NXFLO_ROUTINE_EXTERNAL_WRITES', prev)
    }
  })

  test('routine connector writes (D-031): flag ON + connector grant allows scheduled external_write', () => {
    const prev = process.env.NXFLO_ROUTINE_EXTERNAL_WRITES
    process.env.NXFLO_ROUTINE_EXTERNAL_WRITES = '1'
    try {
      const validation = validateWorkflowForConfiguredTriggers(externalWriteRoutine(['google_apps']))
      expect(validation.failures).toEqual([])
    } finally {
      restoreEnv('NXFLO_ROUTINE_EXTERNAL_WRITES', prev)
    }
  })

  test('routine connector writes (D-031): flag ON but no connector grant stays blocked', () => {
    const prev = process.env.NXFLO_ROUTINE_EXTERNAL_WRITES
    process.env.NXFLO_ROUTINE_EXTERNAL_WRITES = '1'
    try {
      const validation = validateWorkflowForConfiguredTriggers(externalWriteRoutine([]))
      expect(validation.failures.join('\n')).toContain('External-write')
    } finally {
      restoreEnv('NXFLO_ROUTINE_EXTERNAL_WRITES', prev)
    }
  })

  test('routine connector writes (D-031): destructive tool nodes stay blocked regardless of flag', () => {
    const prev = process.env.NXFLO_ROUTINE_EXTERNAL_WRITES
    process.env.NXFLO_ROUTINE_EXTERNAL_WRITES = '1'
    try {
      const workflow = baseWorkflow([
        { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'del', type: 'tool', position: { x: 0, y: 120 }, data: { tool: 'gtm_delete_tag', input: {} } },
      ], [{ id: 'e1', source: 'trigger', target: 'del' }])
      const validation = validateWorkflowForConfiguredTriggers(workflow)
      expect(validation.failures.join('\n')).toContain('Destructive')
    } finally {
      restoreEnv('NXFLO_ROUTINE_EXTERNAL_WRITES', prev)
    }
  })

  test('memory scheduler claim prevents duplicate due claims', async () => {
    const workflow = baseWorkflow([
      { id: 'trigger', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { intervalMinutes: 5 } },
    ], [])
    const dueAt = new Date(Date.now() - 60_000).toISOString()
    await upsertWorkflow({ ...workflow, nextRunAt: dueAt })

    const first = await claimDueWorkflows(() => new Date(Date.now() + 300_000).toISOString())
    const claimed = first.filter(item => item.id === workflow.id)
    expect(claimed).toHaveLength(1)

    const second = await claimDueWorkflows(() => new Date(Date.now() + 300_000).toISOString())
    expect(second.some(item => item.id === workflow.id)).toBe(false)
  })

  test('memory scheduler claim prevents duplicate due claims under concurrency', async () => {
    const workflows = Array.from({ length: 3 }, () => baseWorkflow([
      { id: 'trigger', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { intervalMinutes: 5 } },
    ], []))
    const targetIds = new Set(workflows.map(workflow => workflow.id))
    const now = new Date()
    const dueAt = new Date(now.getTime() - 60_000).toISOString()
    const nextRunAt = new Date(now.getTime() + 300_000).toISOString()

    await Promise.all(workflows.map(workflow => upsertWorkflow({ ...workflow, nextRunAt: dueAt })))

    const batches = await Promise.all(Array.from({ length: 8 }, () => claimDueWorkflows(() => nextRunAt, now)))
    const claimedIds = batches
      .flat()
      .map(workflow => workflow.id)
      .filter(id => targetIds.has(id))

    expect(claimedIds).toHaveLength(targetIds.size)
    expect(new Set(claimedIds).size).toBe(targetIds.size)

    const retry = await claimDueWorkflows(() => nextRunAt, now)
    expect(retry.some(workflow => targetIds.has(workflow.id))).toBe(false)
  })
})
