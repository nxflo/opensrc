import { describe, expect, test } from 'bun:test'
import { AgentBudgetExceededError, runAgent } from '../src/core/agents/runner.js'

type AgentClient = Parameters<typeof runAgent>[0]

function fakeAnthropic(usage: { inputTokens: number; outputTokens: number }): AgentClient {
  return {
    messages: {
      create: async () => ({
        model: 'claude-3-5-haiku',
        usage: {
          input_tokens: usage.inputTokens,
          output_tokens: usage.outputTokens,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
        content: [{ type: 'text', text: 'Budget probe complete.' }],
        stop_reason: 'end_turn',
      }),
    },
  } as unknown as AgentClient
}

describe('agent budget ceilings', () => {
  test('returns normally when a tool-less agent stays under budget', async () => {
    let costUsd = 0

    const result = await runAgent(fakeAnthropic({ inputTokens: 10, outputTokens: 10 }), {
      client: 'agent-budget',
      input: { description: 'Budget probe', prompt: 'Run a tiny task.' },
      toolMode: 'none',
      budgetCeilingUsd: 1,
      onCost: cost => {
        costUsd += cost
      },
    })

    // runAgent now returns an AgentRunOutcome ({ status, text }), not a string.
    expect(result.status).toBe('final')
    if (result.status === 'final') expect(result.text).toContain('Budget probe complete.')
    expect(costUsd).toBeGreaterThan(0)
  })

  test('fails the run once the agent crosses its budget ceiling', async () => {
    let costUsd = 0
    let caught: unknown = null

    try {
      await runAgent(fakeAnthropic({ inputTokens: 1_000, outputTokens: 1_000 }), {
        client: 'agent-budget',
        input: { description: 'Budget probe', prompt: 'Run an expensive task.' },
        toolMode: 'none',
        budgetCeilingUsd: 0.0001,
        onCost: cost => {
          costUsd += cost
        },
      })
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(AgentBudgetExceededError)
    expect(costUsd).toBeGreaterThan(0)
  })
})
