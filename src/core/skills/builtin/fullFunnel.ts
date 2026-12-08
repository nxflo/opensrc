import type { SkillDefinition, SkillResult } from '../types.js'

export const fullFunnelSkill: SkillDefinition = {
  name: 'full_funnel',
  description: 'End-to-end marketing funnel: research → content → ads → emails → tracking → brand review.',
  whenToUse: 'Use when the user needs a complete marketing activation across all functions.',
  context: 'fork',
  postConditions: [{ type: 'budget_under', usd_per_invocation: 5.0 }],

  execute: (args, client): SkillResult => {
    const goal = typeof args.goal === 'string' ? args.goal : 'Drive qualified pipeline'
    const offer = typeof args.offer === 'string' ? args.offer : 'Primary service offer'

    return {
      mode: 'team',
      tasks: [
        {
          id: 'research',
          name: 'Market & brand research',
          agentType: 'researcher',
          prompt: `For client "${client}", pull all brand context: voice, personas, offers, competitors, recent performance. Summarize findings for the team.`,
          dependsOn: [],
        },
        {
          id: 'positioning',
          name: 'Positioning & messaging framework',
          agentType: 'product_marketer',
          prompt: `For client "${client}", create a messaging framework for goal: ${goal}. Offer: ${offer}. Use research findings. Include: value proposition, 3 key differentiators, objection handling, proof points. Return the framework for orchestrator review.`,
          expectedOutput: 'Messaging framework with value proposition, differentiators, objections, and proof points.',
          dependsOn: ['research'],
        },
        {
          id: 'content_plan',
          name: 'Content strategy & calendar',
          agentType: 'content_strategist',
          prompt: `For client "${client}", create a 30-day content calendar supporting goal: ${goal}. Align with the positioning framework. Include posts for Facebook, Instagram, LinkedIn. 2 posts/day. Each post needs platform-specific copy. Return the calendar for orchestrator review.`,
          expectedOutput: '30-day content calendar with platform-specific copy and content pillars.',
          dependsOn: ['positioning'],
        },
        {
          id: 'ad_campaigns',
          name: 'Paid media campaign build',
          agentType: 'media_buyer',
          prompt: `For client "${client}", build campaign structures for Meta and Google. Goal: ${goal}. Offer: ${offer}. Use positioning framework for ad copy. Include: campaign structure, audience targeting, budget allocation, bid strategy, 3 ad variations per platform. Return the campaign plan for orchestrator review.`,
          expectedOutput: 'Paid media campaign plan with structure, audiences, budget allocation, bid strategy, and ad variations.',
          dependsOn: ['positioning'],
        },
        {
          id: 'email_sequences',
          name: 'Email drip sequences',
          agentType: 'lifecycle_manager',
          prompt: `For client "${client}", build a 5-email nurture sequence for leads generated from paid campaigns. Goal: ${goal}. Offer: ${offer}. Include: entry trigger, timing cadence, subject lines, body copy, CTAs, exit criteria. Coordinate suppression with paid campaigns. Return the sequence for orchestrator review.`,
          expectedOutput: 'Five-email nurture sequence with trigger, cadence, subject lines, body copy, CTAs, and exit criteria.',
          dependsOn: ['positioning'],
        },
        {
          id: 'seo_audit',
          name: 'SEO/AEO optimization',
          agentType: 'seo_specialist',
          prompt: `For client "${client}", create SEO recommendations to support the content plan. Include: target keywords, schema markup suggestions, meta descriptions for key pages, internal linking strategy. Focus on AEO — structure content for AI answer engine citations.`,
          dependsOn: ['content_plan'],
        },
        {
          id: 'tracking_plan',
          name: 'Tracking & measurement setup',
          agentType: 'ops_engineer',
          prompt: `For client "${client}", define the measurement plan for this campaign. Include: UTM taxonomy for all channels, conversion events to track, CAPI event mapping, GA4 custom events, attribution model recommendation. Verify pixel and CAPI readiness.`,
          dependsOn: ['ad_campaigns'],
        },
        {
          id: 'brand_review',
          name: 'Brand consistency review',
          agentType: 'brand_guardian',
          prompt: `Review ALL content produced for "${client}" across all tasks (ads, emails, social posts, content calendar). Score each asset on brand voice compliance (1-10). Flag anything off-brand. Provide specific rewrite suggestions for anything below 7.`,
          dependsOn: ['content_plan', 'ad_campaigns', 'email_sequences'],
        },
        {
          id: 'revenue_forecast',
          name: 'Revenue impact projection',
          agentType: 'revops_analyst',
          prompt: `For client "${client}", project the revenue impact of this campaign plan. Use the ad campaign budgets, historical conversion rates, and email sequence benchmarks. Include: expected leads, projected pipeline, estimated CAC, forecasted ROAS. Flag assumptions.`,
          dependsOn: ['ad_campaigns', 'email_sequences', 'tracking_plan'],
        },
      ],
    }
  },
}
