import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { runLoop } from '../src/apps/daemon/agentRunner.js'
import type { DaemonMessage, MessageSink } from '../src/apps/daemon/protocol.js'
import { getMemoryFile } from '../src/core/memory/clientMemory.js'
import { createSession } from '../src/core/session/storage.js'

const STORAGE_ENV_KEYS = [
  'NXFLO_HOME',
  'NXFLO_DISABLE_AUTOMIGRATE_FS',
  'NXFLO_PG_DSN',
  'DATABASE_URL',
  'PGHOST',
  'PGDATABASE',
] as const

type LoopClient = Parameters<typeof runLoop>[0]['anthropic']

function makeSink(messages: DaemonMessage[] = []): MessageSink {
  return {
    destroyed: false,
    send: msg => messages.push(msg),
  }
}

function loopingAnthropic(): { client: LoopClient; calls: () => number } {
  let calls = 0
  return {
    calls: () => calls,
    client: {
      messages: {
        stream: async () => {
          calls += 1
          return {
            async *[Symbol.asyncIterator]() {},
            finalMessage: async () => ({
              model: 'claude-haiku-4-5',
              usage: {
                input_tokens: 10,
                output_tokens: 10,
                cache_read_input_tokens: 0,
                cache_creation_input_tokens: 0,
              },
              stop_reason: 'tool_use',
              content: [{
                type: 'tool_use',
                id: `tool-${calls}`,
                name: 'unknown_loop_tool',
                input: {},
              }],
            }),
          }
        },
      },
    } as unknown as LoopClient,
  }
}

async function withFilesystemStorage<T>(fn: () => Promise<T>): Promise<T> {
  const original = new Map<string, string | undefined>()
  for (const key of STORAGE_ENV_KEYS) original.set(key, process.env[key])

  const root = await mkdtemp(join(tmpdir(), 'nxflo-loop-guard-'))
  process.env.NXFLO_HOME = root
  process.env.NXFLO_DISABLE_AUTOMIGRATE_FS = '1'
  delete process.env.NXFLO_PG_DSN
  delete process.env.DATABASE_URL
  delete process.env.PGHOST
  delete process.env.PGDATABASE

  try {
    return await fn()
  } finally {
    for (const [key, value] of original.entries()) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true })
  }
}

describe('orchestrator loop guard', () => {
  test('stops repeated tool turns and saves a recovery memory note', async () => {
    await withFilesystemStorage(async () => {
      const client = 'loop-guard-client'
      const sessionId = await createSession(client)
      const anthropic = loopingAnthropic()

      const result = await runLoop({
        anthropic: anthropic.client,
        provider: 'direct',
        systemPrompt: 'You are a test agent.',
        messages: [{ role: 'user', content: 'Keep calling tools forever.' }],
        tools: [],
        client,
        sessionId,
        abortController: new AbortController(),
        socket: makeSink(),
        model: 'claude-haiku-4-5',
        maxTurns: 2,
      })

      const recovery = await getMemoryFile(client, 'orchestrator_loop_recovery')

      expect(anthropic.calls()).toBe(2)
      expect(result.text).toContain('I hit a safety guard')
      expect(result.text).toContain('2/2 turns')
      expect(recovery).toContain('Turn guard: 2/2')
      expect(recovery).toContain('unknown_loop_tool')
      expect(recovery).toContain('Errors & Corrections')
    })
  })
})
