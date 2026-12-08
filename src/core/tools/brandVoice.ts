import { z } from 'zod'
import { saveMemoryFile, getMemoryFile } from '../memory/clientMemory.js'
import { defineTool, toolOk } from './types.js'
import { MEMORY_CATEGORY } from '../memory/taxonomy.js'

export interface BrandVoiceInput {
  voice: string
  audience?: string
  donts?: string
  examples?: string
}

export const BrandVoiceInputSchema = z.object({
  voice: z.string().min(1),
  audience: z.string().optional(),
  donts: z.string().optional(),
  examples: z.string().optional(),
})

export async function saveBrandVoice(client: string, input: BrandVoiceInput): Promise<void> {
  const content = [
    `## Voice & Tone\n${input.voice}`,
    input.audience ? `## Target Audience\n${input.audience}` : null,
    input.donts ? `## Never Do\n${input.donts}` : null,
    input.examples ? `## Example Copy\n${input.examples}` : null,
  ]
    .filter(Boolean)
    .join('\n\n')

  await saveMemoryFile(client, 'brand_voice', content, MEMORY_CATEGORY.brand)
}

export async function getBrandVoice(client: string): Promise<string | null> {
  return getMemoryFile(client, 'brand_voice')
}

export const saveBrandVoiceTool = defineTool({
  name: 'save_brand_voice',
  description: 'Save or update the brand voice, tone, and style guide for this client. Call this whenever the user defines or refines brand guidelines.',
  inputSchema: BrandVoiceInputSchema,
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    await saveBrandVoice(ctx.client, input)
    return toolOk('Brand voice saved.')
  },
})

export const getBrandVoiceTool = defineTool({
  name: 'get_brand_voice',
  description: 'Retrieve the saved brand voice and guidelines for this client.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    const bv = await getBrandVoice(ctx.client)
    return toolOk(bv ?? 'No brand voice saved yet.')
  },
})
