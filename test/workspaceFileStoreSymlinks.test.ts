import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The path guard + lstat walk refuse symlinks that exist BEFORE a call. This suite covers the
// window AFTER that check: a link that is present when the leaf is actually opened must fail
// closed (O_NOFOLLOW + inode match), never be followed — all workspaces share one mount root.

const ENV_KEYS = ['NXFLO_HOME', 'NXFLO_PG_DSN', 'DATABASE_URL', 'PGHOST', 'PGDATABASE'] as const
const originalEnv = new Map(ENV_KEYS.map((k) => [k, process.env[k]]))
let tmp = ''
let root = ''
let store: import('../src/core/files/workspaceFileStore.js').WorkspaceFileStore

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'nxflo-files-symlink-'))
  process.env.NXFLO_HOME = tmp
  for (const k of ['NXFLO_PG_DSN', 'DATABASE_URL', 'PGHOST', 'PGDATABASE']) delete process.env[k]
  const { createWorkspaceFileStore } = await import('../src/core/files/workspaceFileStore.js')
  const { workspaceFilesRoot } = await import('../src/core/files/paths.js')
  store = createWorkspaceFileStore()
  root = workspaceFilesRoot('acme-plumbing')
  await mkdir(join(root, 'notes'), { recursive: true })
})

afterAll(() => {
  for (const k of ENV_KEYS) {
    const v = originalEnv.get(k)
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

const opts = { actor: 'tester' }

describe('workspace file store — symlink at the leaf fails closed', () => {
  test('plain files still round-trip', async () => {
    await store.writeText('acme-plumbing', 'notes/a.md', 'hello', opts)
    const got = await store.readText('acme-plumbing', 'notes/a.md')
    expect(got?.content).toBe('hello')
  })

  test('a write through a symlink planted at the leaf is refused and the target is untouched', async () => {
    const outside = join(tmp, 'outside.txt')
    await writeFile(outside, 'ORIGINAL')
    await symlink(outside, join(root, 'notes', 'evil.md'))
    let code = ''
    try {
      await store.writeText('acme-plumbing', 'notes/evil.md', 'pwned', opts)
    } catch (err) {
      code = (err as { code?: string }).code ?? ''
    }
    expect(code).toBe('symlink')
    expect(await readFile(outside, 'utf8')).toBe('ORIGINAL')
  })

  test('a read through a symlink at the leaf is refused', async () => {
    let code = ''
    try {
      await store.readText('acme-plumbing', 'notes/evil.md')
    } catch (err) {
      code = (err as { code?: string }).code ?? ''
    }
    expect(code).toBe('symlink')
  })

  test('mkdir over a symlinked directory is refused', async () => {
    const outsideDir = join(tmp, 'outside-dir')
    await mkdir(outsideDir, { recursive: true })
    await symlink(outsideDir, join(root, 'linkdir'))
    let code = ''
    try {
      await store.mkdir('acme-plumbing', 'linkdir', 'tester')
    } catch (err) {
      code = (err as { code?: string }).code ?? ''
    }
    expect(code).toBe('symlink')
  })

  test('openRaw returns verified bytes for a real file and refuses a symlinked one', async () => {
    const good = await store.openRaw('acme-plumbing', 'notes/a.md')
    expect(good?.entry.name).toBe('a.md')
    expect(new TextDecoder().decode(good!.bytes)).toBe('hello')
    let code = ''
    try {
      await store.openRaw('acme-plumbing', 'notes/evil.md')
    } catch (err) {
      code = (err as { code?: string }).code ?? ''
    }
    expect(code).toBe('symlink')
  })
})
