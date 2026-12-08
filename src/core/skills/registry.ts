import type { SkillDefinition, SkillResult } from './types.js'
import { resolveSkillResult } from './types.js'

export class SkillRegistry {
  private readonly skills = new Map<string, SkillDefinition>()

  register(skill: SkillDefinition, opts?: { overwrite?: boolean }): this {
    if (this.skills.has(skill.name) && !opts?.overwrite) {
      throw new Error(`Skill already registered: ${skill.name}`)
    }
    this.skills.set(skill.name, skill)
    return this
  }

  get(name: string): SkillDefinition | undefined {
    return this.skills.get(name)
  }

  getAll(): SkillDefinition[] {
    return Array.from(this.skills.values())
  }

  list(): SkillDefinition[] {
    return this.getAll()
  }

  /** Resolve a skill into either an inline prompt or a team task plan */
  async resolve(name: string, args: Record<string, unknown>, client: string): Promise<SkillResult> {
    const skill = this.skills.get(name)
    if (!skill) {
      throw new Error(`Unknown skill: ${name}`)
    }
    return resolveSkillResult(skill, args, client)
  }

}
