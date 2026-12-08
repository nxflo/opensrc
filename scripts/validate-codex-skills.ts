#!/usr/bin/env bun
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { parse as parseYaml } from 'yaml'

type SkillFrontmatter = {
  name?: unknown
  skill_id?: string
  description?: unknown
  status?: string
}

type OpenAiYaml = {
  interface?: {
    display_name?: unknown
    short_description?: unknown
    default_prompt?: unknown
  }
}

const MAX_SKILL_NAME_LENGTH = 64
const ALLOWED_FRONTMATTER = new Set(['name', 'description', 'license', 'allowed-tools', 'metadata'])

const repoRoot = process.cwd()
const codexHome = process.env.CODEX_HOME || join(process.env.HOME || '.', '.codex')
const outDir = process.env.CODEX_SKILLS_DIR || join(codexHome, 'skills')

function parseSkillFrontmatter(skillMd: string, label: string): { frontmatter?: Record<string, unknown>; errors: string[] } {
  const content = readFileSync(skillMd, 'utf8')
  if (!content.startsWith('---')) return { errors: [`${label}: no YAML frontmatter found`] }

  const match = content.match(/^---\n([\s\S]*?)\n---/)
  if (!match) return { errors: [`${label}: invalid frontmatter format`] }

  try {
    const parsed = parseYaml(match[1])
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { errors: [`${label}: frontmatter must be a YAML dictionary`] }
    }
    return { frontmatter: parsed as Record<string, unknown>, errors: [] }
  } catch (err) {
    return { errors: [`${label}: invalid YAML frontmatter: ${errorMessage(err)}`] }
  }
}

function expectedVaultSkillNames(): string[] {
  const sourceDir = join(repoRoot, 'src/core/skills/vault-skills')
  if (!existsSync(sourceDir)) return []

  const names: string[] = []
  for (const file of readdirSync(sourceDir).filter((entry) => /^\d\d-.*\.md$/.test(entry)).sort()) {
    const sourcePath = join(sourceDir, file)
    const parsed = parseSkillFrontmatter(sourcePath, sourcePath)
    if (!parsed.frontmatter) continue
    const fm = parsed.frontmatter as SkillFrontmatter
    if (fm.status && fm.status !== 'live') continue
    const skillId = fm.skill_id || basename(file, '.md')
    names.push(`nxflo-${skillId}`)
  }
  return names
}

function expectedSkillNames(): string[] {
  const names = [
    ...expectedVaultSkillNames(),
    'nxflo-runtime-skills',
    'nxflo-agent-routing',
    'nxflo-search-schema',
    'nxflo-codex-init',
  ]

  return [...new Set(names)].sort()
}

function validateSkill(skillDir: string): string[] {
  const skillName = basename(skillDir)
  const errors: string[] = []
  const skillMd = join(skillDir, 'SKILL.md')
  if (!existsSync(skillMd)) return [`${skillName}: SKILL.md not found`]

  const parsed = parseSkillFrontmatter(skillMd, skillName)
  errors.push(...parsed.errors)
  const frontmatter = parsed.frontmatter
  if (!frontmatter) return errors

  const unexpected = Object.keys(frontmatter).filter((key) => !ALLOWED_FRONTMATTER.has(key))
  if (unexpected.length > 0) {
    errors.push(`${skillName}: unexpected frontmatter keys: ${unexpected.sort().join(', ')}`)
  }

  const name = frontmatter.name
  if (typeof name !== 'string' || name.trim() === '') {
    errors.push(`${skillName}: missing string frontmatter name`)
  } else {
    const normalizedName = name.trim()
    if (!/^[a-z0-9-]+$/.test(normalizedName)) {
      errors.push(`${skillName}: name must be hyphen-case lowercase letters, digits, and hyphens`)
    }
    if (normalizedName.startsWith('-') || normalizedName.endsWith('-') || normalizedName.includes('--')) {
      errors.push(`${skillName}: name cannot start/end with hyphen or contain consecutive hyphens`)
    }
    if (normalizedName.length > MAX_SKILL_NAME_LENGTH) {
      errors.push(`${skillName}: name is too long (${normalizedName.length} > ${MAX_SKILL_NAME_LENGTH})`)
    }
    if (normalizedName !== skillName) {
      errors.push(`${skillName}: frontmatter name "${normalizedName}" must match folder name`)
    }
  }

  const description = frontmatter.description
  if (typeof description !== 'string' || description.trim() === '') {
    errors.push(`${skillName}: missing string frontmatter description`)
  } else {
    const normalizedDescription = description.trim()
    if (normalizedDescription.includes('<') || normalizedDescription.includes('>')) {
      errors.push(`${skillName}: description cannot contain angle brackets`)
    }
    if (normalizedDescription.length > 1024) {
      errors.push(`${skillName}: description is too long (${normalizedDescription.length} > 1024)`)
    }
  }

  errors.push(...validateOpenAiYaml(skillDir, skillName))
  return errors
}

function validateOpenAiYaml(skillDir: string, skillName: string): string[] {
  const openAiPath = join(skillDir, 'agents/openai.yaml')
  if (!existsSync(openAiPath)) return [`${skillName}: agents/openai.yaml not found`]

  try {
    const parsed = parseYaml(readFileSync(openAiPath, 'utf8')) as OpenAiYaml
    const iface = parsed?.interface
    if (!iface || typeof iface !== 'object') return [`${skillName}: agents/openai.yaml missing interface block`]

    const errors: string[] = []
    for (const key of ['display_name', 'short_description', 'default_prompt'] as const) {
      if (typeof iface[key] !== 'string' || iface[key]?.trim() === '') {
        errors.push(`${skillName}: agents/openai.yaml missing string interface.${key}`)
      }
    }
    return errors
  } catch (err) {
    return [`${skillName}: invalid agents/openai.yaml: ${errorMessage(err)}`]
  }
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

if (!existsSync(outDir)) {
  console.error(`Codex skills directory not found: ${outDir}`)
  process.exit(1)
}

const expected = expectedSkillNames()
const found = readdirSync(outDir)
  .filter((entry) => entry.startsWith('nxflo-') && existsSync(join(outDir, entry, 'SKILL.md')))
  .sort()
const foundSet = new Set(found)
const errors: string[] = []

for (const name of expected) {
  if (!foundSet.has(name)) errors.push(`missing expected exported skill: ${name}`)
}

for (const name of found) {
  errors.push(...validateSkill(join(outDir, name)))
}

const extra = found.filter((name) => !expected.includes(name))
const summary = {
  outDir,
  expected: expected.length,
  found: found.length,
  extra,
  errors,
}

if (errors.length > 0) {
  console.error(JSON.stringify(summary, null, 2))
  process.exit(1)
}

console.log(JSON.stringify(summary, null, 2))
