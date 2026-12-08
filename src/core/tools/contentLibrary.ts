import { mkdir, writeFile, readdir, readFile } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { z } from 'zod'
import { getClientDir } from '../memory/clientMemory.js'
import { defineTool, toolOk } from './types.js'
import { isPostgresStorageEnabled, saveContentInDb, listContentFromDb } from '../storage/postgresStorage.js'

export interface ContentItem {
  name: string
  type: string
  content: string
  notes?: string
}

export const ContentItemInputSchema = z.object({
  name: z.string().min(1),
  type: z.enum(['email', 'email_sequence', 'ad_copy', 'social', 'landing_page', 'brief', 'sms', 'google_ads', 'content_calendar', 'other']),
  content: z.string().min(1),
  notes: z.string().optional(),
})

export const ListCampaignsInputSchema = z.object({})

function getLibraryDir(client: string): string {
  return join(getClientDir(client), 'library')
}

export async function saveContent(client: string, item: ContentItem): Promise<void> {
  const dir = getLibraryDir(client)
  await mkdir(dir, { recursive: true })

  const slug = item.name.toLowerCase().replace(/\s+/g, '_')
  const unique = randomUUID().replace(/-/g, '').slice(0, 8)
  const id = `${Date.now()}_${slug}_${unique}`
  const fileName = `${id}.md`
  const savedAt = new Date().toISOString()
  const content = `---\nname: ${item.name}\ntype: ${item.type}\nsavedAt: ${savedAt}\n---\n\n${item.notes ? `> ${item.notes}\n\n` : ''}${item.content}\n`

  await writeFile(join(dir, fileName), content, 'utf-8')
  if (isPostgresStorageEnabled()) {
    try {
      await saveContentInDb(client, id, { name: item.name, type: item.type, content: item.content, notes: item.notes, savedAt })
    } catch {
      // Keep filesystem as source of truth if Postgres is unavailable.
    }
  }
}

export async function listContent(
  client: string,
): Promise<Array<{ name: string; type: string; savedAt: string }>> {
  // Try DB first
  if (isPostgresStorageEnabled()) {
    try {
      const dbItems = await listContentFromDb(client)
      if (dbItems.length > 0) {
        return dbItems.map(i => ({
          name: i.name,
          type: i.type,
          savedAt: new Date(i.savedAt).toLocaleDateString(),
        }))
      }
    } catch {
      // Fallback to filesystem if Postgres is unavailable.
    }
  }

  const dir = getLibraryDir(client)
  if (!existsSync(dir)) return []

  const files = await readdir(dir)
  const items: Array<{ name: string; type: string; savedAt: string }> = []

  for (const file of files) {
    if (!file.endsWith('.md')) continue
    try {
      const raw = await readFile(join(dir, file), 'utf-8')
      const nameMatch = raw.match(/^name: (.+)$/m)
      const typeMatch = raw.match(/^type: (.+)$/m)
      const dateMatch = raw.match(/^savedAt: (.+)$/m)
      items.push({
        name: nameMatch?.[1] ?? file,
        type: typeMatch?.[1] ?? 'unknown',
        savedAt: dateMatch?.[1] ? new Date(dateMatch[1]).toLocaleDateString() : '?',
      })
    } catch {
      // Skip unreadable content files.
    }
  }

  return items
}

export const saveCampaignTool = defineTool({
  name: 'save_campaign',
  description: 'Save a completed campaign or content asset to the client library.',
  inputSchema: ContentItemInputSchema,
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    await saveContent(ctx.client, input)
    return toolOk(`"${input.name}" saved to campaign library.`)
  },
})

export const listCampaignsTool = defineTool({
  name: 'list_campaigns',
  description: 'List all saved campaigns and content assets for this client.',
  inputSchema: ListCampaignsInputSchema,
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    const items = await listContent(ctx.client)
    if (items.length === 0) return toolOk('No saved campaigns yet.')
    return toolOk(items.map(i => `- ${i.name} (${i.type}) — ${i.savedAt}`).join('\n'))
  },
})
