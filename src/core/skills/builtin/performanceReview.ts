import type { SkillDefinition, SkillResult } from '../types.js'

export const performanceReviewSkill: SkillDefinition = {
  name: 'performance_review',
  description: 'Cross-functional performance audit: ad metrics, content performance, funnel health, and revenue attribution.',
  whenToUse: 'Use when the user wants a comprehensive review of marketing performance across all channels.',
  context: 'fork',
  postConditions: [{ type: 'budget_under', usd_per_invocation: 2.0 }],

  execute: (args, client): SkillResult => {
    const period = typeof args.period === 'string' ? args.period : 'last 30 days'

    return {
      mode: 'team',
      tasks: [
        {
          id: 'ad_audit',
          name: 'Paid media performance audit',
          agentType: 'media_buyer',
          prompt: `For client "${client}", audit all active campaigns for the ${period}. Report: spend, impressions, clicks, CTR, CPC, conversions, CPA, ROAS by platform and campaign. Identify top 3 winners and bottom 3 underperformers. Recommend budget reallocations.`,
          dependsOn: [],
        },
        {
          id: 'content_audit',
          name: 'Content performance analysis',
          agentType: 'content_strategist',
          prompt: `For client "${client}", analyze content performance for the ${period}. Review: engagement rates, reach, shares by platform and content type. Identify top-performing content themes and formats. Recommend content calendar adjustments.`,
          dependsOn: [],
        },
        {
          id: 'tracking_audit',
          name: 'Tracking & data integrity check',
          agentType: 'ops_engineer',
          prompt: `For client "${client}", audit tracking health for the ${period}. Check: pixel firing rates, CAPI event delivery, UTM consistency, conversion discrepancies between platforms. Flag any signal loss or data gaps.`,
          dependsOn: [],
        },
        {
          id: 'funnel_analysis',
          name: 'Funnel health analysis',
          agentType: 'analyst',
          prompt: `For client "${client}", analyze the full funnel for the ${period}. Map: impression → click → landing page → lead → MQL → opportunity → close. Identify the biggest drop-off points and recommend fixes.`,
          dependsOn: ['ad_audit', 'tracking_audit'],
        },
        {
          id: 'revenue_report',
          name: 'Revenue attribution report',
          agentType: 'revops_analyst',
          prompt: `For client "${client}", create a revenue attribution report for the ${period}. Map marketing spend to pipeline and closed revenue by channel. Calculate blended CAC, channel-specific CAC, and LTV:CAC ratio. Compare against previous period. Executive summary format.`,
          dependsOn: ['ad_audit', 'funnel_analysis'],
        },
      ],
    }
  },
}
