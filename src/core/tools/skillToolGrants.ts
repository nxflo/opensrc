/**
 * skillToolGrants.ts — narrow a markdown skill's frontmatter `tools:` list to the
 * names the orchestrator may actually be granted, and apply that at boot.
 *
 * Two entrypoints:
 *
 *   filterSkillGrantedTools(names, registry, principal?)
 *     → { granted: string[], dropped: [{ name, reason }] }
 *     Pure. Called per invocation from agentRunner's `skill` interception (with the
 *     live principal, so RBAC/superuser scoping applies) and by applySkillToolGrants
 *     at boot (no principal).
 *
 *   applySkillToolGrants(skills, registry)
 *     → [{ skill, granted, dropped }]
 *     MUTATES each skill's `tools` to the granted subset and returns a report.
 *     Intended one-line call site: registerMarkdownSkills() in ./index.ts, right
 *     after loadMarkdownSkills() returns and before skillRegistry.register():
 *
 *       const grantReport = applySkillToolGrants(result.skills, toolRegistry)
 *
 *     Skills with no `tools` key, or an empty list, are left untouched and omitted
 *     from the report.
 *
 * Drop rules, applied in this order (first match wins):
 *   orchestration  — agent | skill | team | consult_oracle | request_clarification
 *   unknown        — registry.get(name) is undefined
 *   not_read_only  — tool.isReadOnly({}) is not `true`, or throws
 *   superuser      — principal supplied, toolRequiresSuperuser(name) and the
 *                    principal is not an elevated superuser
 *   permission     — principal supplied, permissionRequiredForTool(name) is set and
 *                    the principal lacks it
 *
 * Names are deduped (first occurrence wins) with order preserved.
 *
 * The registry parameter is typed structurally so this module has no dependency on
 * ./index.ts — index.ts imports THIS module statically for the boot pass (no cycle:
 * the only import here is ../auth/rbac.js), and tests can hand in a fake registry.
 * It deliberately calls `registry.get(name)?.isReadOnly({})` rather than
 * `ToolRegistry.isReadOnly(name, {})`: the latter schema-parses the input first and
 * returns false for every tool with required fields, which would reject legitimate
 * read-only reporting tools.
 */
import {
  hasWorkspacePermission,
  permissionRequiredForTool,
  principalIsElevatedSuperuser,
  toolRequiresSuperuser,
} from '../auth/rbac.js'

export type SkillToolDropReason = 'orchestration' | 'unknown' | 'not_read_only' | 'superuser' | 'permission'

export interface SkillToolDrop {
  name: string
  reason: SkillToolDropReason
}

export interface SkillToolGrant {
  granted: string[]
  dropped: SkillToolDrop[]
}

/** Structural view of ToolRegistry — only what the filter needs. */
export interface SkillToolRegistryLike {
  get(name: string): { isReadOnly(input: Record<string, unknown>): boolean } | undefined
}

/** Structural match for rbac.ts's WorkspacePrincipal and agents/runner.ts's AgentPrincipal. */
export interface WorkspacePrincipalLike {
  role?: string | null
  isSuperuser?: boolean
}

/** Meta-dispatch / discipline tools a skill can never grant itself. */
export const SKILL_TOOL_ORCHESTRATION_NAMES: ReadonlySet<string> = new Set([
  'agent',
  'skill',
  'team',
  'consult_oracle',
  'request_clarification',
])

function isReadOnlyTool(tool: { isReadOnly(input: Record<string, unknown>): boolean }): boolean {
  try {
    return tool.isReadOnly({}) === true
  } catch {
    return false
  }
}

function dropReasonFor(
  name: string,
  registry: SkillToolRegistryLike,
  principal: WorkspacePrincipalLike | undefined,
): SkillToolDropReason | null {
  if (SKILL_TOOL_ORCHESTRATION_NAMES.has(name)) return 'orchestration'
  const tool = registry.get(name)
  if (!tool) return 'unknown'
  if (!isReadOnlyTool(tool)) return 'not_read_only'
  if (principal) {
    if (toolRequiresSuperuser(name) && !principalIsElevatedSuperuser(principal)) return 'superuser'
    const required = permissionRequiredForTool(name)
    if (required && !hasWorkspacePermission(principal, required)) return 'permission'
  }
  return null
}

/**
 * Filter skill-declared tool names to KNOWN + READ-ONLY (+ RBAC/superuser when a
 * principal is supplied). Dedupes, preserves first-seen order.
 */
export function filterSkillGrantedTools(
  names: string[],
  registry: SkillToolRegistryLike,
  principal?: WorkspacePrincipalLike,
): SkillToolGrant {
  const granted: string[] = []
  const dropped: SkillToolDrop[] = []
  const seen = new Set<string>()

  for (const raw of names) {
    const name = typeof raw === 'string' ? raw.trim() : ''
    if (!name || seen.has(name)) continue
    seen.add(name)
    const reason = dropReasonFor(name, registry, principal)
    if (reason) {
      dropped.push({ name, reason })
    } else {
      granted.push(name)
    }
  }

  return { granted, dropped }
}

export interface SkillToolGrantReport {
  skill: string
  granted: string[]
  dropped: SkillToolDrop[]
}

/**
 * Boot-time pass: mutate each skill's `tools` to the known + read-only subset and
 * return a per-skill report for logging. No principal is applied here — the
 * per-invocation filter in agentRunner handles RBAC/superuser against the live seat.
 *
 * Call site (one line, in registerMarkdownSkills after loadMarkdownSkills):
 *   const grantReport = applySkillToolGrants(result.skills, toolRegistry)
 */
export function applySkillToolGrants(
  skills: Array<{ name: string; tools?: string[] }>,
  registry: SkillToolRegistryLike,
): SkillToolGrantReport[] {
  const report: SkillToolGrantReport[] = []
  for (const skill of skills) {
    if (!Array.isArray(skill.tools) || skill.tools.length === 0) continue
    const grant = filterSkillGrantedTools(skill.tools, registry)
    skill.tools = grant.granted
    report.push({ skill: skill.name, granted: grant.granted, dropped: grant.dropped })
  }
  return report
}
