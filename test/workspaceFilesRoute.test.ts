import { describe, expect, test } from 'bun:test'
import {
  handleWorkspaceFilesRoute,
  isWorkspaceFilesMutation,
  isWorkspaceFilesRoute,
  type WorkspaceFilesAuditInput,
  type WorkspaceFilesRouteDeps,
} from '../src/apps/daemon/routes/workspaceFiles.js'
import { isDataMutationRoute } from '../src/apps/daemon/routeAccessGuards.js'
import type { WorkspaceRecord } from '../src/core/auth/workspaces.js'
import {
  WorkspaceFileError,
  type WorkspaceFileEntry,
  type WorkspaceFileStore,
} from '../src/core/files/workspaceFileStore.js'
import { normalizeWorkspaceRelPath } from '../src/core/files/paths.js'

function workspace(opts: Partial<WorkspaceRecord> = {}): WorkspaceRecord {
  return {
    token: 'token-a',
    client: 'client-a',
    displayName: 'Client A',
    createdAt: '2026-09-08T00:00:00.000Z',
    active: true,
    email: 'owner@example.com',
    role: 'owner',
    ...opts,
  }
}

function entry(path: string, over: Partial<WorkspaceFileEntry> = {}): WorkspaceFileEntry {
  const idx = path.lastIndexOf('/')
  return {
    path,
    name: idx === -1 ? path : path.slice(idx + 1),
    dir: idx === -1 ? '' : path.slice(0, idx),
    kind: 'file',
    sizeBytes: 3,
    sha256: 'abc',
    mime: 'text/markdown',
    isText: true,
    version: 1,
    updatedAt: '2026-09-08T00:00:00.000Z',
    ...over,
  }
}

/** In-memory store that mirrors the real store's contract closely enough for route tests. */
function fakeStore() {
  const files = new Map<string, { content: string; version: number }>()
  files.set('README.md', { content: 'hi\n', version: 1 })
  files.set('docs/plan.md', { content: 'plan\n', version: 3 })
  const calls: string[] = []
  const store: WorkspaceFileStore = {
    async listDir(_client, dir) {
      const rel = normalizeWorkspaceRelPath(dir, { allowRoot: true })
      calls.push(`listDir:${rel}`)
      return [...files.keys()]
        .filter((p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '') === rel)
        .map((p) => entry(p, { version: files.get(p)?.version }))
    },
    async listIndex() {
      return [...files.keys()].map((p) => ({ path: p, kind: 'file' as const, sizeBytes: 3, updatedAt: 'now' }))
    },
    async stat(_client, path) {
      const rel = normalizeWorkspaceRelPath(path)
      const f = files.get(rel)
      return f ? entry(rel, { version: f.version }) : null
    },
    async readText(_client, path) {
      const rel = normalizeWorkspaceRelPath(path)
      const f = files.get(rel)
      return f ? { ...entry(rel, { version: f.version }), content: f.content } : null
    },
    async openRaw() {
      return null
    },
    async writeText(_client, path, content, opts) {
      const rel = normalizeWorkspaceRelPath(path)
      const current = files.get(rel)
      if (opts.baseVersion !== undefined && (current?.version ?? 0) !== opts.baseVersion) {
        throw new WorkspaceFileError('file changed since it was read', 409, 'version_conflict', {
          path: rel, currentVersion: current?.version ?? 0, baseVersion: opts.baseVersion,
        })
      }
      const version = (current?.version ?? 0) + 1
      files.set(rel, { content, version })
      calls.push(`write:${rel}:${opts.actor}`)
      return entry(rel, { version, sizeBytes: content.length })
    },
    async writeBytes(_client, path, bytes, opts) {
      const rel = normalizeWorkspaceRelPath(path)
      files.set(rel, { content: '', version: 1 })
      calls.push(`upload:${rel}:${bytes.length}:${opts.mime ?? ''}`)
      return entry(rel, { sizeBytes: bytes.length, mime: opts.mime ?? 'application/octet-stream', isText: false })
    },
    async mkdir(_client, path) {
      const rel = normalizeWorkspaceRelPath(path)
      return entry(rel, { kind: 'dir', sizeBytes: 0, mime: null, isText: false })
    },
    async rename(_client, from, to) {
      const a = normalizeWorkspaceRelPath(from)
      const b = normalizeWorkspaceRelPath(to)
      const f = files.get(a)
      if (!f) throw new WorkspaceFileError('not found', 404, 'not_found')
      files.delete(a)
      files.set(b, f)
      return entry(b, { version: f.version + 1 })
    },
    async remove(_client, path) {
      const rel = normalizeWorkspaceRelPath(path)
      if (!files.delete(rel)) throw new WorkspaceFileError('not found', 404, 'not_found')
      calls.push(`remove:${rel}`)
      return { removed: 1 }
    },
    async reindex() {
      calls.push('reindex')
      return { files: files.size, dirs: 1, pruned: 0 }
    },
    async usage() {
      return { bytes: 6, quotaBytes: 100 }
    },
  }
  return { store, files, calls }
}

function sendJson(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
}

function buildDeps(opts: {
  workspace?: WorkspaceRecord
  source?: 'bearer' | 'cookie'
  csrfOk?: boolean
  superuser?: boolean
  user?: { email: string }
} = {}) {
  const fake = fakeStore()
  const audits: WorkspaceFilesAuditInput[] = []
  const deps: WorkspaceFilesRouteDeps = {
    sendJson,
    unauthorized: () => new Response('Unauthorized', { status: 401 }),
    withHeaders: (res) => res,
    getWorkspaceAuthContext: async () => ({
      workspace: opts.workspace ?? workspace(),
      source: opts.source ?? 'bearer',
      user: opts.user,
    }),
    requireCookieCsrfIfNeeded: (_req, source) =>
      source === 'cookie' && opts.csrfOk === false ? { ok: false, status: 403, error: 'csrf' } : { ok: true },
    store: fake.store,
    isElevatedSuperuser: () => opts.superuser === true,
    logAudit: (input) => audits.push(input),
  }
  return { deps, fake, audits }
}

function call(deps: WorkspaceFilesRouteDeps, method: string, path: string, body?: unknown, init: RequestInit = {}) {
  const url = new URL(`http://localhost${path}`)
  const req = new Request(url, {
    method,
    ...(body !== undefined ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
    ...init,
  })
  return handleWorkspaceFilesRoute(url.pathname, req, url, deps)
}

describe('workspace files route', () => {
  test('route + mutation classifiers agree with the data-mutation guard', () => {
    expect(isWorkspaceFilesRoute('/api/files/tree')).toBe(true)
    expect(isWorkspaceFilesRoute('/api/files/nope')).toBe(false)
    expect(isWorkspaceFilesMutation('/api/files/file', 'PUT')).toBe(true)
    expect(isWorkspaceFilesMutation('/api/files/file', 'DELETE')).toBe(true)
    expect(isWorkspaceFilesMutation('/api/files/file', 'GET')).toBe(false)
    expect(isWorkspaceFilesMutation('/api/files/upload', 'POST')).toBe(true)
    expect(isWorkspaceFilesMutation('/api/files/tree', 'GET')).toBe(false)
    // The guard step is what enforces data_write; it must classify the same pairs.
    expect(isDataMutationRoute('/api/files/file', 'PUT')).toBe(true)
    expect(isDataMutationRoute('/api/files/file', 'DELETE')).toBe(true)
    expect(isDataMutationRoute('/api/files/upload', 'POST')).toBe(true)
    expect(isDataMutationRoute('/api/files/rename', 'POST')).toBe(true)
    expect(isDataMutationRoute('/api/files/mkdir', 'POST')).toBe(true)
    expect(isDataMutationRoute('/api/files/reindex', 'POST')).toBe(true)
    expect(isDataMutationRoute('/api/files/file', 'GET')).toBe(false)
    expect(isDataMutationRoute('/api/files/tree', 'GET')).toBe(false)
  })

  test('returns null for other paths and 401 without auth', async () => {
    const { deps } = buildDeps()
    expect(await call(deps, 'GET', '/api/other')).toBeNull()
    const noAuth = { ...deps, getWorkspaceAuthContext: async () => null }
    const res = await call(noAuth, 'GET', '/api/files/tree')
    expect(res?.status).toBe(401)
  })

  test('lists a directory level and the index', async () => {
    const { deps } = buildDeps()
    const root = await call(deps, 'GET', '/api/files/tree')
    const rootBody = await root!.json() as { dir: string; entries: WorkspaceFileEntry[] }
    expect(rootBody.dir).toBe('')
    expect(rootBody.entries.map((e) => e.path)).toEqual(['README.md'])
    const docs = await call(deps, 'GET', '/api/files/tree?dir=docs/')
    const docsBody = await docs!.json() as { dir: string; entries: WorkspaceFileEntry[] }
    expect(docsBody.dir).toBe('docs')
    expect(docsBody.entries.map((e) => e.path)).toEqual(['docs/plan.md'])
    const index = await call(deps, 'GET', '/api/files/index')
    expect(((await index!.json()) as { entries: unknown[] }).entries).toHaveLength(2)
  })

  test('reads text and 404s a missing file', async () => {
    const { deps } = buildDeps()
    const res = await call(deps, 'GET', '/api/files/file?path=docs/plan.md')
    expect(res?.status).toBe(200)
    expect(((await res!.json()) as { content: string; version: number })).toMatchObject({ content: 'plan\n', version: 3 })
    const missing = await call(deps, 'GET', '/api/files/file?path=nope.md')
    expect(missing?.status).toBe(404)
  })

  test('rejects traversal and .git with 400 before touching the store', async () => {
    const { deps, fake } = buildDeps()
    const res = await call(deps, 'GET', '/api/files/file?path=../../etc/passwd')
    expect(res?.status).toBe(400)
    expect(((await res!.json()) as { code: string }).code).toBe('invalid_path')
    const git = await call(deps, 'PUT', '/api/files/file', { path: '.git/config', content: 'x' })
    expect(git?.status).toBe(400)
    expect(fake.calls.filter((c) => c.startsWith('write:'))).toHaveLength(0)
  })

  test('writes text, bumps version, audits with the seat email as actor', async () => {
    const { deps, fake, audits } = buildDeps({ user: { email: 'seat@example.com' } })
    const res = await call(deps, 'PUT', '/api/files/file', { path: 'docs/plan.md', content: 'new\n', baseVersion: 3 })
    expect(res?.status).toBe(200)
    const body = (await res!.json()) as { entry: WorkspaceFileEntry }
    expect(body.entry.version).toBe(4)
    expect(fake.files.get('docs/plan.md')?.content).toBe('new\n')
    expect(fake.calls).toContain('write:docs/plan.md:seat@example.com')
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({ workspaceId: 'client-a', actor: 'seat@example.com', action: 'files.write', target: 'file:docs/plan.md' })
  })

  test('409 on a stale baseVersion and reports the current version', async () => {
    const { deps, audits } = buildDeps()
    const res = await call(deps, 'PUT', '/api/files/file', { path: 'docs/plan.md', content: 'x', baseVersion: 1 })
    expect(res?.status).toBe(409)
    expect((await res!.json()) as object).toMatchObject({ code: 'version_conflict', currentVersion: 3, baseVersion: 1 })
    expect(audits).toHaveLength(0)
  })

  test('validates PUT bodies', async () => {
    const { deps } = buildDeps()
    expect((await call(deps, 'PUT', '/api/files/file', { path: 'a.md' }))?.status).toBe(400)
    expect((await call(deps, 'PUT', '/api/files/file', { path: 'a.md', content: 'x', baseVersion: -1 }))?.status).toBe(400)
    const badJson = await handleWorkspaceFilesRoute(
      '/api/files/file',
      new Request('http://localhost/api/files/file', { method: 'PUT', body: '{not json' }),
      new URL('http://localhost/api/files/file'),
      deps,
    )
    expect(badJson?.status).toBe(400)
  })

  test('cookie sessions need CSRF on writes but not on reads', async () => {
    const { deps } = buildDeps({ source: 'cookie', csrfOk: false })
    expect((await call(deps, 'GET', '/api/files/tree'))?.status).toBe(200)
    expect((await call(deps, 'PUT', '/api/files/file', { path: 'a.md', content: 'x' }))?.status).toBe(403)
    expect((await call(deps, 'DELETE', '/api/files/file?path=README.md'))?.status).toBe(403)
  })

  test('deletes, renames, mkdirs and audits each', async () => {
    const { deps, fake, audits } = buildDeps()
    expect((await call(deps, 'POST', '/api/files/rename', { from: 'README.md', to: 'docs/README.md' }))?.status).toBe(200)
    expect(fake.files.has('docs/README.md')).toBe(true)
    expect((await call(deps, 'POST', '/api/files/mkdir', { path: 'assets' }))?.status).toBe(201)
    expect((await call(deps, 'DELETE', '/api/files/file?path=docs/README.md'))?.status).toBe(200)
    expect(fake.files.has('docs/README.md')).toBe(false)
    expect((await call(deps, 'DELETE', '/api/files/file?path=docs/README.md'))?.status).toBe(404)
    expect(audits.map((a) => a.action)).toEqual(['files.rename', 'files.mkdir', 'files.delete'])
  })

  test('uploads multipart bytes and refuses oversize declarations', async () => {
    const { deps, fake } = buildDeps()
    const form = new FormData()
    form.set('path', 'assets/logo.png')
    form.set('file', new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }), 'logo.png')
    const url = new URL('http://localhost/api/files/upload')
    const res = await handleWorkspaceFilesRoute('/api/files/upload', new Request(url, { method: 'POST', body: form }), url, deps)
    expect(res?.status).toBe(201)
    expect(fake.calls).toContain('upload:assets/logo.png:4:image/png')
    const big = await handleWorkspaceFilesRoute(
      '/api/files/upload',
      new Request(url, { method: 'POST', body: form, headers: { 'content-length': String(30_000_000) } }),
      url,
      deps,
    )
    expect(big?.status).toBe(413)
  })

  test('reindex is superuser-only', async () => {
    const seat = buildDeps()
    expect((await call(seat.deps, 'POST', '/api/files/reindex'))?.status).toBe(403)
    expect(seat.fake.calls).not.toContain('reindex')
    const su = buildDeps({ superuser: true })
    expect((await call(su.deps, 'POST', '/api/files/reindex'))?.status).toBe(200)
    expect(su.fake.calls).toContain('reindex')
    expect(su.audits[0]?.action).toBe('files.reindex')
  })

  test('store errors map to their status codes', async () => {
    const { deps } = buildDeps()
    const throwing = {
      ...deps,
      store: { ...deps.store, readText: async () => { throw new WorkspaceFileError('not a text file', 415, 'not_text') } },
    }
    const res = await call(throwing, 'GET', '/api/files/file?path=bin.png')
    expect(res?.status).toBe(415)
    expect(((await res!.json()) as { code: string }).code).toBe('not_text')
  })
})
