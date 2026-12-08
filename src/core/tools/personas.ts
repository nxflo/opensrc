import { existsSync } from 'fs'
import { join } from 'path'
import { readFile, readdir } from 'fs/promises'
import { z } from 'zod'
import { saveMemoryFile, getMemoryDir } from '../memory/clientMemory.js'
import { defineTool, toolOk } from './types.js'
import { MEMORY_CATEGORY, normalizeMemoryFileId } from '../memory/taxonomy.js'

export interface Persona {
  name: string
  age?: string
  income?: string
  painPoints?: string
  goals?: string
  triggers?: string
  objections?: string
  channels?: string
  notes?: string
}

export const PersonaInputSchema = z.object({
  name: z.string().min(1),
  age: z.string().optional(),
  income: z.string().optional(),
  painPoints: z.string().optional(),
  goals: z.string().optional(),
  triggers: z.string().optional(),
  objections: z.string().optional(),
  channels: z.string().optional(),
  notes: z.string().optional(),
})

export async function savePersona(client: string, persona: Persona): Promise<void> {
  const content = [
    persona.age ? `Age/Demographics: ${persona.age}` : '',
    persona.income ? `Income: ${persona.income}` : '',
    persona.painPoints ? `Pain Points: ${persona.painPoints}` : '',
    persona.goals ? `Goals/Desires: ${persona.goals}` : '',
    persona.triggers ? `Buying Triggers: ${persona.triggers}` : '',
    persona.objections ? `Common Objections: ${persona.objections}` : '',
    persona.channels ? `Where They Hang Out: ${persona.channels}` : '',
    persona.notes ? `Notes: ${persona.notes}` : '',
  ].filter(Boolean).join('\n')

  const slug = `persona_${normalizeMemoryFileId(persona.name, 'persona')}`
  await saveMemoryFile(client, persona.name, content, MEMORY_CATEGORY.audience, slug)
}

export async function getPersonas(client: string): Promise<string> {
  const memDir = getMemoryDir(client)
  if (!existsSync(memDir)) return 'No personas saved yet.'

  const files = await readdir(memDir)
  const lines: string[] = []

  for (const file of files) {
    if (!/^persona_[^/\\]+\.md$/i.test(file)) continue

    const filePath = join(memDir, file)
    try {
      const raw = await readFile(filePath, 'utf-8')
      const fileType = raw.match(/^type:\s*(.+)$/im)?.[1]?.trim().toLowerCase()
      if (fileType !== MEMORY_CATEGORY.audience) continue

      const name = raw.match(/^name:\s*(.+)$/im)?.[1]?.trim() ?? file
      lines.push(`- [${name}](${file})`)
    } catch {
      // Skip files removed while reading or transient parse issues.
    }
  }

  if (lines.length === 0) return 'No personas saved yet.'

  return ['Saved personas:', ...lines].join('\n')
}

export const savePersonaTool = defineTool({
  name: 'save_persona',
  description: 'Save a detailed buyer persona for this client. Use when the user describes a customer segment, ideal customer, or target audience. Each persona is stored and referenced in future copy.',
  inputSchema: PersonaInputSchema,
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    await savePersona(ctx.client, input)
    return toolOk(`Persona "${input.name}" saved.`)
  },
})

export const getPersonasTool = defineTool({
  name: 'get_personas',
  description: 'List saved buyer personas for this client.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    return toolOk(await getPersonas(ctx.client))
  },
})
