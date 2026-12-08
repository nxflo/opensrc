import { describe, expect, test } from 'bun:test'
import { requiresServerToolApproval } from '../src/apps/daemon/toolApprovals.js'
import { skillRegistry } from '../src/core/tools/index.js'

// The approval predicate is input-aware for `skill`: inline (prompt-only) skills are
// prompt text plus read-only tool grants and bypass the gate; anything with an
// `execute` (team/fork) stays gated. All three consumers — the model tool-loop gate,
// the direct slash path, and POST /api/tool-approvals — share this predicate, so a
// regression here shows up as the SPA palette demanding an approval card for a
// skill the model runs approval-free (or vice versa).

const INLINE = 'zz-test-fake-inline-skill'
const TEAM = 'zz-test-fake-team-skill'

skillRegistry.register(
  {
    name: INLINE,
    description: 'test-only prompt-only skill',
    whenToUse: 'never',
    context: 'inline',
    getPrompt: () => 'prompt text',
  },
  { overwrite: true },
)

skillRegistry.register(
  {
    name: TEAM,
    description: 'test-only team skill',
    whenToUse: 'never',
    context: 'fork',
    execute: () => ({ mode: 'team', tasks: [] }),
  },
  { overwrite: true },
)

describe('requiresServerToolApproval — skill gate is input-aware', () => {
  test('inline (prompt-only) skill bypasses the gate', () => {
    expect(requiresServerToolApproval('skill', { name: INLINE })).toBe(false)
  })

  test('skill name is trimmed before lookup (trailing space must not reproduce the approval loop)', () => {
    expect(requiresServerToolApproval('skill', { name: ` ${INLINE} ` })).toBe(false)
  })

  test('team/fork skill (has execute) stays gated', () => {
    expect(requiresServerToolApproval('skill', { name: TEAM })).toBe(true)
  })

  test('unknown skill bypasses so the loop can surface its plain Unknown skill error', () => {
    expect(requiresServerToolApproval('skill', { name: 'zz-does-not-exist' })).toBe(false)
  })

  test('skill with no name in input bypasses (loop rejects it as "Skill name is required")', () => {
    expect(requiresServerToolApproval('skill', {})).toBe(false)
    expect(requiresServerToolApproval('skill')).toBe(false)
  })

  test('shape check keys on execute, not on the context label', () => {
    const name = 'zz-test-inline-label-but-execute'
    skillRegistry.register(
      {
        name,
        description: 'labelled inline but carries execute',
        whenToUse: 'never',
        context: 'inline',
        execute: () => ({ mode: 'inline', prompt: 'p' }),
      },
      { overwrite: true },
    )
    expect(requiresServerToolApproval('skill', { name })).toBe(true)
  })
})

describe('requiresServerToolApproval — other tools unchanged', () => {
  test('agent meta-dispatch always requires approval', () => {
    expect(requiresServerToolApproval('agent', {})).toBe(true)
  })

  test('atomic write tool requires approval regardless of input', () => {
    expect(requiresServerToolApproval('google_gmail_send_message')).toBe(true)
  })

  test('read-only tool never requires approval', () => {
    expect(requiresServerToolApproval('retrieve_knowledge')).toBe(false)
  })
})
