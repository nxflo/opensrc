import Anthropic from '@anthropic-ai/sdk'
import { runAgent } from '../../src/core/agents/runner.js'
import type { EvalCase, CaseRun } from './types.js'

export async function runCase(anthropic: Anthropic, evalCase: EvalCase): Promise<CaseRun> {
  const startedAt = new Date().toISOString()
  const start = Date.now()
  try {
    const outcome = await runAgent(anthropic, {
      client: evalCase.client,
      input: {
        description: evalCase.description,
        prompt: evalCase.prompt,
        agentType: evalCase.agentType,
      },
      // These evals measure single-turn agent judgment/copy quality. The case
      // prompts explicitly say no tool calls, so enforce that at the harness.
      toolMode: 'none',
    })
    const output = outcome.status === 'needs_clarification'
      ? `[needs_clarification] ${outcome.question}`
      : outcome.text
    return {
      case: evalCase,
      output,
      agentLatencyMs: Date.now() - start,
      startedAt,
      finishedAt: new Date().toISOString(),
    }
  } catch (err) {
    return {
      case: evalCase,
      output: '',
      agentLatencyMs: Date.now() - start,
      startedAt,
      finishedAt: new Date().toISOString(),
      error: err instanceof Error ? err.message : String(err),
    }
  }
}
