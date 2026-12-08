import { describe, expect, test } from 'bun:test'
import { resolveMemoryFilePath } from '../src/apps/mcp/memoryPath.js'

const MEM = '/tmp/nxflo-test/clients/acme/memory'

describe('resolveMemoryFilePath — nxflo://memory/{file} guard', () => {
  test('accepts a plain file name and appends .md', () => {
    expect(resolveMemoryFilePath(MEM, 'brand_voice')).toBe(`${MEM}/brand_voice.md`)
  })

  test('accepts an already-extensioned file name without double-appending', () => {
    expect(resolveMemoryFilePath(MEM, 'MEMORY.md')).toBe(`${MEM}/MEMORY.md`)
  })

  test('rejects forward-slash path separators', () => {
    expect(resolveMemoryFilePath(MEM, 'sub/file')).toBeNull()
    expect(resolveMemoryFilePath(MEM, '../etc/passwd')).toBeNull()
    expect(resolveMemoryFilePath(MEM, '../../integrations/meta_ads')).toBeNull()
  })

  test('rejects backslash separators (Windows-style)', () => {
    expect(resolveMemoryFilePath(MEM, '..\\integrations\\meta_ads')).toBeNull()
  })

  test('rejects NUL byte injection', () => {
    expect(resolveMemoryFilePath(MEM, 'brand_voice\0.md')).toBeNull()
  })

  test('rejects bare dot segments', () => {
    expect(resolveMemoryFilePath(MEM, '.')).toBeNull()
    expect(resolveMemoryFilePath(MEM, '..')).toBeNull()
  })

  test('rejects empty file name', () => {
    expect(resolveMemoryFilePath(MEM, '')).toBeNull()
  })

  test('rejects sibling-directory escape via prefix collision', () => {
    // The OLD guard used `startsWith(memDir)` with no separator, so a
    // request for memDir like `/x/memory` could match `/x/memory_backup`
    // because the prefix is shared. This test pins the new contract:
    // containment check must use `memDir + sep`.
    const result = resolveMemoryFilePath('/tmp/nxflo-test/clients/acme/memory', '../memory_backup/sneaky')
    expect(result).toBeNull()
  })

  test('the validated path equals the resolved read path (no validate-vs-read drift)', () => {
    // The OLD code validated join(memDir, fileName) but read
    // join(memDir, fileName + '.md'). A traversal that ended in .md could
    // pass the validator AND still escape via the read path. Pin that
    // both paths are the same.
    const fileName = 'safe'
    const resolved = resolveMemoryFilePath(MEM, fileName)
    expect(resolved).toBe(`${MEM}/${fileName}.md`)
    // And the same with explicit .md
    expect(resolveMemoryFilePath(MEM, 'safe.md')).toBe(`${MEM}/safe.md`)
  })
})
