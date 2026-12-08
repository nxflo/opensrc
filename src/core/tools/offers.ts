import { z } from 'zod'
import { saveMemoryFile } from '../memory/clientMemory.js'
import { defineTool, toolOk } from './types.js'
import { MEMORY_CATEGORY, normalizeMemoryFileId } from '../memory/taxonomy.js'

export interface Offer {
  name: string
  description: string
  price?: string
  originalPrice?: string
  deliverables?: string
  guarantee?: string
  urgency?: string
  targetPersona?: string
  notes?: string
}

export const OfferInputSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  price: z.string().optional(),
  originalPrice: z.string().optional(),
  deliverables: z.string().optional(),
  guarantee: z.string().optional(),
  urgency: z.string().optional(),
  targetPersona: z.string().optional(),
  notes: z.string().optional(),
})

export async function saveOffer(client: string, offer: Offer): Promise<void> {
  const content = [
    `Description: ${offer.description}`,
    offer.price ? `Price: ${offer.price}` : '',
    offer.originalPrice ? `Original/Anchor Price: ${offer.originalPrice}` : '',
    offer.deliverables ? `What's Included: ${offer.deliverables}` : '',
    offer.guarantee ? `Guarantee/Risk Reversal: ${offer.guarantee}` : '',
    offer.urgency ? `Urgency/Scarcity: ${offer.urgency}` : '',
    offer.targetPersona ? `Best For: ${offer.targetPersona}` : '',
    offer.notes ? `Notes: ${offer.notes}` : '',
  ].filter(Boolean).join('\n')

  const slug = `offer_${normalizeMemoryFileId(offer.name, 'offer')}`
  await saveMemoryFile(client, offer.name, content, MEMORY_CATEGORY.campaign, slug)
}

export const saveOfferTool = defineTool({
  name: 'save_offer',
  description: 'Save a product or service offer to client memory. Use when the user describes something they sell — price, deliverables, guarantee, etc. Saved offers are referenced when writing copy.',
  inputSchema: OfferInputSchema,
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    await saveOffer(ctx.client, input)
    return toolOk(`Offer "${input.name}" saved.`)
  },
})
