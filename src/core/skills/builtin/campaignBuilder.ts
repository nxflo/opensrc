import type { SkillDefinition, SkillResult } from '../types.js'

export const campaignBuilderSkill: SkillDefinition = {
  name: 'campaign',
  description: 'Build a full campaign package from a single objective.',
  whenToUse: 'Use when the user asks for a complete multi-asset campaign build.',
  context: 'fork',
  postConditions: [{ type: 'budget_under', usd_per_invocation: 2.5 }],

  execute: (args, client): SkillResult => {
    const goal = typeof args.goal === 'string' ? args.goal : 'Drive qualified pipeline'
    const offer = typeof args.offer === 'string' ? args.offer : 'Primary service offer'
    const channels = Array.isArray(args.channels)
      ? args.channels.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      : ['facebook', 'instagram', 'email', 'google_search']

    return {
      mode: 'team',
      tasks: [
        {
          id: 'research',
          name: 'Pull brand data & performance',
          agentType: 'researcher',
          prompt: `For client "${client}", retrieve all available brand context: brand voice, personas, offers, competitors, and recent ad performance. Report everything you find in a structured summary.`,
          dependsOn: [],
        },
        {
          id: 'brief',
          name: 'Write campaign brief',
          agentType: 'general',
          prompt: `Write a campaign brief for "${client}". Goal: ${goal}. Offer: ${offer}. Channels: ${channels.join(', ')}. Use the research findings from shared context to inform the brief. Include: objective, target audience, key messages, channel strategy, timeline, KPIs, and budget recommendation. Return the brief for orchestrator review.`,
          expectedOutput: 'Campaign brief with objective, audience, messages, channel strategy, timeline, KPIs, and budget recommendation.',
          dependsOn: ['research'],
        },
        {
          id: 'ads',
          name: 'Write ad copy variations',
          agentType: 'copywriter',
          prompt: `For client "${client}", write 3 Facebook/Instagram ad copy variations based on the campaign brief in shared context. Goal: ${goal}. Offer: ${offer}. Each ad needs: headline (≤40 chars), primary text (≤125 chars), description (≤30 chars), and CTA. Follow the client's brand voice exactly. Return all variations for orchestrator review.`,
          expectedOutput: 'Three Meta ad variations with headline, primary text, description, CTA, and character-limit notes.',
          dependsOn: ['brief'],
        },
        {
          id: 'emails',
          name: 'Write email sequence',
          agentType: 'copywriter',
          prompt: `For client "${client}", write a 3-email promotional sequence based on the campaign brief in shared context. Goal: ${goal}. Offer: ${offer}. Each email needs: subject line, preview text, and body. Follow brand voice. Include clear CTAs. Return the sequence for orchestrator review.`,
          expectedOutput: 'Three-email promotional sequence with subject, preview text, body, CTA, and timing notes.',
          dependsOn: ['brief'],
        },
        ...(channels.includes('google_search') ? [{
          id: 'google_ads',
          name: 'Write Google Search ads',
          agentType: 'copywriter' as const,
          prompt: `For client "${client}", write Google Search ad copy based on the campaign brief in shared context. Goal: ${goal}. Offer: ${offer}. Generate 15 headlines (≤30 chars each) and 4 descriptions (≤90 chars each). Flag any that exceed limits. Return the ad set for orchestrator review.`,
          expectedOutput: 'Google Search ad set with 15 headlines, 4 descriptions, and character-limit validation.',
          dependsOn: ['brief'],
        }] : []),
        {
          id: 'review',
          name: 'Review & score all assets',
          agentType: 'analyst',
          prompt: `Review all campaign assets produced for "${client}" (available in shared context). Score each asset on: brand voice compliance (1-10), CTA clarity (1-10), character limit compliance (pass/fail), and conversion potential (1-10). Flag specific issues and suggest rewrites for any asset scoring below 7. Provide an overall campaign readiness score.`,
          dependsOn: ['ads', 'emails', ...(channels.includes('google_search') ? ['google_ads'] : [])],
        },
      ],
    }
  },
}
