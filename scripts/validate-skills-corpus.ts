/**
 * validate-skills-corpus.ts — CI gate for the canonical skills corpus.
 *
 * Checks, exiting non-zero on any failure:
 *   1. Every skills-corpus/<id>/SKILL.md parses; frontmatter has name, description,
 *      whenToUse, valid audience, tools as string[] of tool-name-shaped entries.
 *   2. Registry cross-check (Phase 3): every `tools` entry survives the SAME filter
 *      boot applies (filterSkillGrantedTools from src/core/tools/skillToolGrants.ts):
 *      known, read-only, and not an orchestration meta-tool (agent/skill/team/...).
 *      A skill's `tools` list is a grant — an unknown, write-capable or
 *      orchestration name here would either dead-end the specialist or widen its
 *      blast radius. Because the gate runs the real filter, it reports exactly
 *      what registerMarkdownSkills will drop at daemon start.
 *   3. No dead `references/<file>` citation in a SKILL.md whose file is missing.
 *   4. Generated-target drift: every file the exporter would emit matches what is
 *      on disk (i.e. someone edited a stamped copy, or forgot to re-export).
 *
 * Runs as part of `bun run skills:validate`.
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { SkillToolGrant } from '../src/core/tools/skillToolGrants.js'

const REPO = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const CORPUS = join(REPO, 'skills-corpus')
const AUDIENCES = new Set(['founder', 'platform', 'client'])
const TOOL_NAME_RE = /^[a-z][a-z0-9_]*$/

let failures = 0
const fail = (msg: string) => { failures++; console.error(`FAIL ${msg}`) }
const warn = (msg: string) => { console.warn(`warn ${msg}`) }

// ---------------------------------------------------------------------------
// Known-tool source.
//
// Preferred: import the live ToolRegistry. Importing src/core/tools/index.ts runs
// registerTools() at module load, so the set is exactly what the daemon exposes,
// and we run the real boot-time grant filter (filterSkillGrantedTools) against it
// so this gate reports precisely what registerMarkdownSkills will drop.
//
// Fallback: if that import throws (bare shell missing Google/CAPI/GTM env, broken
// tree mid-refactor), statically scan `name: '<tool>'` literals under
// src/core/tools and src/core/integrations. The scan is permissive (it also picks
// up non-tool `name:` literals) and cannot run the grant filter, so we say so loudly.
// ---------------------------------------------------------------------------
type KnownTools = {
  source: 'registry' | 'static-scan'
  names: Set<string>
  /** The boot-time grant filter. Present only on the registry path. */
  filter?: (toolNames: string[]) => SkillToolGrant
}

async function loadFromRegistry(): Promise<KnownTools> {
  const [mod, grants] = await Promise.all([
    import('../src/core/tools/index.js'),
    import('../src/core/tools/skillToolGrants.js'),
  ])
  const registry = mod.toolRegistry
  const all = registry.getAll()
  if (!Array.isArray(all) || all.length === 0) throw new Error('toolRegistry.getAll() returned no tools')
  return {
    source: 'registry',
    names: new Set(all.map((t) => t.name)),
    // No principal: mirrors applySkillToolGrants at boot (RBAC/superuser scoping is per-seat, at runtime).
    filter: (toolNames) => grants.filterSkillGrantedTools(toolNames, registry),
  }
}

async function loadFromStaticScan(): Promise<KnownTools> {
  const names = new Set<string>()
  const scanDirs = [join(REPO, 'src/core/tools'), join(REPO, 'src/core/integrations')]
  for (const dir of scanDirs) {
    if (!existsSync(dir)) continue
    for (const entry of await readdir(dir)) {
      if (!entry.endsWith('.ts') || entry.endsWith('.test.ts')) continue
      const src = await readFile(join(dir, entry), 'utf8')
      for (const m of src.matchAll(/\bname:\s*'([a-z][a-z0-9_]*)'/g)) names.add(m[1])
    }
  }
  if (names.size === 0) fail('static tool-name scan found nothing under src/core/tools — cannot cross-check corpus tools')
  return { source: 'static-scan', names }
}

async function loadKnownTools(): Promise<KnownTools> {
  // NXFLO_SKILLS_VALIDATE_STATIC=1 forces the static scan (bare containers, or to test the fallback).
  const forceStatic = process.env.NXFLO_SKILLS_VALIDATE_STATIC === '1'
  if (forceStatic) {
    warn('NXFLO_SKILLS_VALIDATE_STATIC=1 — skipping registry import; boot-time grant filter (read-only/orchestration) NOT asserted')
    return loadFromStaticScan()
  }
  return loadFromRegistry().catch((err: unknown) => {
    warn(`could not import src/core/tools/index.ts (${(err as Error).message.split('\n')[0]}) — ` +
      'falling back to static name scan; boot-time grant filter NOT asserted')
    return loadFromStaticScan()
  })
}

const ids = (await readdir(CORPUS)).filter((d) => existsSync(join(CORPUS, d, 'SKILL.md'))).sort()
if (ids.length === 0) fail('skills-corpus/ is empty')

// Collect (skill, tools) pairs first so the registry is loaded once.
const toolRefs: { id: string; tools: string[] }[] = []

for (const id of ids) {
  const raw = await readFile(join(CORPUS, id, 'SKILL.md'), 'utf8')
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
  if (!m) { fail(`${id}: no frontmatter block`); continue }
  let fm: Record<string, unknown>
  try {
    fm = parseYaml(m[1]) as Record<string, unknown>
  } catch (err) {
    fail(`${id}: frontmatter YAML parse error — ${(err as Error).message.split('\n')[0]}`)
    continue
  }
  for (const key of ['name', 'description', 'whenToUse']) {
    if (!fm[key] || typeof fm[key] !== 'string') fail(`${id}: missing/non-string '${key}'`)
  }
  if (!AUDIENCES.has(String(fm.audience))) fail(`${id}: audience '${fm.audience}' not in ${[...AUDIENCES].join('|')}`)
  if (!Array.isArray(fm.tools)) {
    fail(`${id}: 'tools' must be an array`)
  } else {
    const wellFormed: string[] = []
    for (const t of fm.tools) {
      if (typeof t !== 'string' || !TOOL_NAME_RE.test(t)) fail(`${id}: bad tool name '${t}'`)
      else wellFormed.push(t)
    }
    const dupes = wellFormed.filter((t, i) => wellFormed.indexOf(t) !== i)
    if (dupes.length) fail(`${id}: duplicate tools entries [${[...new Set(dupes)].join(', ')}]`)
    if (wellFormed.length > 0) toolRefs.push({ id, tools: [...new Set(wellFormed)] })
  }
  for (const cited of m[2].matchAll(/references\/([A-Za-z0-9_.-]+\.md)/g)) {
    if (!existsSync(join(CORPUS, id, 'references', cited[1]))) {
      fail(`${id}: cites references/${cited[1]} which does not exist`)
    }
  }
}

// 2. Registry cross-check: every referenced tool survives the boot-time grant filter.
if (toolRefs.length > 0) {
  const known = await loadKnownTools()
  const unknown = new Map<string, string[]>() // tool -> skills referencing it
  const noteUnknown = (t: string, id: string) => unknown.set(t, [...(unknown.get(t) ?? []), id])
  let checked = 0
  for (const { id, tools } of toolRefs) {
    checked += tools.length
    if (!known.filter) {
      for (const t of tools) if (!known.names.has(t)) noteUnknown(t, id)
      continue
    }
    for (const d of known.filter(tools).dropped) {
      if (d.reason === 'unknown') noteUnknown(d.name, id)
      else fail(`${id}: tool '${d.name}' would be dropped at boot [${d.reason}] — skill tool grants must be known, read-only, non-orchestration tool names`)
    }
  }
  for (const [t, skills] of [...unknown.entries()].sort()) {
    fail(`unknown tool '${t}' referenced by [${skills.join(', ')}] — not in ${known.source} (${known.names.size} names)`)
  }
  console.log(`registry cross-check: ${checked} tool refs across ${toolRefs.length} skills against ${known.source} ` +
    `(${known.names.size} known tools); ${unknown.size} unknown` +
    (known.filter ? ', boot-time grant filter asserted' : ', boot-time grant filter NOT asserted'))
} else {
  console.log('registry cross-check: no corpus skill declares tools')
}

// 4. Drift check: exporter dry-run must report zero creates/updates/deletes.
const dry = spawnSync('bun', ['run', join(REPO, 'scripts/export-skills-corpus.ts')], { encoding: 'utf8' })
if (dry.status !== 0) {
  fail(`exporter dry-run errored:\n${(dry.stderr || dry.stdout).slice(0, 800)}`)
} else {
  const changed = (dry.stdout.match(/^\s+(CREATE|UPDATE|DELETE)\s/gm) ?? []).length
  if (changed > 0) {
    fail(`generated targets have drifted from skills-corpus (${changed} pending changes) — ` +
      'run: bun run scripts/export-skills-corpus.ts --apply')
  }
}

if (failures) {
  console.error(`\nskills-corpus validation: ${failures} failure(s)`)
  process.exit(1)
}
console.log(`skills-corpus validation: ${ids.length} skills OK, generated targets in sync`)
