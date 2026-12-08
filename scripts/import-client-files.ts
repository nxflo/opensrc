#!/usr/bin/env bun
/**
 * import-client-files.ts — bring a client repo into the workspace file store (nxflo v3 Phase 1b).
 *
 *   # plan (default): enumerate with git, apply the path guard, print the manifest summary
 *   bun run scripts/import-client-files.ts --client example-client --root ~/clients/example/site --exclude audiences/
 *
 *   # apply, direct mode: index rows into prod Postgres + stage bytes locally, then rsync to the mount bucket
 *   PGHOST=127.0.0.1 PGPORT=5432 PGDATABASE=nxflo PGUSER=nxflo_app PGPASSWORD=... NXFLO_FILES_BUCKET=your-bucket \
 *   bun run scripts/import-client-files.ts --client example-client --root ~/clients/example --apply --sync-bucket
 *
 *   # apply, API mode (after the daemon with /api/files is deployed):
 *   bun run scripts/import-client-files.ts --client example-client --root ~/clients/example/site --prefix site \
 *     --apply --base https://your-nxflo-host --token "$NXFLO_BEARER"
 *
 * What gets imported: `git ls-files` (tracked) plus `git ls-files --others --exclude-standard`
 * (untracked but not ignored) — never the raw working tree, because the client trees carry
 * gigabytes of git-ignored media. Skipped on top of .gitignore: .git, node_modules, dist,
 * build, .next, __pycache__, .venv/venv, coverage, anything the workspace path guard refuses
 * (.env*, control chars, ...), and files over --max-bytes (default 25 MB).
 *
 * REFUSED regardless of flags (src/core/files/importDeny.ts): `audiences/` directories and
 * customer-match / custom-audience / lead-export shaped file names — the customer-PII exports
 * that belong in a repo's private history, never in the app store. `--exclude` is a
 * convenience on top of that guard, not the guard.
 *
 * Direct mode writes through the same store the daemon uses (path guard + Postgres index +
 * text cache), with NXFLO_HOME pointed at a local staging dir; --sync-bucket then runs
 *   gcloud storage rsync --recursive <staging>/clients/<client>/files gs://<bucket>/clients/<client>/files
 * where <bucket> is --bucket or NXFLO_FILES_BUCKET (required for a direct-mode apply)
 * so the Cloud Run mount sees the bytes. Idempotent: unchanged sha256 → skipped.
 * A manifest (paths, sizes, sha256) is written to ~/Downloads before any apply.
 */
import { createHash } from 'crypto'
import { constants as fsConstants } from 'fs'
import { lstat, mkdir, open as openFile, writeFile } from 'fs/promises'
import { homedir } from 'os'
import { join, resolve } from 'path'

/** Read a regular file without ever following a symlink (ELOOP → null), so the lstat verdict cannot be raced. */
async function readNoFollow(path: string): Promise<Buffer | null> {
  let fh: Awaited<ReturnType<typeof openFile>>
  try {
    fh = await openFile(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ELOOP') return null
    throw err
  }
  try {
    const st = await fh.stat()
    if (!st.isFile()) return null
    return await fh.readFile()
  } finally {
    await fh.close()
  }
}

/** Apply-phase read: the plan already vetted this path, so a symlink appearing now is an error, not a skip. */
async function mustReadNoFollow(path: string): Promise<Buffer> {
  const bytes = await readNoFollow(path)
  if (bytes === null) throw new Error(`refusing to read ${path}: it became a symlink or a non-regular file after the plan`)
  return bytes
}

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const CLIENT = (flag('--client') ?? '').trim().toLowerCase()
const ROOT = resolve((flag('--root') ?? '').replace(/^~/, homedir()))
const PREFIX = (flag('--prefix') ?? '').replace(/^\/+|\/+$/g, '')
const APPLY = process.argv.includes('--apply')
const SYNC_BUCKET = process.argv.includes('--sync-bucket')
const BASE = flag('--base')
const TOKEN = flag('--token')
const MAX_BYTES = Number(flag('--max-bytes') ?? 25_000_000)
const BUCKET = flag('--bucket') ?? process.env.NXFLO_FILES_BUCKET
const CONCURRENCY = Math.max(1, Math.min(8, Number(flag('--concurrency') ?? 4)))
const STAGING = resolve((flag('--staging') ?? join(homedir(), 'Downloads', 'nxflo-import-staging')).replace(/^~/, homedir()))
// --exclude <prefix> (repeatable): repo-relative path prefixes to leave out, e.g. `audiences/`
// for customer-PII exports that belong in the repo's private history, not in the app store.
const EXCLUDES = process.argv
  .map((a, i) => (a === '--exclude' ? process.argv[i + 1] : undefined))
  .filter((v): v is string => Boolean(v))
  .map((v) => v.replace(/^\/+/, '').replace(/\/+$/, ''))

if (!CLIENT || !ROOT) {
  console.error('usage: --client <slug> --root <repo path> [--prefix p] [--apply] [--sync-bucket] [--bucket b] [--base url --token t]')
  process.exit(2)
}
if (APPLY && !BASE && !BUCKET) {
  console.error('direct-mode --apply needs the file-store bucket: pass --bucket <name> or set NXFLO_FILES_BUCKET')
  process.exit(2)
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '__pycache__', '.venv', 'venv', 'coverage', '.turbo', '.cache'])

async function gitList(args: string[]): Promise<string[]> {
  const proc = Bun.spawn(['git', '-C', ROOT, 'ls-files', '-z', ...args], { stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(proc.stdout).text()
  const code = await proc.exited
  if (code !== 0) {
    const err = await new Response(proc.stderr).text()
    throw new Error(`git ls-files failed (${code}): ${err.trim()}`)
  }
  return out.split('\0').filter(Boolean)
}

interface Item { rel: string; src: string; size: number; sha256: string; skipped?: string }

async function main() {
  // Direct mode: point the store at a staging dir BEFORE importing it.
  if (APPLY && !BASE) process.env.NXFLO_HOME = STAGING
  const { normalizeWorkspaceRelPath, WorkspacePathError } = await import('../src/core/files/paths.js')
  const { importDenyVerdict } = await import('../src/core/files/importDeny.js')

  const tracked = await gitList(['--cached'])
  const untracked = await gitList(['--others', '--exclude-standard'])
  const candidates = [...new Set([...tracked, ...untracked])].sort()
  let mode = 'PLAN'
  if (APPLY) mode = BASE ? 'APPLY (api)' : 'APPLY (direct)'
  console.log(`import-client-files · client=${CLIENT} · root=${ROOT}${PREFIX ? ` · prefix=${PREFIX}` : ''} · ${mode}`)
  console.log(`  git: ${tracked.length} tracked + ${untracked.length} untracked-not-ignored = ${candidates.length} candidates`)

  const items: Item[] = []
  const skips = new Map<string, number>()
  const skip = (why: string) => skips.set(why, (skips.get(why) ?? 0) + 1)
  for (const p of candidates) {
    const segs = p.split('/')
    if (segs.some((s) => SKIP_DIRS.has(s))) { skip('build/vendor dir'); continue }
    if (EXCLUDES.some((x) => p === x || p.startsWith(`${x}/`))) { skip('--exclude'); continue }
    // Hard refusal, independent of --exclude: audience/customer-match exports never enter the store.
    const deny = importDenyVerdict(p)
    if (deny.denied) { skip(`REFUSED (PII pattern): ${deny.reason}`); continue }
    const rel = PREFIX ? `${PREFIX}/${p}` : p
    try {
      normalizeWorkspaceRelPath(rel)
    } catch (err) {
      skip(err instanceof WorkspacePathError ? `guard: ${err.message}` : 'guard')
      continue
    }
    const src = join(ROOT, p)
    // git tracks symlinks by path (mode 120000); stat()/readFile() would follow one to any file on
    // the operator's machine and import THAT. lstat + O_NOFOLLOW: a symlink is refused, never read.
    let info: Awaited<ReturnType<typeof lstat>>
    try {
      info = await lstat(src)
    } catch {
      skip('missing on disk'); continue
    }
    if (info.isSymbolicLink()) { skip('REFUSED: symlink (git mode 120000)'); continue }
    if (!info.isFile()) { skip('not a regular file'); continue }
    if (info.size > MAX_BYTES) { skip(`over ${MAX_BYTES} bytes`); continue }
    const bytes = await readNoFollow(src)
    if (bytes === null) { skip('REFUSED: symlink (git mode 120000)'); continue }
    items.push({ rel, src, size: info.size, sha256: createHash('sha256').update(bytes).digest('hex') })
  }
  const total = items.reduce((n, i) => n + i.size, 0)
  console.log(`  importable: ${items.length} files · ${(total / 1e6).toFixed(1)} MB`)
  for (const [why, n] of [...skips.entries()].sort((a, b) => b[1] - a[1])) console.log(`  skipped ${String(n).padStart(5)}  ${why}`)
  const byExt = new Map<string, number>()
  for (const i of items) {
    const dot = i.rel.lastIndexOf('.')
    const ext = dot === -1 ? '(none)' : i.rel.slice(dot).toLowerCase()
    byExt.set(ext, (byExt.get(ext) ?? 0) + 1)
  }
  console.log('  by extension: ' + [...byExt.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([e, n]) => `${e}:${n}`).join('  '))
  const largest = [...items].sort((a, b) => b.size - a.size).slice(0, 5)
  console.log('  largest: ' + largest.map((i) => `${i.rel} (${(i.size / 1e6).toFixed(1)} MB)`).join(' · '))

  await mkdir(join(homedir(), 'Downloads'), { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const manifestPath = join(homedir(), 'Downloads', `import-manifest-${CLIENT}-${stamp}.json`)
  await writeFile(manifestPath, JSON.stringify({ client: CLIENT, root: ROOT, prefix: PREFIX, takenAt: stamp,
    files: items.map(({ rel, size, sha256 }) => ({ rel, size, sha256 })) }, null, 2))
  console.log(`  manifest → ${manifestPath}`)

  if (!APPLY) {
    console.log('\n  plan only. Re-run with --apply (direct mode needs PG env; add --sync-bucket to push bytes to the mount).')
    return
  }

  if (BASE) {
    if (!TOKEN) throw new Error('--token is required with --base')
    let written = 0
    for (const i of items) {
      const bytes = await mustReadNoFollow(i.src)
      const form = new FormData()
      form.set('path', i.rel)
      form.set('file', new Blob([bytes]), i.rel.split('/').pop() ?? 'file')
      const res = await fetch(`${BASE}/api/files/upload`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}` }, body: form })
      if (!res.ok) throw new Error(`upload ${i.rel} failed: ${res.status} ${(await res.text()).slice(0, 200)}`)
      written += 1
      if (written % 50 === 0) console.log(`    ${written}/${items.length}`)
    }
    console.log(`\n  done: ${written} files uploaded through ${BASE}`)
    return
  }

  const { isPostgresStorageEnabled } = await import('../src/core/storage/postgres/connection.js')
  if (!isPostgresStorageEnabled()) throw new Error('direct mode needs PGHOST+PGDATABASE+PGUSER+PGPASSWORD (Cloud SQL proxy)')
  const { createWorkspaceFileStore } = await import('../src/core/files/workspaceFileStore.js')
  const { listWorkspaceFileShasInDb } = await import('../src/core/storage/postgres/workspaceFiles.js')
  const store = createWorkspaceFileStore()
  const actor = `import:${process.env.USER ?? 'operator'}`
  // One quota check for the whole batch; per-file writes skip the SUM query.
  const usage = await store.usage(CLIENT)
  if (usage.bytes + total > usage.quotaBytes) {
    throw new Error(`quota: ${usage.bytes} used + ${total} incoming > ${usage.quotaBytes}`)
  }
  // Existing shas in one query instead of one lookup per file.
  const existing = new Map((await listWorkspaceFileShasInDb(CLIENT)).map((r) => [r.path, r.sha256]))
  let written = 0
  let unchanged = 0
  let done = 0
  const started = Date.now()
  const queue = [...items]
  const worker = async () => {
    for (let i = queue.shift(); i; i = queue.shift()) {
      if (existing.get(i.rel) === i.sha256) {
        unchanged += 1
      } else {
        const bytes = new Uint8Array(await mustReadNoFollow(i.src))
        await store.writeBytes(CLIENT, i.rel, bytes, { actor, sourceRepo: ROOT, sourceRef: 'import', skipQuotaCheck: true })
        written += 1
      }
      done += 1
      if (done % 50 === 0) console.log(`    ${done}/${items.length} (${((Date.now() - started) / 1000).toFixed(0)}s)`)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))
  console.log(`\n  index: ${written} written, ${unchanged} unchanged in ${((Date.now() - started) / 1000).toFixed(0)}s · staging bytes at ${STAGING}/clients/${CLIENT}/files`)

  const src = `${STAGING}/clients/${CLIENT}/files`
  const dst = `gs://${BUCKET}/clients/${CLIENT}/files`
  // `gcloud storage rsync`, not gsutil: gsutil -m deadlocks its worker pool on Python 3.14.
  const syncCmd = ['gcloud', 'storage', 'rsync', '--recursive', '--no-ignore-symlinks', src, dst]
  if (!SYNC_BUCKET) {
    console.log(`  bytes NOT synced. Run:\n    ${syncCmd.join(' ')}`)
    return
  }
  const proc = Bun.spawn(syncCmd, { stdout: 'inherit', stderr: 'inherit' })
  const code = await proc.exited
  if (code !== 0) throw new Error(`gcloud storage rsync exited ${code}`)
  console.log(`  bytes synced → ${dst}`)
}

main().catch((err) => { console.error(err); process.exit(1) })
