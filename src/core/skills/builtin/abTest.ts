import type { SkillDefinition } from '../types.js'

export const abTestSkill: SkillDefinition = {
  name: 'ab_test',
  description: 'Generate structured A/B variants for copy experiments.',
  whenToUse: 'Use when the user wants variant testing for headlines, hooks, emails, or ads.',
  context: 'inline',
  postConditions: [{ type: 'budget_under', usd_per_invocation: 0.3 }],
  getPrompt: (args, client) => {
    const asset = typeof args.asset === 'string' ? args.asset : 'ad copy'
    const variants = typeof args.variants === 'number' ? Math.max(2, Math.min(8, Math.floor(args.variants))) : 4
    return [
      `Skill: ab_test (client=${client})`,
      '1. Keep the offer fixed; vary one major variable per test axis.',
      '2. Generate variants with clear labels and hypothesis per variant.',
      '3. Include a recommended run order and success metric.',
      `Asset: ${asset}`,
      `Variant count: ${variants}`,
    ].join('\n')
  },
}
