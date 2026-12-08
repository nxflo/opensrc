import type { SkillDefinition } from '../types.js'

export const brandOnboardSkill: SkillDefinition = {
  name: 'onboard',
  description: 'Guide first-time brand setup with memory capture.',
  whenToUse: 'Use when a new workspace needs initial brand strategy setup.',
  context: 'inline',
  postConditions: [{ type: 'budget_under', usd_per_invocation: 0.75 }],
  getPrompt: (args, client) => {
    const notes = typeof args.notes === 'string' ? args.notes.trim() : ''
    const includeLaunchBundle = args.includeLaunchBundle !== false
    return [
      `Skill: onboard (client=${client})`,
      '1. Parse the provided notes and extract: brand, audience, tone, offers, goals, channels, competitors, constraints, and proof/performance details.',
      '2. Save structured onboarding artifacts using save_* tools (minimum: brand voice, one persona, one offer, one competitor if available).',
      '3. Fill gaps with explicit assumptions and mark assumptions clearly.',
      '4. Return a concise onboarding summary and missing-input checklist.',
      ...(includeLaunchBundle ? [
        '5. Generate launch bundle: campaign brief, 2-week content calendar, Google ad copy set, and a 3-email sequence.',
      ] : []),
      notes ? `Provided raw notes:\n${notes}` : 'No raw notes were supplied. Ask focused follow-up questions before saving.',
    ].join('\n')
  },
}
