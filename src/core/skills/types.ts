import type { TaskInput } from '../teams/taskQueue.js'
import type { PostCondition } from './postConditions.js'

export type SkillContextMode = 'inline' | 'fork'

export type SkillResult =
  | { mode: 'inline'; prompt: string }
  | { mode: 'team'; tasks: TaskInput[] }

export interface SkillDefinition {
  name: string
  description: string
  whenToUse: string
  context: SkillContextMode

  /**
   * Returns either:
   * - A prompt string (legacy inline mode, wrapped as { mode: 'inline', prompt })
 * - A SkillResult with mode 'inline' or 'team'
 *
 * Team skills describe a deterministic task graph for the orchestrator. They do
 * not grant sub-agents full execution authority: team tasks run through the
 * Team harness with read-only or no-tool access, per-task budgets, and explicit
 * handoff outputs for any write/send/save/deploy work.
   *
   * One of execute or getPrompt must be provided.
   */
  execute?: (args: Record<string, unknown>, client: string) => Promise<SkillResult> | SkillResult

  /** Legacy inline prompt generator. Use execute() for new skills. */
  getPrompt?: (args: Record<string, unknown>, client: string) => Promise<string> | string

  /**
   * Code-enforced verification run by the orchestrator after the skill's final turn.
   * Declared by markdown-authored skills in their frontmatter; optional for TypeScript builtins.
   * See ./postConditions.ts for types + runtime.
   */
  postConditions?: PostCondition[]

  /**
   * Read-only tool names this skill asks the orchestrator to be granted for the rest of
   * the message in which it fires. Declared by markdown skills via frontmatter `tools:`.
   * Filtered at boot (known + read-only) by applySkillToolGrants() and re-filtered per
   * invocation against the live principal (RBAC/superuser) in agentRunner's `skill` path.
   * See ../tools/skillToolGrants.ts.
   */
  tools?: string[]

  /**
   * Optional provenance field — "builtin" for TS skills, "markdown" for ones loaded from
   * `src/core/skills/vault-skills/*.md`. Used by boot-time logging and collision resolution.
   */
  provenance?: 'builtin' | 'markdown'
}

/** Helper: normalize a skill's output to SkillResult */
export async function resolveSkillResult(skill: SkillDefinition, args: Record<string, unknown>, client: string): Promise<SkillResult> {
  if (skill.execute) {
    return skill.execute(args, client)
  }
  if (skill.getPrompt) {
    const prompt = await skill.getPrompt(args, client)
    return { mode: 'inline', prompt }
  }
  return { mode: 'inline', prompt: `Skill "${skill.name}" has no execute or getPrompt method.` }
}
