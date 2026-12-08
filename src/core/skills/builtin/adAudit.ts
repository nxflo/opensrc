import type { SkillDefinition } from '../types.js'

export const adAuditSkill: SkillDefinition = {
  name: 'audit',
  description: 'Audit paid performance and messaging quality with prioritized actions.',
  whenToUse: 'Use when the user asks why ads underperform or requests optimization recommendations.',
  context: 'inline',
  postConditions: [{ type: 'budget_under', usd_per_invocation: 0.5 }],
  getPrompt: (args, client) => {
    const period = typeof args.period === 'string' ? args.period : 'most recent period'
    return [
      `Skill: audit (client=${client})`,
      '1. Load ad performance report for requested period.',
      '2. Diagnose top 3 bottlenecks (offer, audience, creative, funnel friction).',
      '3. Score current copy against brand voice and conversion rules.',
      '4. Return prioritized fixes: quick wins this week, structural fixes this month.',
      `Period: ${period}`,
    ].join('\n')
  },
}
