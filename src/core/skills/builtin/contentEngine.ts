import type { SkillDefinition, SkillResult } from '../types.js'

export const contentEngineSkill: SkillDefinition = {
  name: 'content_engine',
  description: 'Full content production: strategy → creation → SEO optimization → brand review → scheduling.',
  whenToUse: 'Use when the user needs bulk content production with SEO optimization and brand compliance.',
  context: 'fork',
  postConditions: [{ type: 'budget_under', usd_per_invocation: 3.0 }],

  execute: (args, client): SkillResult => {
    const topic = typeof args.topic === 'string' ? args.topic : 'Core service offering'
    const days = typeof args.days === 'number' ? args.days : 30
    const platforms = Array.isArray(args.platforms)
      ? args.platforms.filter((p): p is string => typeof p === 'string')
      : ['facebook', 'instagram', 'linkedin']

    return {
      mode: 'team',
      tasks: [
        {
          id: 'research',
          name: 'Brand & audience research',
          agentType: 'researcher',
          prompt: `For client "${client}", pull brand voice, personas, offers, and competitors. Also identify trending topics and content gaps in the "${topic}" space.`,
          dependsOn: [],
        },
        {
          id: 'strategy',
          name: 'Content strategy & calendar',
          agentType: 'content_strategist',
          prompt: `For client "${client}", create a ${days}-day content calendar for platforms: ${platforms.join(', ')}. Topic focus: ${topic}. Include content pillars, posting frequency, content mix (educational 40%, promotional 20%, engagement 20%, social proof 20%). Use research findings.`,
          dependsOn: ['research'],
        },
        {
          id: 'social_posts',
          name: 'Social post production',
          agentType: 'social_manager',
          prompt: `For client "${client}", produce all social posts from the content calendar. Each post needs: platform-specific copy at correct character limits, hashtag strategy, posting time recommendation, visual direction notes. ${days * 2} posts total across ${platforms.join(', ')}.`,
          dependsOn: ['strategy'],
        },
        {
          id: 'seo_optimize',
          name: 'SEO/AEO optimization pass',
          agentType: 'seo_specialist',
          prompt: `For client "${client}", optimize the content calendar for search and AI answer engines. Add: target keywords per post, schema markup for any blog/article content, meta descriptions, internal link suggestions. Structure content for featured snippet capture.`,
          dependsOn: ['social_posts'],
        },
        {
          id: 'brand_review',
          name: 'Brand compliance review',
          agentType: 'brand_guardian',
          prompt: `Review all content produced for "${client}". Score every post on brand voice compliance (1-10). Flag off-brand language, inconsistent messaging, or tone mismatches. Provide rewrites for anything below 7.`,
          dependsOn: ['seo_optimize'],
        },
      ],
    }
  },
}
