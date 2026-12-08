import { describe, expect, test } from 'bun:test'
import { Team } from '../src/core/teams/team.js'
import type { ModelProvider } from '../src/core/agents/runner.js'

type TeamClient = Parameters<Team['run']>[0]

interface CapturedRequest {
  tools?: Array<{ name?: string }>
  messages?: Array<{ content?: unknown }>
}

function fakeAnthropic(
  requests: CapturedRequest[],
  usage: { inputTokens: number; outputTokens: number } = { inputTokens: 10, outputTokens: 10 },
): TeamClient {
  return {
    messages: {
      create: async (request: CapturedRequest) => {
        requests.push(request)
        return {
          model: 'claude-3-5-haiku',
          usage: {
            input_tokens: usage.inputTokens,
            output_tokens: usage.outputTokens,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
          content: [{ type: 'text', text: 'Harnessed artifact complete.' }],
          stop_reason: 'end_turn',
        }
      },
    },
  } as unknown as TeamClient
}

function firstUserPrompt(request: CapturedRequest): string {
  const message = request.messages?.[0]
  return typeof message?.content === 'string' ? message.content : ''
}

describe('team sub-agent harness', () => {
  test('defaults team sub-agents to read-only tools and a harness prompt', async () => {
    const requests: CapturedRequest[] = []
    const team = new Team({
      name: 'Harness probe',
      client: 'team-harness',
      maxConcurrent: 1,
      provider: 'direct' as ModelProvider,
    })
    team.plan([{
      id: 'copy',
      name: 'Draft copy',
      agentType: 'copywriter',
      prompt: 'Draft a launch ad and save it when finished.',
      dependsOn: [],
    }])

    const result = await team.run(fakeAnthropic(requests))
    const toolNames = requests[0]?.tools?.map(tool => tool.name) ?? []

    expect(result.tasks.get('copy')?.status).toBe('completed')
    expect(toolNames).toContain('get_brand_voice')
    expect(toolNames).not.toContain('save_campaign')
    expect(toolNames).not.toContain('agent')
    expect(toolNames).not.toContain('skill')
    expect(firstUserPrompt(requests[0])).toContain('## Harness Contract')
    expect(firstUserPrompt(requests[0])).toContain('Do not spawn other agents')
    expect(firstUserPrompt(requests[0])).toContain('return the exact proposed action')
  })

  test('allows no-tool task slices for deterministic drafting', async () => {
    const requests: CapturedRequest[] = []
    const team = new Team({
      name: 'No tool harness',
      client: 'team-harness',
      defaultToolMode: 'none',
      maxConcurrent: 1,
    })
    team.plan([{
      id: 'variant',
      name: 'Draft variant',
      agentType: 'copywriter',
      prompt: 'Draft one headline variant.',
      expectedOutput: 'One headline and rationale.',
      dependsOn: [],
    }])

    const result = await team.run(fakeAnthropic(requests))

    expect(result.tasks.get('variant')?.status).toBe('completed')
    // 'none' mode carries only the always-on harness primitives
    // (request_clarification, ground_claim) — never domain tools.
    const noneToolNames = (requests[0]?.tools ?? []).map(t => t.name).sort()
    expect(noneToolNames).toEqual(['ground_claim', 'request_clarification'])
    expect(firstUserPrompt(requests[0])).toContain('Tool mode: none')
    expect(firstUserPrompt(requests[0])).toContain('Expected output: One headline and rationale.')
  })

  test('fails an over-budget sub-agent task instead of continuing execution', async () => {
    const requests: CapturedRequest[] = []
    const team = new Team({
      name: 'Budget harness',
      client: 'team-harness',
      maxConcurrent: 1,
    })
    team.plan([{
      id: 'expensive',
      name: 'Expensive slice',
      agentType: 'analyst',
      prompt: 'Run a bounded analysis.',
      budgetCeilingUsd: 0.0001,
      dependsOn: [],
    }])

    const result = await team.run(fakeAnthropic(requests, { inputTokens: 1_000, outputTokens: 1_000 }))
    const task = result.tasks.get('expensive')

    expect(task?.status).toBe('failed')
    expect(task?.error).toContain('Agent budget exceeded')
  })
})
