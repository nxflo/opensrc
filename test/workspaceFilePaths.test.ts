import { describe, expect, test } from 'bun:test'
import {
  ancestorDirs,
  normalizeWorkspaceRelPath,
  resolveWorkspacePath,
  splitWorkspaceRelPath,
  WorkspacePathError,
  workspaceFilesRoot,
} from '../src/core/files/paths.js'

describe('workspace file path guard', () => {
  test('normalizes ordinary relative paths', () => {
    expect(normalizeWorkspaceRelPath('docs/notes.md')).toBe('docs/notes.md')
    expect(normalizeWorkspaceRelPath('./docs/notes.md')).toBe('docs/notes.md')
    expect(normalizeWorkspaceRelPath('docs/sub/')).toBe('docs/sub')
    expect(normalizeWorkspaceRelPath('  services/ads-signal/report.py  ')).toBe('services/ads-signal/report.py')
    expect(normalizeWorkspaceRelPath('ünïcode/ファイル.md')).toBe('ünïcode/ファイル.md')
  })

  test('root is only allowed when asked for', () => {
    expect(normalizeWorkspaceRelPath('', { allowRoot: true })).toBe('')
    expect(normalizeWorkspaceRelPath('./', { allowRoot: true })).toBe('')
    // a leading slash is absolute, not "root" — refused even with allowRoot
    expect(() => normalizeWorkspaceRelPath('/', { allowRoot: true })).toThrow(WorkspacePathError)
  })

  const rejected: Array<[string, string]> = [
    ['../etc/passwd', 'parent traversal'],
    ['docs/../../secret', 'nested traversal'],
    ['docs/./x', 'dot segment'],
    ['/abs/path', 'absolute'],
    ['docs\\evil', 'backslash'],
    ['docs/a\u0000b', 'NUL'],
    ['docs/a\u0001b', 'control char'],
    ['docs/a\u007fb', 'DEL'],
    ['.git/config', 'dot git'],
    ['site/.GIT/HEAD', 'dot git case-insensitive'],
    ['.env', 'dot env'],
    ['config/.env.production', 'dot env variant'],
    ['docs//x', 'empty segment'],
    ['a:b', 'colon'],
    ['what?.md', 'question mark'],
    ['x'.repeat(2000), 'too long'],
    [Array.from({ length: 40 }, (_, i) => `d${i}`).join('/'), 'too many segments'],
    ['docs/ padded', 'segment whitespace'],
  ]
  for (const [input, why] of rejected) {
    test(`rejects ${why}`, () => {
      expect(() => normalizeWorkspaceRelPath(input)).toThrow(WorkspacePathError)
    })
  }

  test('rejects the empty path without allowRoot', () => {
    expect(() => normalizeWorkspaceRelPath('')).toThrow(WorkspacePathError)
    expect(() => normalizeWorkspaceRelPath('.')).toThrow(WorkspacePathError)
  })

  test('splits name and dir', () => {
    expect(splitWorkspaceRelPath('a/b/c.md')).toEqual({ name: 'c.md', dir: 'a/b' })
    expect(splitWorkspaceRelPath('c.md')).toEqual({ name: 'c.md', dir: '' })
    expect(splitWorkspaceRelPath('')).toEqual({ name: '', dir: '' })
  })

  test('ancestorDirs lists shallowest first', () => {
    expect(ancestorDirs('a/b/c.md')).toEqual(['a', 'a/b'])
    expect(ancestorDirs('top.md')).toEqual([])
  })

  test('resolveWorkspacePath stays under the workspace files root', () => {
    const root = workspaceFilesRoot('acmeplumbing')
    expect(root.endsWith('/clients/acmeplumbing/files')).toBe(true)
    const r = resolveWorkspacePath('AcmePlumbing', 'services/ads-signal/report.py')
    expect(r.rel).toBe('services/ads-signal/report.py')
    expect(r.name).toBe('report.py')
    expect(r.dir).toBe('services/ads-signal')
    expect(r.abs.startsWith(`${root}/`)).toBe(true)
    expect(resolveWorkspacePath('acmeplumbing', '', { allowRoot: true }).abs).toBe(root)
  })
})
