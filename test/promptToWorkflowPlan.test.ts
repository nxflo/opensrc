import { describe, expect, test } from 'bun:test'
import type Anthropic from '@anthropic-ai/sdk'
import {
  buildMultiStepWorkflow,
  coercePlan,
  promptToWorkflow,
  type ReadSafeTool,
} from '../src/core/workflows/promptToWorkflow.js'
import { validateWorkflowForConfiguredTriggers } from '../src/core/workflows/policy.js'
import { getNodeCatalog } from '../src/core/workflows/nodeCatalog.js'

// Derive the read-safe tool set EXACTLY as production does (catalog filtered to
// risk === 'read'). Using a real read tool means the policy validator re-derives
// the same risk and the generated workflow genuinely passes the server-side gate.
const READ_TOOL_ENTRIES = getNodeCatalog().filter(n => n.kind === 'tool' && n.risk === 'read' && typeof n.tool === 'string')
const READ_TOOL_NAMES = READ_TOOL_ENTRIES.map(n => n.tool as string)
const SAMPLE_TOOL = READ_TOOL_NAMES[0]
const READ_SAFE = new Set(READ_TOOL_NAMES)
const READ_SAFE_TOOLS: ReadSafeTool[] = READ_TOOL_ENTRIES.slice(0, 5).map(n => ({ name: n.tool as string, description: n.description }))

// A model client that returns a fixed text block — no network.
function fakeAnthropic(jsonText: string): Anthropic {
  return {
    messages: { create: async () => ({ content: [{ type: 'text', text: jsonText }] }) },
  } as unknown as Anthropic
}

test('the registry exposes at least one read-safe tool to plan with', () => {
  expect(READ_TOOL_NAMES.length).toBeGreaterThan(0)
})

describe('coercePlan', () => {
  test('keeps a valid tool + agent plan, preserves ids', () => {
    const plan = coercePlan({
      name: 'Lead pulse',
      trigger: 'manual',
      steps: [
        { id: 's1', kind: 'tool', tool: SAMPLE_TOOL, input: { limit: 5 } },
        { id: 's2', kind: 'agent', agentType: 'analyst', prompt: 'Summarize {{$s1.content}}' },
      ],
    }, READ_SAFE)
    expect(plan).not.toBeNull()
    expect(plan?.steps.map(s => s.id)).toEqual(['s1', 's2'])
    expect(plan?.steps[0]).toMatchObject({ kind: 'tool', tool: SAMPLE_TOOL })
    expect(plan?.steps[1]).toMatchObject({ kind: 'agent', agentType: 'analyst' })
  })

  test('drops a tool step outside the read-safe set, keeps the agent', () => {
    const plan = coercePlan({
      name: 'X',
      steps: [
        { id: 's1', kind: 'tool', tool: 'google_gmail_send_message', input: {} },
        { id: 's2', kind: 'agent', prompt: 'Do the thing' },
      ],
    }, READ_SAFE)
    expect(plan?.steps).toHaveLength(1)
    expect(plan?.steps[0].kind).toBe('agent')
  })

  test('unknown agentType falls back to researcher', () => {
    const plan = coercePlan({
      name: 'X',
      steps: [{ id: 's1', kind: 'agent', agentType: 'totally_made_up', prompt: 'go' }],
    }, READ_SAFE)
    expect(plan?.steps[0].agentType).toBe('researcher')
  })

  test('returns null when no usable step survives', () => {
    const plan = coercePlan({
      name: 'X',
      steps: [
        { id: 's1', kind: 'tool', tool: 'nope_not_real' },
        { id: 's2', kind: 'agent' }, // missing prompt
        { kind: 'mystery' },
      ],
    }, READ_SAFE)
    expect(plan).toBeNull()
  })

  test('caps at 6 steps', () => {
    const steps = Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, kind: 'agent', prompt: `step ${i}` }))
    const plan = coercePlan({ name: 'Many', steps }, READ_SAFE)
    expect(plan?.steps).toHaveLength(6)
  })

  test('de-duplicates colliding ids so edges stay unambiguous', () => {
    const plan = coercePlan({
      name: 'Dup',
      steps: [
        { id: 'x', kind: 'agent', prompt: 'a' },
        { id: 'x', kind: 'agent', prompt: 'b' },
      ],
    }, READ_SAFE)
    const ids = plan?.steps.map(s => s.id) ?? []
    expect(new Set(ids).size).toBe(ids.length)
  })

  test('returns null without a name', () => {
    expect(coercePlan({ steps: [{ kind: 'agent', prompt: 'x' }] }, READ_SAFE)).toBeNull()
  })
})

describe('buildMultiStepWorkflow', () => {
  test('manual pipeline: linear edges, read-only agents, passes policy', () => {
    const plan = coercePlan({
      name: 'Lead pulse',
      trigger: 'manual',
      steps: [
        { id: 's1', kind: 'tool', tool: SAMPLE_TOOL },
        { id: 's2', kind: 'agent', agentType: 'analyst', prompt: 'summarize {{$s1.content}}' },
      ],
    }, READ_SAFE)
    const wf = buildMultiStepWorkflow('client_test', plan!)

    expect(wf.nodes[0].type).toBe('manual_trigger')
    expect(wf.nodes).toHaveLength(3) // trigger + 2 steps
    expect(wf.edges.map(e => [e.source, e.target])).toEqual([['trigger', 's1'], ['s1', 's2']])
    const agent = wf.nodes.find(n => n.type === 'agent_call')
    expect(agent?.data.toolMode).toBe('read_only')
    expect(agent?.data.budgetCeilingUsd).toBeGreaterThan(0)
    expect(validateWorkflowForConfiguredTriggers(wf).failures).toEqual([])
  })

  test('schedule pipeline: schedule trigger, enabled, passes policy', () => {
    const plan = coercePlan({
      name: 'Daily digest',
      trigger: 'schedule',
      cron: '0 9 * * *',
      steps: [{ id: 's1', kind: 'agent', agentType: 'revops_analyst', prompt: 'digest' }],
    }, READ_SAFE)
    const wf = buildMultiStepWorkflow('client_test', plan!)

    expect(wf.nodes[0].type).toBe('schedule_trigger')
    expect(wf.nodes[0].data.cron).toBe('0 9 * * *')
    expect(wf.enabled).toBe(true)
    expect(validateWorkflowForConfiguredTriggers(wf).failures).toEqual([])
  })
})

describe('branches', () => {
  test('coercePlan keeps a branch with then/else leaf steps', () => {
    const plan = coercePlan({
      name: 'ROAS guard',
      trigger: 'manual',
      steps: [
        { id: 's1', kind: 'tool', tool: SAMPLE_TOOL },
        {
          id: 'b1', kind: 'branch', expression: '{{$s1.content}} ', // truthy-ish
          then: [{ id: 't1', kind: 'agent', agentType: 'media_buyer', prompt: 'draft a reallocation memo' }],
          else: [{ id: 'e1', kind: 'agent', agentType: 'analyst', prompt: 'log that pacing is fine' }],
        },
      ],
    }, READ_SAFE)
    expect(plan?.steps).toHaveLength(2)
    const branch = plan?.steps[1]
    expect(branch?.kind).toBe('branch')
    expect(branch?.then).toHaveLength(1)
    expect(branch?.else).toHaveLength(1)
  })

  test('coercePlan drops a branch with no usable path', () => {
    const plan = coercePlan({
      name: 'Empty branch',
      steps: [{ id: 'b1', kind: 'branch', expression: 'x', then: [{ kind: 'agent' }], else: [] }],
    }, READ_SAFE)
    expect(plan).toBeNull()
  })

  test('coercePlan caps each branch path at 4 steps', () => {
    const path = Array.from({ length: 7 }, (_, i) => ({ id: `t${i}`, kind: 'agent', prompt: `a${i}` }))
    const plan = coercePlan({
      name: 'Long path',
      steps: [{ id: 'b1', kind: 'branch', expression: 'x', then: path, else: [] }],
    }, READ_SAFE)
    expect(plan?.steps[0].then).toHaveLength(4)
  })

  test('buildMultiStepWorkflow wires true/false handles and passes policy', () => {
    const plan = coercePlan({
      name: 'ROAS guard',
      trigger: 'manual',
      steps: [
        { id: 's1', kind: 'tool', tool: SAMPLE_TOOL },
        {
          id: 'b1', kind: 'branch', expression: 'true',
          then: [{ id: 't1', kind: 'agent', agentType: 'media_buyer', prompt: 'reallocate memo' }],
          else: [{ id: 'e1', kind: 'agent', agentType: 'analyst', prompt: 'all good' }],
        },
      ],
    }, READ_SAFE)
    const wf = buildMultiStepWorkflow('client_test', plan!)

    const branchNode = wf.nodes.find(n => n.type === 'branch')
    expect(branchNode).toBeTruthy()
    const trueEdge = wf.edges.find(e => e.source === branchNode!.id && e.sourceHandle === 'true')
    const falseEdge = wf.edges.find(e => e.source === branchNode!.id && e.sourceHandle === 'false')
    expect(trueEdge?.target).toBe('t1')
    expect(falseEdge?.target).toBe('e1')
    // every node id referenced by an edge exists (no orphan/dangling edges)
    const ids = new Set(wf.nodes.map(n => n.id))
    for (const e of wf.edges) {
      expect(ids.has(e.source)).toBe(true)
      expect(ids.has(e.target)).toBe(true)
    }
    expect(validateWorkflowForConfiguredTriggers(wf).failures).toEqual([])
  })

  test('a branch terminates the top-level flow (later top-level steps are dropped from the chain)', () => {
    const plan = coercePlan({
      name: 'Terminal branch',
      steps: [
        { id: 'b1', kind: 'branch', expression: 'true', then: [{ id: 't1', kind: 'agent', prompt: 'go' }], else: [] },
        { id: 's2', kind: 'agent', prompt: 'should not be wired after the branch' },
      ],
    }, READ_SAFE)
    const wf = buildMultiStepWorkflow('client_test', plan!)
    // s2 node may not be emitted; if it is, it must not be reachable from the branch chain.
    const s2Edge = wf.edges.find(e => e.target === 's2')
    expect(s2Edge).toBeUndefined()
  })
})

describe('promptToWorkflow (fake model)', () => {
  const planJson = JSON.stringify({
    name: 'Lead pulse',
    trigger: 'manual',
    summary: 'I will pull data then summarize it.',
    steps: [
      { id: 's1', kind: 'tool', tool: SAMPLE_TOOL, input: { limit: 5 } },
      { id: 's2', kind: 'agent', agentType: 'analyst', prompt: 'Summarize {{$s1.content}}' },
    ],
  })
  const singleAgentJson = JSON.stringify({
    name: 'Competitor scan',
    trigger: 'manual',
    agentType: 'researcher',
    prompt: 'Research competitor ads',
    summary: 'Researching competitors.',
  })

  test('multiNode builds a multi-step workflow that passes policy', async () => {
    const res = await promptToWorkflow({
      client: 'c', prompt: 'pull data then summarize', provider: 'direct',
      anthropic: fakeAnthropic(planJson), multiNode: true, readSafeTools: READ_SAFE_TOOLS,
    })
    expect(res.workflow.nodes).toHaveLength(3)
    expect(res.summary).toContain('summarize')
    expect(validateWorkflowForConfiguredTriggers(res.workflow).failures).toEqual([])
  })

  test('multiNode falls back to single-agent when the response has no steps', async () => {
    const res = await promptToWorkflow({
      client: 'c', prompt: 'research competitors', provider: 'direct',
      anthropic: fakeAnthropic(singleAgentJson), multiNode: true, readSafeTools: READ_SAFE_TOOLS,
    })
    expect(res.workflow.nodes).toHaveLength(2) // trigger + single agent
    expect(res.workflow.nodes[1].type).toBe('agent_call')
  })

  test('flag off (multiNode undefined) uses the single-agent path', async () => {
    const res = await promptToWorkflow({
      client: 'c', prompt: 'research competitors', provider: 'direct',
      anthropic: fakeAnthropic(singleAgentJson),
    })
    expect(res.workflow.nodes).toHaveLength(2)
    expect(validateWorkflowForConfiguredTriggers(res.workflow).failures).toEqual([])
  })
})
