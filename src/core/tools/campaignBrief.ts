import { z } from 'zod'
import { loadClientMemory } from '../memory/clientMemory.js'
import { defineTool, toolOk } from './types.js'

interface BriefInput {
  goal: string
  product: string
  channels?: string[]
  timeline?: string
  budget?: string
  kpis?: string
}

export const CampaignBriefInputSchema = z.object({
  goal: z.string().min(1),
  product: z.string().min(1),
  channels: z.array(z.string().min(1)).optional(),
  timeline: z.string().optional(),
  budget: z.string().optional(),
  kpis: z.string().optional(),
})

export async function generateCampaignBrief(client: string, input: BriefInput): Promise<string> {
  const memory = await loadClientMemory(client)

  return `# Campaign Brief — ${client}

## Overview
**Product:** ${input.product}
**Goal:** ${input.goal}
**Timeline:** ${input.timeline ?? 'TBD'}
**Budget:** ${input.budget ?? 'TBD'}

## Channels
${input.channels?.map(c => `- ${c}`).join('\n') ?? '- TBD'}

## Success Metrics (KPIs)
${input.kpis ?? '- TBD'}

## Brand Context
${memory || '- No brand context loaded. Run save_brand_voice first.'}

## Messaging Framework
- **Primary message:** [Define based on goal]
- **Tone:** [From brand voice]
- **CTA:** [Define per channel]

## Deliverables Checklist
${(input.channels ?? []).map(c => `- [ ] ${c} copy/creative`).join('\n') || '- [ ] Define channels first'}
- [ ] Brief approved
- [ ] Content created
- [ ] Assets ready
- [ ] Scheduled/published
`
}

export const buildCampaignBriefTool = defineTool({
  name: 'build_campaign_brief',
  description: 'Generate a structured campaign brief before writing campaign content.',
  inputSchema: CampaignBriefInputSchema,
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    const brief = await generateCampaignBrief(ctx.client, input)
    return toolOk(brief)
  },
})
