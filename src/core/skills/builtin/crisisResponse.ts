import type { SkillDefinition, SkillResult } from '../types.js'

export const crisisResponseSkill: SkillDefinition = {
  name: 'crisis',
  description: 'Rapid crisis response: pause ads, draft statements, monitor sentiment, coordinate messaging.',
  whenToUse: 'Use when there is negative press, a PR crisis, or urgent reputation issue requiring coordinated response.',
  context: 'fork',
  postConditions: [{ type: 'budget_under', usd_per_invocation: 1.5 }],

  execute: (args, client): SkillResult => {
    const issue = typeof args.issue === 'string' ? args.issue : 'Unspecified crisis'

    return {
      mode: 'team',
      tasks: [
        {
          id: 'assess',
          name: 'Situation assessment',
          agentType: 'researcher',
          prompt: `For client "${client}", rapidly assess the situation: ${issue}. Identify: what happened, who is affected, current reach/amplification, sentiment, key stakeholders involved. Report facts only — no speculation.`,
          dependsOn: [],
        },
        {
          id: 'ad_pause',
          name: 'Evaluate ad campaigns',
          agentType: 'media_buyer',
          prompt: `For client "${client}", review all active campaigns in light of: ${issue}. Recommend which campaigns to pause, modify, or keep running. Flag any ad copy that could be tone-deaf given the situation.`,
          dependsOn: ['assess'],
        },
        {
          id: 'response_draft',
          name: 'Draft public response',
          agentType: 'pr_specialist',
          prompt: `For client "${client}", draft crisis response materials for: ${issue}. Include: holding statement (immediate), full public statement, Q&A document for media, internal talking points. Tone: factual, empathetic, responsible. Do not admit liability without explicit instruction.`,
          dependsOn: ['assess'],
        },
        {
          id: 'social_response',
          name: 'Social media response plan',
          agentType: 'social_manager',
          prompt: `For client "${client}", create a social response plan for: ${issue}. Include: response templates for comments/DMs, escalation criteria, monitoring keywords, recommended posting cadence during crisis. Pause scheduled posts that could conflict.`,
          dependsOn: ['assess', 'response_draft'],
        },
        {
          id: 'brand_align',
          name: 'Ensure response alignment',
          agentType: 'brand_guardian',
          prompt: `Review all crisis response materials for "${client}". Ensure consistent messaging across PR statement, social responses, and any modified ad copy. Flag any contradictions or tone mismatches. This is high-stakes — accuracy and consistency are critical.`,
          dependsOn: ['response_draft', 'social_response', 'ad_pause'],
        },
      ],
    }
  },
}
