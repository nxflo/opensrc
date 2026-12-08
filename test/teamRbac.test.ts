import { describe, expect, test } from 'bun:test'
import { Team } from '../src/core/teams/team.js'
import type { ModelProvider } from '../src/core/agents/runner.js'

// Regression guard for the `team` RBAC bypass: the Team path must thread its
// `principal` into every dispatched runAgent, so the runner's pre-tool-call
// gate (runner.ts) enforces the superuser check. Before the fix, Team omitted
// `principal`, so `if (opts.principal)` was false and the gate was skipped —
// a non-superuser customer could dispatch a `team` ops_engineer task running
// the superuser-only, cross-tenant `cloud_sql_query` tool.

type TeamClient = Parameters<Team['run']>[0]

interface CapturedRequest {
  messages?: Array<{ role?: string; content?: unknown }>
}

// Fake Anthropic: turn 1 emits a tool_use for the superuser-only cloud_sql_query;
// turn 2 (after the runtime returns a tool_result) ends the turn. Captures every
// request so we can inspect the tool_result the gate produced.
function fakeAnthropic(requests: CapturedRequest[]): TeamClient {
  let call = 0
  return {
    messages: {
      create: async (request: CapturedRequest) => {
        requests.push(request)
        call++
        const base = {
          model: 'claude-3-5-haiku',
          usage: { input_tokens: 10, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        }
        if (call === 1) {
          return {
            ...base,
            content: [{ type: 'tool_use', id: 'tool-1', name: 'cloud_sql_query', input: { template: 'workspaces_summary' } }],
            stop_reason: 'tool_use',
          }
        }
        return { ...base, content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' }
      },
    },
  } as unknown as TeamClient
}

// Find the tool_result block the runtime appended for tool-1 across all requests.
function findToolResult(requests: CapturedRequest[]): { content?: unknown; is_error?: boolean } | undefined {
  for (const req of requests) {
    for (const msg of req.messages ?? []) {
      if (!Array.isArray(msg.content)) continue
      for (const block of msg.content as Array<Record<string, unknown>>) {
        if (block?.type === 'tool_result' && block?.tool_use_id === 'tool-1') {
          return block as { content?: unknown; is_error?: boolean }
        }
      }
    }
  }
  return undefined
}

function resultText(block: { content?: unknown } | undefined): string {
  if (!block) return ''
  if (typeof block.content === 'string') return block.content
  if (Array.isArray(block.content)) {
    return (block.content as Array<Record<string, unknown>>)
      .map(c => (typeof c?.text === 'string' ? c.text : ''))
      .join(' ')
  }
  return ''
}

describe('team RBAC gate', () => {
  test('a non-superuser principal threaded through a team blocks a superuser-only tool', async () => {
    const requests: CapturedRequest[] = []
    const team = new Team({
      name: 'rbac probe',
      client: 'team-rbac-test',
      principal: { role: 'analyst', isSuperuser: false },
      maxConcurrent: 1,
      provider: 'direct' as ModelProvider,
    })
    team.plan([{
      id: 'ops',
      name: 'Query infra',
      agentType: 'ops_engineer',
      prompt: 'Summarize the workspaces.',
      dependsOn: [],
    }])

    await team.run(fakeAnthropic(requests))

    const toolResult = findToolResult(requests)
    expect(toolResult).toBeDefined()
    expect(toolResult?.is_error).toBe(true)
    // The exact gate denial — proves the RBAC check ran (i.e. principal reached runAgent).
    expect(resultText(toolResult)).toContain('restricted to NXFLO operators')
  })
})
