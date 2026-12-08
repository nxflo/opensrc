#!/usr/bin/env bun
/**
 * sync-client-memory.ts — push a client's vault memory directory into Postgres
 * `nxflo_memory_files`, the table the app actually reads in production.
 *
 * Why this exists: the app's memory read path is Postgres-first
 * (`loadClientMemory` in src/core/memory/clientMemory.ts only falls back to disk
 * when the table has zero rows for the client). Editing a note in the vault
 * (`nxflo/_clients-memory/<client>/`, symlinked from `~/.nxflo/clients/<client>/memory`)
 * changes nothing in prod. This script is the bridge.
 *
 *   # plan (default) — prints upserts / unchanged / deletes, writes nothing
 *   bun run scripts/sync-client-memory.ts --client example-client --dir nxflo/_clients-memory/example-client \
 *     --prune-prefix example_ --prune-name MEMORY
 *
 *   # apply — snapshots every prod row for the client to ~/Downloads first, then writes
 *   bun run scripts/sync-client-memory.ts --client example-client --dir nxflo/_clients-memory/example-client --apply
 *
 * Flags
 *   --client <slug>          prod workspace client key (e.g. example-client)
 *   --dir <path>             directory of .md files; MEMORY.md is upserted as the index
 *   --apply                  perform the writes (default is plan only)
 *   --prune-prefix <p>       delete prod rows whose file_name starts with <p> AND that are not
 *                            present locally (repeatable). Nothing is pruned without a filter.
 *   --prune-name <n>         delete the prod row with exactly this file_name if absent locally (repeatable)
 *   --snapshot-dir <path>    where the pre-apply snapshot JSON goes (default ~/Downloads)
 *
 * Runs against prod through the Cloud SQL proxy:
 *   PGHOST=127.0.0.1 PGPORT=5432 PGDATABASE=nxflo PGUSER=nxflo_app \
 *   PGPASSWORD=$(gcloud secrets versions access latest --secret NXFLO_PG_PASSWORD --project your-gcp-project) \
 *   bun run scripts/sync-client-memory.ts ...
 * Never print PGPASSWORD. After --apply, run `bun run scripts/backfill-embeddings.ts --apply`
 * so semantic recall (retrieve_knowledge) sees the new rows.
 *
 * Idempotent: unchanged files are skipped; upserts are ON CONFLICT (client, file_name).
 * Per-file cap in the app prompt is 20 KB and the whole memory context is 50 KB / 500 lines
 * (src/shared/config/constants.ts) — oversize files are flagged in the plan, not rejected.
 */
import { mkdir, readdir, readFile, writeFile } from 'fs/promises'
import { homedir } from 'os'
import { join } from 'path'
import { normalizeMemoryCategory } from '../src/core/memory/taxonomy.js'
import {
  deleteMemoryFileInDb,
  isPostgresStorageEnabled,
  listMemoryFilesFromDb,
  upsertMemoryFileInDb,
} from '../src/core/storage/postgres/index.js'

const FILE_CAP = 20_000

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}
function flags(name: string): string[] {
  const out: string[] = []
  process.argv.forEach((a, i) => { if (a === name && process.argv[i + 1]) out.push(process.argv[i + 1]) })
  return out
}

const CLIENT = (flag('--client') ?? '').trim().toLowerCase()
const DIR = flag('--dir') ?? ''
const APPLY = process.argv.includes('--apply')
const PRUNE_PREFIXES = flags('--prune-prefix')
const PRUNE_NAMES = flags('--prune-name')
const SNAPSHOT_DIR = flag('--snapshot-dir') ?? join(homedir(), 'Downloads')

if (!CLIENT || !DIR) {
  console.error('usage: --client <slug> --dir <path> [--apply] [--prune-prefix p]... [--prune-name n]...')
  process.exit(2)
}
if (!isPostgresStorageEnabled()) {
  console.error('Postgres not enabled. Set PGHOST+PGDATABASE+PGUSER+PGPASSWORD (Cloud SQL proxy on 127.0.0.1:5432).')
  process.exit(2)
}

interface Parsed { name?: string; type?: string; description?: string; body: string }

/** YAML frontmatter, tolerating a leading HTML comment line (some corpora have one). */
function parseFrontmatter(raw: string): Parsed {
  let text = raw
  const lead: string[] = []
  while (text.startsWith('<!--')) {
    const end = text.indexOf('-->')
    if (end === -1) break
    lead.push(text.slice(0, end + 3))
    text = text.slice(end + 3).replace(/^\n+/, '')
  }
  if (!text.startsWith('---')) return { body: raw }
  const end = text.indexOf('\n---', 3)
  if (end === -1) return { body: raw }
  const header = text.slice(3, end).trim()
  const out: Parsed = { body: text.slice(end + 4).replace(/^\n+/, '') }
  for (const line of header.split('\n')) {
    const m = line.match(/^(\w+):\s*(.+)$/)
    if (!m) continue
    const v = m[2].trim().replace(/^["']|["']$/g, '')
    if (m[1] === 'name') out.name = v
    else if (m[1] === 'type') out.type = v
    else if (m[1] === 'description') out.description = v
  }
  return out
}

function humanize(fileName: string): string {
  return fileName.replace(/\.md$/i, '').replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim()
}

function summarize(p: Parsed): string {
  if (p.description) return p.description.slice(0, 200)
  const para = p.body.split('\n\n').map((s) => s.trim()).find((s) => s && !s.startsWith('<!--')) ?? ''
  const cleaned = para.replace(/^#+\s+/, '').replace(/\s+/g, ' ').trim()
  return cleaned.length <= 200 ? cleaned : cleaned.slice(0, 199) + '…'
}

async function main() {
  const entries = (await readdir(DIR, { withFileTypes: true }))
    .filter((e) => e.isFile() && /\.md$/i.test(e.name))
    .map((e) => e.name)
    .sort((a, b) => {
      // MEMORY.md (the index) is written last so it never points at a file that failed to land
      if (a === 'MEMORY.md') return 1
      if (b === 'MEMORY.md') return -1
      return a.localeCompare(b)
    })

  const existing = await listMemoryFilesFromDb(CLIENT)
  const byName = new Map(existing.map((f) => [f.fileName, f]))
  const localNames = new Set(entries)

  console.log(`sync-client-memory · client=${CLIENT} · dir=${DIR} · ${APPLY ? 'APPLY' : 'PLAN'}`)
  console.log(`  prod rows: ${existing.length} · local files: ${entries.length}`)

  type Op = { fileName: string; name: string; type: string; content: string; summary: string; status: 'new' | 'changed' | 'unchanged'; bytes: number }
  const ops: Op[] = []
  for (const fileName of entries) {
    const content = await readFile(join(DIR, fileName), 'utf-8')
    const p = parseFrontmatter(content)
    const isIndex = fileName === 'MEMORY.md'
    const type = isIndex ? 'brand' : (normalizeMemoryCategory(p.type) ?? 'reference')
    const name = isIndex ? `${CLIENT} memory index` : (p.name ?? humanize(fileName))
    const prev = byName.get(fileName)
    let status: Op['status'] = 'changed'
    if (!prev) status = 'new'
    else if (prev.content === content) status = 'unchanged'
    ops.push({ fileName, name, type, content, summary: summarize(p), status, bytes: content.length })
  }

  const deletes = existing.filter((f) => {
    if (localNames.has(f.fileName)) return false
    if (PRUNE_NAMES.includes(f.fileName)) return true
    return PRUNE_PREFIXES.some((p) => f.fileName.startsWith(p))
  })

  console.log('\n  UPSERTS')
  for (const op of ops) {
    const warn = op.bytes > FILE_CAP ? `  ⚠ ${op.bytes} B > ${FILE_CAP} cap (truncated in prompt, stored whole)` : ''
    console.log(`    ${op.status.padEnd(9)} ${op.fileName.padEnd(40)} type=${op.type.padEnd(10)} ${op.bytes} B${warn}`)
  }
  console.log(`\n  DELETES (${deletes.length})` + (PRUNE_PREFIXES.length || PRUNE_NAMES.length ? '' : ' — no prune filters given'))
  for (const d of deletes) console.log(`    ${d.fileName.padEnd(50)} type=${d.type} ${d.content.length} B`)
  const untouched = existing.filter((f) => !localNames.has(f.fileName) && !deletes.includes(f))
  console.log(`\n  NOT CHANGED: ${untouched.length} prod rows not in the local dir and not matching a prune filter`)
  for (const u of untouched.slice(0, 30)) console.log(`    keep ${u.fileName} (${u.type})`)
  if (untouched.length > 30) console.log(`    … ${untouched.length - 30} more`)

  const toWrite = ops.filter((o) => o.status !== 'unchanged')
  if (!APPLY) {
    console.log(`\n  plan: ${toWrite.length} upserts, ${deletes.length} deletes. Re-run with --apply.`)
    return
  }

  await mkdir(SNAPSHOT_DIR, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const snapPath = join(SNAPSHOT_DIR, `memory-snapshot-${CLIENT}-${stamp}.json`)
  await writeFile(snapPath, JSON.stringify({ client: CLIENT, takenAt: stamp, rows: existing }, null, 2))
  console.log(`\n  snapshot → ${snapPath} (${existing.length} rows)`)

  for (const op of toWrite) {
    await upsertMemoryFileInDb(CLIENT, op.fileName, op.name, op.type, op.content, op.summary)
    console.log(`    upserted ${op.fileName}`)
  }
  for (const d of deletes) {
    await deleteMemoryFileInDb(CLIENT, d.fileName)
    console.log(`    deleted  ${d.fileName}`)
  }
  const after = await listMemoryFilesFromDb(CLIENT)
  console.log(`\n  done: ${toWrite.length} upserted, ${deletes.length} deleted · prod rows now ${after.length}`)
  console.log(`  next: bun run scripts/backfill-embeddings.ts --apply`)
}

main().catch((err) => { console.error(err); process.exit(1) })
