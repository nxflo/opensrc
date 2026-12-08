/**
 * export-skills-corpus.ts — fan the canonical skills corpus out to every consumer.
 *
 * skills-corpus/<id>/SKILL.md is the single source of truth for the moat skills
 * (RAG+skill-parity plan Phase 1). Every other copy is generated and stamped;
 * edit the corpus and re-export, never the copies.
 *
 * Targets by audience tier (founder ⊂ platform ⊂ client — cumulative exposure):
 *   a) src/core/skills/vault-skills/<id>.md      audience platform|client, loader shape
 *   b) $NXFLO_SKILLS_TOOLKIT_DIR/<id>/           all audiences, verbatim (only when set)
 *   c) dist/rag-corpus/<id>/                     audience client only (RAG ingest input)
 *   d) $NXFLO_SKILLS_FOUNDER_DIR/<id>/           all audiences, verbatim (only when set)
 *
 * Dry-run by default (prints CREATE/UPDATE/UNCHANGED/DELETE per file, writes
 * nothing). --apply writes. Stamped orphans in managed targets (a,b,c) are
 * deleted; the founder directory is never deleted from, only overwritten.
 *
 *   bun run scripts/export-skills-corpus.ts            # plan
 *   bun run scripts/export-skills-corpus.ts --apply    # write
 *   NXFLO_SKILLS_FOUNDER_DIR=~/.claude/skills bun run scripts/export-skills-corpus.ts --apply
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'

const REPO = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const CORPUS = join(REPO, 'skills-corpus')
const TARGET_VAULT_SKILLS = join(REPO, 'src/core/skills/vault-skills')
const TARGET_TOOLKIT = process.env.NXFLO_SKILLS_TOOLKIT_DIR || null
const TARGET_RAG = join(REPO, 'dist/rag-corpus')
const TARGET_FOUNDER = process.env.NXFLO_SKILLS_FOUNDER_DIR || null

const APPLY = process.argv.includes('--apply')
const AUDIENCES = new Set(['founder', 'platform', 'client'])
const STAMP_RE = /<!-- generated from skills-corpus\/([a-z0-9-]+) @ [0-9a-f]{12} /
const TOOL_NAME_RE = /^[a-z][a-z0-9_]*$/

interface CorpusSkill {
  id: string
  raw: string
  fm: Record<string, unknown>
  body: string
  hash: string
  refs: { name: string; content: string }[]
}

function stamp(id: string, hash: string): string {
  return `<!-- generated from skills-corpus/${id} @ ${hash} — do not edit; edit skills-corpus/ and run scripts/export-skills-corpus.ts -->`
}

async function loadCorpus(): Promise<CorpusSkill[]> {
  const out: CorpusSkill[] = []
  for (const id of (await readdir(CORPUS)).sort()) {
    const skillPath = join(CORPUS, id, 'SKILL.md')
    if (!existsSync(skillPath)) continue
    const raw = await readFile(skillPath, 'utf8')
    const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
    if (!m) throw new Error(`${id}: no frontmatter`)
    const fm = parseYaml(m[1]) as Record<string, unknown>
    for (const key of ['name', 'description', 'audience', 'whenToUse']) {
      if (!fm[key]) throw new Error(`${id}: missing frontmatter key '${key}'`)
    }
    if (!AUDIENCES.has(String(fm.audience))) throw new Error(`${id}: bad audience '${fm.audience}'`)
    // `tools` is the skill's read-only tool grant list (Phase 3). Optional, but if present it
    // must be a string[] of registry-shaped names — anything else is a corpus authoring bug
    // and must not fan out to the daemon loader.
    if (fm.tools !== undefined) {
      const tools = fm.tools
      if (!Array.isArray(tools) || !tools.every((t) => typeof t === 'string' && TOOL_NAME_RE.test(t))) {
        throw new Error(`${id}: 'tools' must be an array of tool names matching ${TOOL_NAME_RE} — got ${JSON.stringify(tools)}`)
      }
    }
    const refs: CorpusSkill['refs'] = []
    const refsDir = join(CORPUS, id, 'references')
    if (existsSync(refsDir)) {
      for (const name of (await readdir(refsDir)).sort()) {
        refs.push({ name, content: await readFile(join(refsDir, name), 'utf8') })
      }
    }
    out.push({
      id, raw, fm, body: m[2],
      hash: createHash('sha256').update(raw).digest('hex').slice(0, 12),
      refs,
    })
  }
  return out
}

/** Loader shape: whole body under `## Procedure` with internal headings demoted one level. */
function toVaultSkill(s: CorpusSkill): string {
  const demoted = s.body
    .replace(/^######? /gm, (h) => `#${h}`)
    .replace(/^# .*\n/m, '') // drop the display H1; loader renders sections only
  const fmLines = [
    `skill_id: ${s.id}`,
    `description: ${JSON.stringify(String(s.fm.description))}`,
    `whenToUse: ${JSON.stringify(String(s.fm.whenToUse))}`,
    'context: inline',
    'status: live',
    `audience: ${s.fm.audience}`,
    `substrate: ${s.fm.substrate ?? 'memory-file'}`,
    `tools: ${JSON.stringify(s.fm.tools ?? [])}`,
  ]
  return `---\n${fmLines.join('\n')}\n---\n${stamp(s.id, s.hash)}\n\n## Procedure\n${demoted}`
}

function verbatim(s: CorpusSkill): string {
  const m = s.raw.match(/^(---\n[\s\S]*?\n---\n)([\s\S]*)$/)
  return `${m![1]}${stamp(s.id, s.hash)}\n${m![2]}`
}

type PlanOp = { action: 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'DELETE'; path: string }
const ops: PlanOp[] = []

async function planWrite(path: string, content: string): Promise<void> {
  const existing = existsSync(path) ? await readFile(path, 'utf8') : null
  if (existing === content) { ops.push({ action: 'UNCHANGED', path }); return }
  ops.push({ action: existing === null ? 'CREATE' : 'UPDATE', path })
  if (APPLY) {
    await mkdir(join(path, '..'), { recursive: true })
    await writeFile(path, content)
  }
}

async function planDeleteOrphans(dir: string, keepIds: Set<string>, opts: { dirs: boolean }): Promise<void> {
  if (!existsSync(dir)) return
  for (const entry of await readdir(dir)) {
    const id = entry.replace(/\.md$/, '')
    if (keepIds.has(id)) continue
    const probe = opts.dirs ? join(dir, entry, 'SKILL.md') : join(dir, entry)
    if (!existsSync(probe)) continue
    const content = await readFile(probe, 'utf8').catch(() => '')
    if (!STAMP_RE.test(content)) continue // unmanaged file — leave it alone
    ops.push({ action: 'DELETE', path: join(dir, entry) })
    if (APPLY) await rm(join(dir, entry), { recursive: true })
  }
}

const corpus = await loadCorpus()
const byAudience = (tiers: string[]) => corpus.filter((s) => tiers.includes(String(s.fm.audience)))

// a) vault-skills (daemon) — platform + client
for (const s of byAudience(['platform', 'client'])) {
  await planWrite(join(TARGET_VAULT_SKILLS, `${s.id}.md`), toVaultSkill(s))
}
await planDeleteOrphans(TARGET_VAULT_SKILLS, new Set(corpus.map((s) => s.id)), { dirs: false })

// b) toolkit — all tiers, verbatim + references
if (TARGET_TOOLKIT) {
  for (const s of corpus) {
    await planWrite(join(TARGET_TOOLKIT, s.id, 'SKILL.md'), verbatim(s))
    for (const r of s.refs) await planWrite(join(TARGET_TOOLKIT, s.id, 'references', r.name), r.content)
  }
  await planDeleteOrphans(TARGET_TOOLKIT, new Set(corpus.map((s) => s.id)), { dirs: true })
}

// c) rag-corpus — client tier ONLY (platform skills like nxflo-brand must not ship)
for (const s of byAudience(['client'])) {
  await planWrite(join(TARGET_RAG, s.id, 'SKILL.md'), verbatim(s))
  for (const r of s.refs) await planWrite(join(TARGET_RAG, s.id, 'references', r.name), r.content)
}
await planDeleteOrphans(TARGET_RAG, new Set(byAudience(['client']).map((s) => s.id)), { dirs: true })

// d) founder skills directory — all tiers, verbatim; overwrite only, never delete
if (TARGET_FOUNDER) {
  for (const s of corpus) {
    await planWrite(join(TARGET_FOUNDER, s.id, 'SKILL.md'), verbatim(s))
    for (const r of s.refs) await planWrite(join(TARGET_FOUNDER, s.id, 'references', r.name), r.content)
  }
}

const counts: Record<string, number> = {}
for (const op of ops) {
  counts[op.action] = (counts[op.action] ?? 0) + 1
  if (op.action !== 'UNCHANGED') console.log(`  ${op.action.padEnd(9)} ${op.path.replace(homedir(), '~')}`)
}
console.log(`\n${corpus.length} corpus skills -> ${ops.length} target files: ` +
  Object.entries(counts).map(([k, v]) => `${v} ${k.toLowerCase()}`).join(', '))
if (!APPLY) console.log('\nPLAN ONLY — re-run with --apply')
