import { mkdir, readFile, writeFile, readdir, rename, stat } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import { LIMITS } from '../../shared/config/constants.js'
import { getNxfloHomeDir } from '../../shared/config/paths.js'
import {
  MEMORY_CATEGORY,
  type MemoryCategory,
  normalizeMemoryCategory,
  normalizeMemoryFileId,
} from './taxonomy.js'
import {
  deleteMemoryFileInDb,
  getClientsFromDb,
  isPostgresStorageEnabled,
  listMemoryFilesFromDb,
  loadMemoryFileFromDb,
  upsertMemoryFileInDb,
  updateMemoryEmbedding,
} from '../storage/postgresStorage.js'
import { generateEmbedding } from '../storage/embeddings.js'
import { migrateClientFromFilesystemToPostgres } from '../storage/filesystemMigration.js'
import { withStorageFallback } from '../storage/storagePolicy.js'
import type { DbMemoryFile } from '../storage/postgres/connection.js'

async function generateEmbeddingForFile(client: string, fileName: string, content: string): Promise<void> {
  try {
    const embedding = await generateEmbedding(content)
    await updateMemoryEmbedding(client, fileName, embedding)
  } catch (error) {
    // Non-critical — memory works without the embedding, keyword fallback covers
    // retrieval — but silent drift left files unembedded with no visibility.
    // scripts/backfill-embeddings.ts sweeps up whatever accumulates here.
    const message = error instanceof Error ? error.message : String(error)
    console.warn(`[embeddings] failed for ${client}/${fileName}: ${message}`)
  }
}

const FILE_MEMORY_MAX_BYTES = LIMITS.fileMemoryMaxBytes
const MAX_MEMORY_BYTES = LIMITS.memoryMaxBytes
const MAX_MEMORY_LINES = LIMITS.memoryMaxLines

export function getClientDir(client: string): string {
  return join(getNxfloHomeDir(), 'clients', client.toLowerCase())
}

// Exported for use by CLI memory commands
export function getMemoryDir(client: string): string {
  return join(getClientDir(client), 'memory')
}

export async function listClientMemoryFiles(client: string, typeFilter?: string): Promise<DbMemoryFile[]> {
  const normalizedClient = client.trim().toLowerCase()
  const normalizedType = normalizeMemoryTypeFilter(typeFilter)
  if (typeFilter?.trim() && !normalizedType) return []

  const postgresFiles = await listPostgresClientMemoryFiles(normalizedClient, normalizedType)
  if (postgresFiles?.length) return postgresFiles

  return listFilesystemClientMemoryFiles(normalizedClient, normalizedType)
}

async function listPostgresClientMemoryFiles(
  client: string,
  typeFilter?: MemoryCategory,
): Promise<DbMemoryFile[] | null> {
  if (!isPostgresStorageEnabled()) return null

  const outcome = await withStorageFallback<DbMemoryFile[]>({
    op: 'listClientMemoryFiles',
    opType: 'list',
    client,
    allowFallback: false,
    postgres: () => listMemoryFilesFromDb(client, typeFilter),
  })

  if (!outcome.ok || !outcome.value) return null
  return outcome.value
}

async function listFilesystemClientMemoryFiles(
  client: string,
  typeFilter?: MemoryCategory,
): Promise<DbMemoryFile[]> {
  const memDir = getMemoryDir(client)
  if (!existsSync(memDir)) return []

  const files: DbMemoryFile[] = []
  const fileNames = await readdir(memDir)
  for (const fileName of fileNames.sort()) {
    const file = await readFilesystemMemoryFile(memDir, fileName)
    if (!file) continue
    if (typeFilter && file.type !== typeFilter) continue
    files.push(file)
  }

  return sortMemoryFiles(files)
}

async function readFilesystemMemoryFile(memDir: string, fileName: string): Promise<DbMemoryFile | null> {
  if (!fileName.endsWith('.md') || fileName === 'MEMORY.md') return null

  const filePath = join(memDir, fileName)
  const [raw, info] = await Promise.all([
    readFile(filePath, 'utf-8'),
    stat(filePath),
  ])

  return memoryFileFromRaw(fileName, raw, info.mtime.toISOString())
}

function normalizeMemoryTypeFilter(typeFilter: string | undefined): MemoryCategory | undefined {
  const normalized = normalizeMemoryCategory(typeFilter)
  return normalized ?? undefined
}

function sortMemoryFiles(files: DbMemoryFile[]): DbMemoryFile[] {
  return files.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.fileName.localeCompare(b.fileName))
}

export async function ensureClientExists(client: string): Promise<void> {
  const memDir = getMemoryDir(client)
  await mkdir(memDir, { recursive: true })
  await mkdir(join(getClientDir(client), 'sessions'), { recursive: true })

  // Create MEMORY.md index if it doesn't exist
  const memoryIndex = join(memDir, 'MEMORY.md')
  if (!existsSync(memoryIndex)) {
    await writeFile(memoryIndex, `# ${client} Memory\n\nNo brand context loaded yet.\n`)
  }

  if (process.env.NXFLO_DISABLE_AUTOMIGRATE_FS !== '1') {
    try {
      await migrateClientFromFilesystemToPostgres(client, { skipIfDbHasData: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      console.warn('[migration] Failed to auto-migrate filesystem data to Postgres:', message)
    }
  }
}

export async function listClients(): Promise<string[]> {
  const dbClients: string[] = []
  const fsClients: string[] = []

  if (isPostgresStorageEnabled()) {
    const outcome = await withStorageFallback<string[]>({
      op: 'listClients',
      opType: 'list',
      allowFallback: false,
      postgres: async () => {
        const dbClients = await getClientsFromDb()
        return dbClients
      },
    })
    if (outcome.ok && outcome.value) {
      dbClients.push(...outcome.value)
    }
  }

  const clientsDir = join(getNxfloHomeDir(), 'clients')
  if (existsSync(clientsDir)) {
    const entries = await readdir(clientsDir, { withFileTypes: true })
    fsClients.push(
      ...entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name),
    )
  }

  const merged = new Set<string>()
  for (const client of [...dbClients, ...fsClients]) {
    const normalized = client.trim().toLowerCase()
    if (normalized) merged.add(normalized)
  }

  return Array.from(merged).sort()
}

/**
 * Load the full memory context for a client.
 * Reads MEMORY.md index + all referenced memory files.
 */
export async function loadClientMemory(client: string): Promise<string> {
  const normalizedClient = client.toLowerCase()
  const memDir = getMemoryDir(client)

  if (isPostgresStorageEnabled()) {
    const outcome = await withStorageFallback<string | null>({
      op: 'loadClientMemory',
      opType: 'read',
      client: normalizedClient,
      allowFallback: false,
      postgres: async () => {
        const files = await listMemoryFilesFromDb(normalizedClient)
        if (files.length === 0) return null

        const hasIndex = files.find((file) => file.fileName === 'MEMORY.md')
        const index = hasIndex?.content ?? `# ${client} Memory`
        let fullContext = `## Brand Memory Index\n${index}\n\n`

        for (const file of files) {
          if (file.fileName === 'MEMORY.md') continue
          let content = file.content
          if (content.length > FILE_MEMORY_MAX_BYTES) {
            const cut = content.lastIndexOf('\n', FILE_MEMORY_MAX_BYTES)
            content = content.slice(0, cut > 0 ? cut : FILE_MEMORY_MAX_BYTES)
            content += '\n<!-- file truncated: exceeds 20KB -->'
          }
          fullContext += `## ${file.fileName.replace('.md', '')}\n${content}\n\n`
        }

        return trimMemoryContext(fullContext)
      },
    })
    if (outcome.ok && outcome.value) {
      return outcome.value
    }
  }

  if (!existsSync(memDir)) return ''
  const indexPath = join(memDir, 'MEMORY.md')
  if (!existsSync(indexPath)) return ''

  const index = await readFile(indexPath, 'utf-8')
  let fullContext = `## Brand Memory Index\n${index}\n\n`

  try {
    const files = await readdir(memDir)
    for (const file of files.sort()) {
      if (file === 'MEMORY.md' || !file.endsWith('.md')) continue
      let content = await readFile(join(memDir, file), 'utf-8')
      if (content.length > FILE_MEMORY_MAX_BYTES) {
        const cut = content.lastIndexOf('\n', FILE_MEMORY_MAX_BYTES)
        content = content.slice(0, cut > 0 ? cut : FILE_MEMORY_MAX_BYTES)
        content += '\n<!-- file truncated: exceeds 20KB -->'
      }
      fullContext += `## ${file.replace('.md', '')}\n${content}\n\n`
    }
  } catch {
    // no memory files yet
  }

  return trimMemoryContext(fullContext)
}

/**
 * Save a named memory file for a client.
 * Used by save_brand_voice, save_audience, etc.
 */
export async function saveMemoryFile(
  client: string,
  name: string,
  content: string,
  type: MemoryCategory = MEMORY_CATEGORY.brand,
  fileNameOverride?: string,
): Promise<void> {
  await ensureClientExists(client)
  const memDir = getMemoryDir(client)
  const fileName = normalizeMemoryFileId(
    fileNameOverride ?? name,
    `memory_item_${Date.now().toString(36)}`,
  ) + '.md'
  const safeName = name.replace(/\r?\n/g, ' ').trim()
  const safeType = normalizeMemoryCategory(type) ?? MEMORY_CATEGORY.brand
  const filePath = join(memDir, fileName)

  const fileContent = `---\nname: ${safeName}\ntype: ${safeType}\nupdated: ${new Date().toISOString()}\n---\n\n${content}\n`
  await writeFile(filePath, fileContent, 'utf-8')

  if (isPostgresStorageEnabled()) {
    const outcome = await withStorageFallback({
      op: 'saveMemoryFile',
      opType: 'write',
      client,
      allowFallback: false,
      postgres: () => upsertMemoryFileInDb(
        client,
        fileName,
        safeName || fileName,
        safeType,
        fileContent,
        content.slice(0, 120),
      ),
    })

    if (outcome.ok) {
      // Generate and store embedding for semantic search (async, non-blocking)
      generateEmbeddingForFile(client, fileName, fileContent).catch(() => {})
    }
  }

  // Update MEMORY.md index
  await updateMemoryIndex(
    client,
    fileName,
    safeName || fileName,
    content.slice(0, 120),
    safeType,
  )
}

async function updateMemoryIndex(
  client: string,
  fileName: string,
  name: string,
  description: string,
  type: MemoryCategory,
): Promise<void> {
  const indexPath = join(getMemoryDir(client), 'MEMORY.md')
  const tmpPath = `${indexPath}.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`
  const index = existsSync(indexPath) ? await readFile(indexPath, 'utf-8') : `# ${client} Memory\n`
  const safeName = name.replace(/\r?\n/g, ' ').trim() || fileName
  const summary = description.replace(/\r?\n/g, ' ')
  const lines = upsertMemoryIndexLines(index, fileName, `- [${safeName}](${fileName}) [${type}] ${summary}`)

  // Write to temp file then atomically rename to prevent partial writes
  await writeFile(tmpPath, lines.join('\n'), 'utf-8')
  await rename(tmpPath, indexPath)
}

export async function getMemoryFile(client: string, name: string): Promise<string | null> {
  const fileName = normalizeMemoryFileId(
    name,
    `memory_item_${Date.now().toString(36)}`,
  ) + '.md'

  if (isPostgresStorageEnabled()) {
    const outcome = await withStorageFallback<string | null>({
      op: 'getMemoryFile',
      opType: 'read',
      client,
      allowFallback: false,
      postgres: async () => {
        const record = await loadMemoryFileFromDb(client, fileName)
        return record?.content ?? null
      },
    })
    if (outcome.ok && outcome.value) {
      return outcome.value
    }
  }

  const filePath = join(getMemoryDir(client), fileName)
  if (!existsSync(filePath)) return null
  return readFile(filePath, 'utf-8')
}

export async function deleteMemoryFile(client: string, fileName: string): Promise<void> {
  await deleteFile(client, fileName)
}

async function deleteFile(client: string, fileName: string): Promise<void> {
  if (isPostgresStorageEnabled()) {
    await withStorageFallback({
      op: 'deleteMemoryFile',
      opType: 'delete',
      client,
      allowFallback: false,
      postgres: () => deleteMemoryFileInDb(client, fileName),
    })
  }

  // Keep local filesystem cleanup for CLI compatibility in non-migrated environments.
  const filePath = join(getMemoryDir(client), fileName)
  if (existsSync(filePath)) {
    const { rm } = await import('fs/promises')
    await rm(filePath)
  }
}

export function upsertMemoryIndexLines(index: string, fileName: string, nextLine: string): string[] {
  return index
    .split('\n')
    .filter((line) => !line.includes(`(${fileName})`))
    .concat(nextLine)
}

function memoryFileFromRaw(fileName: string, raw: string, updatedAt: string): DbMemoryFile {
  const { meta, body } = parseMemoryFrontMatter(raw)
  const name = meta.name?.trim() || fileName.replace(/\.md$/i, '')
  const type = normalizeMemoryCategory(meta.type) ?? MEMORY_CATEGORY.reference
  const summary = body.trim().replace(/\s+/g, ' ').slice(0, 120) || null

  return {
    fileName,
    name,
    type,
    content: raw,
    summary,
    updatedAt,
  }
}

function parseMemoryFrontMatter(raw: string): { meta: Record<string, string>; body: string } {
  if (!raw.startsWith('---\n')) return { meta: {}, body: raw }
  const end = raw.indexOf('\n---', 4)
  if (end === -1) return { meta: {}, body: raw }

  const meta: Record<string, string> = {}
  const block = raw.slice(4, end)
  for (const line of block.split('\n')) {
    const idx = line.indexOf(':')
    if (idx === -1) continue
    const key = line.slice(0, idx).trim()
    const value = line.slice(idx + 1).trim()
    if (key) meta[key] = value
  }

  return { meta, body: raw.slice(end + 4).trimStart() }
}

function trimMemoryContext(fullContext: string): string {
  const trimmedInitial = fullContext.trim()
  const lines = trimmedInitial.split('\n')
  if (lines.length > MAX_MEMORY_LINES) {
    const truncated = lines.slice(0, MAX_MEMORY_LINES).join('\n')
    return truncated + '\n<!-- memory truncated: reduce memory files to stay under 50KB/500 lines -->'
  }
  if (trimmedInitial.length > MAX_MEMORY_BYTES) {
    const cut = trimmedInitial.lastIndexOf('\n', MAX_MEMORY_BYTES)
    const truncated = trimmedInitial.slice(0, cut > 0 ? cut : MAX_MEMORY_BYTES)
    return truncated + '\n<!-- memory truncated: reduce memory files to stay under 50KB/500 lines -->'
  }
  return trimmedInitial
}
