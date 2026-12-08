import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { runDirectToolCommand } from '../src/apps/daemon/agentRunner.js'
import { toolRegistry } from '../src/core/tools/index.js'
import type { MessageSink } from '../src/apps/daemon/protocol.js'

// Regression: a __NXFLO_TOOL__ direct-tool command used to dispatch with no
// principal and no RBAC check, so an analyst seat (no data_write) could run a
// crm_*/save_* write that the chat tool-loop would 403. The fix applies the same
// RBAC gate the model path uses before the direct dispatch.

const sink: MessageSink = { destroyed: false, send: () => {} }

function callDirectTool(
  principal: { role?: string | null; isSuperuser?: boolean } | undefined,
  origin: 'client' | 'cli' | undefined = 'client',
) {
  return runDirectToolCommand({
    command: { tool: 'crm_save_contact', input: { name: 'Acme' } },
    client: 'nxflo',
    sessionId: 'test-session',
    socket: sink,
    anthropic: null,
    provider: 'direct',
    abortSignal: new AbortController().signal,
    origin,
    principal,
  })
}

describe('runDirectToolCommand — direct-tool RBAC gate', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let dispatchSpy: any

  afterEach(() => {
    dispatchSpy?.mockRestore()
  })

  test('analyst seat (no data_write) is blocked before dispatch', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    dispatchSpy = spyOn(toolRegistry, 'dispatch').mockResolvedValue({ ok: true, content: 'saved' } as any)
    const result = await callDirectTool({ role: 'analyst', isSuperuser: false })
    expect(result).toContain('requires the "data_write" permission')
    expect(dispatchSpy).not.toHaveBeenCalled()
  })

  test('operator seat (has data_write) reaches dispatch', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    dispatchSpy = spyOn(toolRegistry, 'dispatch').mockResolvedValue({ ok: true, content: 'saved' } as any)
    const result = await callDirectTool({ role: 'operator' })
    expect(result).toBe('saved')
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
  })

  test('no principal (scheduled/internal) bypasses the gate', async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    dispatchSpy = spyOn(toolRegistry, 'dispatch').mockResolvedValue({ ok: true, content: 'ok' } as any)
    const result = await callDirectTool(undefined, 'cli')
    expect(result).toBe('ok')
    expect(dispatchSpy).toHaveBeenCalledTimes(1)
  })
})
