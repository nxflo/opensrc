import { z } from 'zod'
import { saveMemoryFile } from '../memory/clientMemory.js'
import { defineTool, toolOk } from './types.js'
import { MEMORY_CATEGORY, normalizeMemoryFileId } from '../memory/taxonomy.js'

export interface Competitor {
  name: string
  strengths?: string
  weaknesses?: string
  positioning?: string
  pricePoint?: string
  targetAudience?: string
  differentiator?: string
  notes?: string
}

export const CompetitorInputSchema = z.object({
  name: z.string().min(1),
  strengths: z.string().optional(),
  weaknesses: z.string().optional(),
  positioning: z.string().optional(),
  pricePoint: z.string().optional(),
  targetAudience: z.string().optional(),
  differentiator: z.string().optional(),
  notes: z.string().optional(),
})

export async function saveCompetitor(client: string, competitor: Competitor): Promise<void> {
  const content = [
    competitor.strengths ? `Strengths: ${competitor.strengths}` : '',
    competitor.weaknesses ? `Weaknesses: ${competitor.weaknesses}` : '',
    competitor.positioning ? `How They Position: ${competitor.positioning}` : '',
    competitor.pricePoint ? `Price Point: ${competitor.pricePoint}` : '',
    competitor.targetAudience ? `Their Target Audience: ${competitor.targetAudience}` : '',
    competitor.differentiator ? `Our Differentiator vs Them: ${competitor.differentiator}` : '',
    competitor.notes ? `Notes: ${competitor.notes}` : '',
  ].filter(Boolean).join('\n')

  const slug = `competitor_${normalizeMemoryFileId(competitor.name, 'competitor')}`
  await saveMemoryFile(client, competitor.name, content, MEMORY_CATEGORY.reference, slug)
}

export const saveCompetitorTool = defineTool({
  name: 'save_competitor',
  description: 'Save a competitor profile to client memory. Use to track how competitors position, their weaknesses, and how the client differentiates against them.',
  inputSchema: CompetitorInputSchema,
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    await saveCompetitor(ctx.client, input)
    return toolOk(`Competitor "${input.name}" saved.`)
  },
})
