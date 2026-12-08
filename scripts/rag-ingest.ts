/**
 * rag-ingest.ts — build/refresh the knowledge Pinecone index (PINECONE_INDEX, default nxflo-knowledge).
 *
 * Sources → namespaces (RAG/skill-parity plan Phase 2):
 *   dist/rag-corpus/            → doctrine          (client-safe skill corpus, from export-skills-corpus)
 *   nxflo/ (Obsidian vault)     → vault             (founder/platform ONLY — never client-visible)
 *     …/_clients-memory/<c>/    → client-<c>        (that client's own corpus; slugs in NXFLO_RAG_SKIP_CLIENTS are skipped)
 *   --client <slug> --dir <p>   → client-<slug>     (ad-hoc client corpus)
 *
 * Safety gates: credential-pattern scan on every file BEFORE embedding (hit =
 * file skipped + loudly reported); SECRETS-prefixed files and junk dirs excluded outright.
 * Idempotent: chunk ids embed the content hash, so unchanged files are
 * skipped and vanished chunks are deleted as orphans.
 *
 *   bun run scripts/rag-ingest.ts                  # plan (no writes, no embedding)
 *   bun run scripts/rag-ingest.ts --create-index   # bootstrap the index (with --apply)
 *   bun run scripts/rag-ingest.ts --apply          # embed + upsert + prune
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { generateEmbeddings } from '../src/core/storage/embeddings.js'
import {
  deleteVectors,
  ensureKnowledgeIndex,
  KNOWLEDGE_DIMENSIONS,
  KNOWLEDGE_INDEX,
  listVectorIds,
  upsertVectors,
  type PineconeRecord,
} from '../src/core/storage/pinecone.js'

const REPO = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const RAG_CORPUS = join(REPO, 'dist/rag-corpus')
const VAULT = process.env.NXFLO_VAULT_DIR ?? join(REPO, 'nxflo')

const APPLY = process.argv.includes('--apply')
const CREATE_INDEX = process.argv.includes('--create-index')
const argIdx = (flag: string) => process.argv.indexOf(flag)
const CLIENT_FLAG = argIdx('--client') > -1 ? process.argv[argIdx('--client') + 1] : null
const DIR_FLAG = argIdx('--dir') > -1 ? process.argv[argIdx('--dir') + 1] : null

const EXCLUDED_DIRS = new Set(['.obsidian', '.git', 'node_modules', 'src', '_daemon', 'deployments'])
const EXCLUDED_FILE_RE = /^SECRETS|\.excalidraw\.md$/i
const SKIPPED_CLIENTS = new Set((process.env.NXFLO_RAG_SKIP_CLIENTS ?? '').split(',').map((s) => s.trim()).filter(Boolean))
const CHUNK_TARGET = 3000 // chars ≈ 750 tokens
const CHUNK_MAX = 4000

// Credential patterns — a hit means the FILE is refused for embedding.
const SECRET_PATTERNS: Array<[string, RegExp]> = [
  ['aws-access-key', /AKIA[0-9A-Z]{16}/],
  ['pinecone-key', /pcsk_[A-Za-z0-9]{10,}/],
  ['anthropic-key', /sk-ant-[A-Za-z0-9-]{10,}/],
  ['openai-key', /sk-[A-Za-z0-9]{40,}/],
  ['google-api-key', /AIza[0-9A-Za-z_-]{30,}/],
  ['github-token', /gh[ps]_[A-Za-z0-9]{30,}/],
  ['slack-token', /xox[baprs]-[A-Za-z0-9-]{10,}/],
  ['private-key-block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['oauth-refresh-token', /refresh_token['":\s=]+[A-Za-z0-9/_-]{20,}/i],
  ['bearer-literal', /Bearer [A-Za-z0-9._-]{30,}/],
]

interface Chunk {
  id: string
  text: string
  metadata: Record<string, string>
}

const refused: Array<{ file: string; pattern: string }> = []

function scanSecrets(relPath: string, text: string): boolean {
  for (const [name, re] of SECRET_PATTERNS) {
    if (re.test(text)) {
      refused.push({ file: relPath, pattern: name })
      return true
    }
  }
  return false
}

function stripObsidian(text: string): string {
  return text
    .replace(/^---\n[\s\S]*?\n---\n/, '') // frontmatter
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2') // [[target|alias]] -> alias
    .replace(/\[\[([^\]]+)\]\]/g, '$1') // [[target]] -> target
    .replace(/!\[\[[^\]]+\]\]/g, '') // embedded attachments
}

/** Split on h2/h3 boundaries, merge small sections toward CHUNK_TARGET, hard-split at CHUNK_MAX. */
function chunkMarkdown(text: string): Array<{ section: string; text: string }> {
  const lines = text.split('\n')
  const sections: Array<{ section: string; body: string[] }> = [{ section: '', body: [] }]
  for (const line of lines) {
    const h = line.match(/^(##|###) (.+)$/)
    if (h) sections.push({ section: h[2].trim(), body: [line] })
    else sections[sections.length - 1].body.push(line)
  }
  const out: Array<{ section: string; text: string }> = []
  let buf = ''
  let bufSection = ''
  const flush = () => {
    const t = buf.trim()
    if (t.length > 40) out.push({ section: bufSection, text: t })
    buf = ''
  }
  for (const s of sections) {
    const body = s.body.join('\n')
    if (buf && buf.length + body.length > CHUNK_TARGET) flush()
    if (!buf) bufSection = s.section
    buf += (buf ? '\n' : '') + body
    while (buf.length > CHUNK_MAX) {
      const cut = buf.lastIndexOf('\n\n', CHUNK_MAX)
      const at = cut > CHUNK_TARGET / 2 ? cut : CHUNK_MAX
      const head = buf.slice(0, at).trim()
      if (head.length > 40) out.push({ section: bufSection, text: head })
      buf = buf.slice(at)
    }
  }
  flush()
  return out
}

function fileChunks(relPath: string, raw: string, extraMeta: Record<string, string>): Chunk[] {
  const cleaned = stripObsidian(raw)
  const fileHash = createHash('sha256').update(raw).digest('hex').slice(0, 8)
  const pathHash = createHash('sha256').update(relPath).digest('hex').slice(0, 12)
  return chunkMarkdown(cleaned).map((c, i) => ({
    id: `${pathHash}-${i}-${fileHash}`,
    text: c.text,
    metadata: {
      source_path: relPath.slice(0, 480),
      section: c.section.slice(0, 200),
      text: c.text.slice(0, 8000),
      ...extraMeta,
    },
  }))
}

async function* walkMarkdown(root: string, rel = ''): AsyncGenerator<string> {
  for (const entry of (await readdir(join(root, rel))).sort()) {
    if (EXCLUDED_DIRS.has(entry) || entry.startsWith('.')) continue
    const relPath = rel ? `${rel}/${entry}` : entry
    const s = await stat(join(root, relPath))
    if (s.isDirectory()) yield* walkMarkdown(root, relPath)
    else if (entry.endsWith('.md') && !EXCLUDED_FILE_RE.test(entry)) yield relPath
  }
}

// ── Build the desired chunk set per namespace ─────────────────────────

const desired = new Map<string, Chunk[]>() // namespace -> chunks
const add = (ns: string, chunks: Chunk[]) => {
  desired.set(ns, [...(desired.get(ns) ?? []), ...chunks])
}

// 1. doctrine — the exported client-tier skill corpus
if (!existsSync(RAG_CORPUS)) {
  console.error(`missing ${RAG_CORPUS} — run: bun run scripts/export-skills-corpus.ts --apply`)
  process.exit(1)
}
for await (const rel of walkMarkdown(RAG_CORPUS)) {
  const raw = await readFile(join(RAG_CORPUS, rel), 'utf8')
  if (scanSecrets(`rag-corpus/${rel}`, raw)) continue
  const skillId = rel.split('/')[0]
  add('doctrine', fileChunks(rel, raw, { skill_id: skillId, corpus: 'doctrine' }))
}

// 2. Obsidian vault — vault ns, with _clients-memory/<c> routed per client
if (existsSync(VAULT)) {
  for await (const rel of walkMarkdown(VAULT)) {
    const raw = await readFile(join(VAULT, rel), 'utf8')
    const clientMatch = rel.match(/^_clients-memory\/([^/]+)\//)
    if (clientMatch && SKIPPED_CLIENTS.has(clientMatch[1])) continue
    if (scanSecrets(`vault/${rel}`, raw)) continue
    const ns = clientMatch ? `client-${clientMatch[1]}` : 'vault'
    add(ns, fileChunks(rel, raw, { corpus: clientMatch ? 'client' : 'vault' }))
  }
} else {
  console.warn(`vault dir not found at ${VAULT} — skipping vault ingestion`)
}

// 3. ad-hoc client corpus
if (CLIENT_FLAG && DIR_FLAG) {
  for await (const rel of walkMarkdown(DIR_FLAG)) {
    const raw = await readFile(join(DIR_FLAG, rel), 'utf8')
    if (scanSecrets(`${CLIENT_FLAG}/${rel}`, raw)) continue
    add(`client-${CLIENT_FLAG}`, fileChunks(rel, raw, { corpus: 'client' }))
  }
}

// ── Diff against the live index, then act ─────────────────────────────

if (APPLY && CREATE_INDEX) {
  const created = await ensureKnowledgeIndex()
  console.log(created ? `created index ${KNOWLEDGE_INDEX} (serverless aws/us-east-1, ${KNOWLEDGE_DIMENSIONS} cosine)`
    : `index ${KNOWLEDGE_INDEX} already exists`)
}

let totalNew = 0
let totalUnchanged = 0
let totalOrphans = 0
for (const [ns, chunks] of [...desired.entries()].sort()) {
  const ids = new Set(chunks.map((c) => c.id))
  if (ids.size !== chunks.length) {
    console.error(`FATAL: duplicate chunk ids in ns=${ns}`)
    process.exit(1)
  }
  let existing: Set<string>
  try {
    existing = new Set(APPLY ? await listVectorIds(ns) : [])
  } catch (err) {
    console.error(`cannot list ns=${ns}: ${err instanceof Error ? err.message : err}`)
    process.exit(1)
  }
  const fresh = chunks.filter((c) => !existing.has(c.id))
  const orphans = [...existing].filter((id) => !ids.has(id))
  totalNew += fresh.length
  totalUnchanged += chunks.length - fresh.length
  totalOrphans += orphans.length
  console.log(`${ns.padEnd(24)} ${chunks.length} chunks` +
    (APPLY ? ` (${fresh.length} to embed, ${chunks.length - fresh.length} unchanged, ${orphans.length} orphans to delete)` : ''))

  if (!APPLY) continue
  // Vertex caps a batch request at 20K tokens total; 12 × ~1,300-token chunks stays under.
  for (let i = 0; i < fresh.length; i += 12) {
    const batch = fresh.slice(i, i + 12)
    const vectors = await generateEmbeddings(batch.map((c) => c.text))
    const records: PineconeRecord[] = batch.map((c, j) => ({
      id: c.id, values: vectors[j], metadata: c.metadata,
    }))
    await upsertVectors(ns, records)
    process.stdout.write(`  ${ns}: ${Math.min(i + 12, fresh.length)}/${fresh.length}\r`)
  }
  if (fresh.length > 0) process.stdout.write('\n')
  await deleteVectors(ns, orphans)
}

if (refused.length > 0) {
  console.log('\nREFUSED (credential pattern — fix or leave un-indexed):')
  for (const r of refused) console.log(`  [${r.pattern}] ${r.file}`)
}
console.log(`\nnamespaces: ${desired.size} · chunks: new/changed ${totalNew}, unchanged ${totalUnchanged}, orphans ${totalOrphans}, refused files ${refused.length}`)
if (!APPLY) console.log('PLAN ONLY — no embedding, no writes. Re-run with --apply (add --create-index on first run)')
