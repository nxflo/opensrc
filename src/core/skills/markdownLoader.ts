/**
 * markdownLoader.ts — load markdown skill specs as live SkillDefinition objects.
 *
 * Flow:
 *   1. Scan a directory for *.md files (default: src/core/skills/vault-skills/, a symlink into the vault)
 *   2. Parse each file's YAML frontmatter + body sections
 *   3. Build a SkillDefinition whose getPrompt() renders Procedure + Failure modes + Learnings Hook
 *   4. Translate the frontmatter `verification:` block into PostCondition[] on the definition
 *   5. Return the set so the registry can register them alongside TS builtins
 *
 * The adapter keeps the "skill is a running program" abstraction uniform — the orchestrator
 * doesn't need to know whether a skill came from TS code or a markdown file.
 *
 * Skill-id collisions: the daemon's registerMarkdownSkills() checks for collisions against
 * existing builtins. Vault wins per the plan. Collisions are logged so they're visible at boot.
 */
import { readdir, readFile } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { SkillDefinition, SkillContextMode } from './types.js'
import type { PostCondition } from './postConditions.js'

// --- Frontmatter shape expected in markdown skill specs ---

interface SkillFrontmatter {
  /** skill_id is the registry key (e.g. "01-research"). REQUIRED. */
  skill_id?: string
  /** short description for routing. REQUIRED. */
  description?: string
  /** human-readable "when do I use this" for the orchestrator. REQUIRED. */
  whenToUse?: string
  /** 'inline' = prompt generator, 'fork' = spawn sub-agents. Default 'inline'. */
  context?: SkillContextMode
  /** status: only 'live' skills are registered. */
  status?: 'live' | 'draft' | 'archived' | 'stub'
  /** optional code-enforced verification. */
  verification?: PostCondition[]
  /**
   * optional read-only tool names to grant the orchestrator while this skill runs.
   * Kept as `unknown` here — the loader only keeps string entries; it does NOT consult
   * the tool registry (import cycle). Boot-time filtering happens in
   * ../tools/skillToolGrants.ts via applySkillToolGrants().
   */
  tools?: unknown
  /** provenance marker (set by loader, not expected in source file). */
  type?: string
  /** permitted but unused by loader — tags, aliases, updated, etc. */
  [key: string]: unknown
}

// --- Parsed markdown shape ---

interface ParsedMarkdown {
  frontmatter: SkillFrontmatter
  sections: Map<string, string>
}

/**
 * Split a markdown file into frontmatter + top-level h2 sections.
 * Sections are keyed by header text (e.g. "Procedure") without the `## ` prefix.
 */
function parseSkillMarkdown(raw: string, filePath: string): ParsedMarkdown {
  const fmMatch = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
  if (!fmMatch) {
    throw new Error(`${filePath}: no frontmatter block`)
  }
  const fm = (parseYaml(fmMatch[1]) as SkillFrontmatter | null) ?? {}
  const body = fmMatch[2]

  // Split on top-level h2 headers. We track the current heading to accumulate lines.
  const sections = new Map<string, string>()
  let currentHeading: string | null = null
  let buffer: string[] = []

  const flush = () => {
    if (currentHeading) {
      sections.set(currentHeading, buffer.join('\n').trim())
    }
  }

  for (const line of body.split('\n')) {
    const h2 = line.match(/^## +(.+?)\s*$/)
    if (h2) {
      flush()
      currentHeading = h2[1]
      buffer = []
    } else {
      buffer.push(line)
    }
  }
  flush()

  return { frontmatter: fm, sections }
}

/**
 * Render the skill's runtime prompt from its parsed markdown.
 * The agent sees: the short description + procedure + failure modes + learnings hook.
 * Verification is NOT included here — it runs as code-enforced post-conditions.
 */
function renderPrompt(parsed: ParsedMarkdown, args: Record<string, unknown>, client: string): string {
  const lines: string[] = []
  const fm = parsed.frontmatter
  const id = fm.skill_id ?? 'unknown'

  lines.push(`Skill: ${id} (client=${client})`)
  if (fm.description) lines.push(fm.description)
  lines.push('')

  const procedure = parsed.sections.get('Procedure')
  if (procedure) {
    lines.push('## Procedure')
    lines.push(procedure)
    lines.push('')
  }

  const failureModes = parsed.sections.get('Failure modes')
  if (failureModes) {
    lines.push('## Failure modes')
    lines.push(failureModes)
    lines.push('')
  }

  const learningsHook = parsed.sections.get('Learnings Hook')
  if (learningsHook) {
    lines.push('## Learnings Hook (emit this structured output on completion)')
    lines.push(learningsHook)
    lines.push('')
  }

  // Inputs section (for reference by the model)
  const inputs = parsed.sections.get('Inputs')
  if (inputs) {
    lines.push('## Inputs contract')
    lines.push(inputs)
    lines.push('')
  }

  // Args actually passed for this invocation
  if (Object.keys(args).length > 0) {
    lines.push('## Invocation args')
    lines.push('```json')
    lines.push(JSON.stringify(args, null, 2))
    lines.push('```')
  }

  return lines.join('\n')
}

// --- Main loader ---

export interface MarkdownSkillLoadResult {
  skills: SkillDefinition[]
  errors: { file: string; reason: string }[]
  skipped: { file: string; reason: string }[]
}

/**
 * Load all markdown skills from a directory. Returns skills + any per-file errors.
 *
 * Rules:
 * - Files starting with `_` are skipped (e.g. _README.md)
 * - Files without valid frontmatter are reported as errors
 * - Files with status != 'live' are skipped (not errors)
 * - Collision handling: delegated to the caller (registry policy decision)
 */
export async function loadMarkdownSkills(dir: string): Promise<MarkdownSkillLoadResult> {
  const result: MarkdownSkillLoadResult = { skills: [], errors: [], skipped: [] }

  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch (err) {
    result.errors.push({ file: dir, reason: `readdir failed: ${(err as Error).message}` })
    return result
  }

  for (const entry of entries) {
    if (!entry.endsWith('.md')) continue
    if (entry.startsWith('_')) {
      result.skipped.push({ file: entry, reason: 'underscore-prefixed' })
      continue
    }

    const fullPath = join(dir, entry)
    let raw: string
    try {
      raw = await readFile(fullPath, 'utf-8')
    } catch (err) {
      result.errors.push({ file: entry, reason: `read failed: ${(err as Error).message}` })
      continue
    }

    let parsed: ParsedMarkdown
    try {
      parsed = parseSkillMarkdown(raw, fullPath)
    } catch (err) {
      result.errors.push({ file: entry, reason: (err as Error).message })
      continue
    }

    const fm = parsed.frontmatter
    const skillId = fm.skill_id ?? basename(entry, '.md')

    if (!fm.description) {
      result.errors.push({ file: entry, reason: 'missing frontmatter.description' })
      continue
    }
    if (!fm.whenToUse) {
      result.errors.push({ file: entry, reason: 'missing frontmatter.whenToUse' })
      continue
    }

    if (fm.status && fm.status !== 'live') {
      result.skipped.push({ file: entry, reason: `status=${fm.status}` })
      continue
    }

    const skill: SkillDefinition = {
      name: skillId,
      description: fm.description,
      whenToUse: fm.whenToUse,
      context: fm.context === 'fork' ? 'fork' : 'inline',
      postConditions: Array.isArray(fm.verification) ? fm.verification : undefined,
      tools: Array.isArray(fm.tools) ? fm.tools.filter((t): t is string => typeof t === 'string') : undefined,
      provenance: 'markdown',
      getPrompt: (args, client) => renderPrompt(parsed, args, client),
    }

    result.skills.push(skill)
  }

  return result
}
