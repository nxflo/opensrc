import type { SkillDefinition, SkillResult } from '../types.js'

export const launchPlaybookSkill: SkillDefinition = {
  name: 'launch',
  description: 'Coordinated product/service launch across all channels with pre-launch, launch day, and post-launch phases.',
  whenToUse: 'Use when the user is launching a new product, service, or feature and needs coordinated multi-channel activation.',
  context: 'fork',
  postConditions: [{ type: 'budget_under', usd_per_invocation: 3.0 }],

  execute: (args, client): SkillResult => {
    const product = typeof args.product === 'string' ? args.product : 'New offering'
    const launchDate = typeof args.date === 'string' ? args.date : 'TBD'

    return {
      mode: 'team',
      tasks: [
        {
          id: 'competitive_intel',
          name: 'Competitive landscape analysis',
          agentType: 'product_marketer',
          prompt: `For client "${client}", analyze the competitive landscape for: ${product}. Identify top 5 competitors, their positioning, pricing, and gaps. Create a battle card and messaging framework that differentiates "${client}".`,
          dependsOn: [],
        },
        {
          id: 'pr_plan',
          name: 'PR & media strategy',
          agentType: 'pr_specialist',
          prompt: `For client "${client}", create a launch PR plan for: ${product}. Launch date: ${launchDate}. Include: press release draft, media target list (10 outlets), pitch email template, embargo strategy, spokesperson prep notes.`,
          dependsOn: ['competitive_intel'],
        },
        {
          id: 'social_launch',
          name: 'Social media launch sequence',
          agentType: 'social_manager',
          prompt: `For client "${client}", create a social launch sequence for: ${product}. Include: 5 teaser posts (pre-launch), launch day posts for each platform, 10 post-launch follow-up posts. Use the competitive positioning from shared context.`,
          dependsOn: ['competitive_intel'],
        },
        {
          id: 'paid_launch',
          name: 'Launch campaign build',
          agentType: 'media_buyer',
          prompt: `For client "${client}", build launch ad campaigns for: ${product}. Phase 1 (awareness, pre-launch): teaser ads. Phase 2 (launch day): conversion-focused. Phase 3 (post-launch): retargeting + social proof. Include budget split across phases.`,
          dependsOn: ['competitive_intel'],
        },
        {
          id: 'launch_emails',
          name: 'Launch email sequence',
          agentType: 'lifecycle_manager',
          prompt: `For client "${client}", create a launch email sequence for: ${product}. Include: announcement email, feature deep-dive, social proof / case study, limited-time offer, last chance. Segment by: existing customers, leads, cold list.`,
          dependsOn: ['competitive_intel'],
        },
        {
          id: 'brand_check',
          name: 'Brand alignment review',
          agentType: 'brand_guardian',
          prompt: `Review all launch materials for "${client}" — PR, social, ads, emails. Ensure consistent messaging, voice, and positioning across all channels. Score and flag issues.`,
          dependsOn: ['pr_plan', 'social_launch', 'paid_launch', 'launch_emails'],
        },
      ],
    }
  },
}
