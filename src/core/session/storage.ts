import { mkdir, appendFile, readFile, readdir } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import { randomUUID } from 'crypto'
import { getClientDir } from '../memory/clientMemory.js'
import type { MessageParam } from '@anthropic-ai/sdk/resources/messages.js'
import {
  appendSessionEntryInDb,
  createSessionInDb,
  deleteSessionFromDb,
  findSessionClientInDb,
  loadSessionCostEntriesFromDb,
  listSessionsFromDb,
  loadSessionMessagesFromDb,
  isPostgresStorageEnabled,
} from '../storage/postgresStorage.js'
import { migrateClientFromFilesystemToPostgres } from '../storage/filesystemMigration.js'
import { withStorageFallback } from '../storage/storagePolicy.js'

// Cache session → client mapping to avoid O(n) filesystem scan on every appendMessage
const sessionClientCache = new Map<string, string>()

export interface SessionMeta {
  id: string
  client: string
  createdAt: string
  lastPrompt?: string
}

interface SessionEntry {
  type?: string
  timestamp?: string
  lastPrompt?: string
  message?: MessageParam
  [key: string]: unknown
}

function getSessionsDir(client: string): string {
  return join(getClientDir(client), 'sessions')
}

function getSessionPath(client: string, sessionId: string): string {
  return join(getSessionsDir(client), `${sessionId}.jsonl`)
}

function isPostgresEnabled(): boolean {
  return isPostgresStorageEnabled()
}

export async function createSession(client: string): Promise<string> {
  const sessionId = randomUUID()
  await migrateClientFromFilesystemToPostgres(client, { skipIfDbHasData: true }).catch((error) => {
    console.warn('[migration] Auto-migration pre-check failed:', error instanceof Error ? error.message : String(error))
  })

  await mkdir(getSessionsDir(client), { recursive: true })
  const meta: SessionMeta = {
    id: sessionId,
    client,
    createdAt: new Date().toISOString(),
  }

  // Local filesystem is the immediate writable baseline.
  await appendFile(
    getSessionPath(client, sessionId),
    JSON.stringify({ type: 'session_start', ...meta }) + '\n',
  )

  if (isPostgresEnabled()) {
    await withStorageFallback({
      op: 'createSession',
      opType: 'write',
      client,
      allowFallback: false,
      postgres: () => createSessionInDb(sessionId, client),
    })
  }

  sessionClientCache.set(sessionId, client)
  return sessionId
}

export async function appendMessage(
  client: string,
  sessionId: string,
  message: MessageParam,
  lastPrompt?: string,
): Promise<void> {
  const entry = {
    type: 'message',
    timestamp: new Date().toISOString(),
    message,
    ...(lastPrompt ? { lastPrompt } : {}),
  }

  await appendFile(getSessionPath(client, sessionId), JSON.stringify(entry) + '\n')
  if (isPostgresEnabled()) {
    await withStorageFallback({
      op: 'appendMessage',
      opType: 'write',
      client,
      allowFallback: false,
      postgres: () => appendSessionEntryInDb(client, sessionId, 'message', entry, lastPrompt),
    })
  }
}

export async function appendCostEntry(
  sessionId: string,
  client: string,
  entry: CostEntry,
): Promise<void> {
  const costEntry = {
    type: 'cost',
    timestamp: new Date().toISOString(),
    ...entry,
  }

  await appendFile(getSessionPath(client, sessionId), JSON.stringify(costEntry) + '\n')
  if (isPostgresEnabled()) {
    await withStorageFallback({
      op: 'appendCostEntry',
      opType: 'write',
      client,
      allowFallback: false,
      postgres: () => appendSessionEntryInDb(client, sessionId, 'cost', costEntry),
    })
  }
}

export async function sessionBelongsToClient(client: string, sessionId: string): Promise<boolean> {
  const owner = await findClientForSession(sessionId)
  return owner === client
}

// Delete a session — both PG rows (via deleteSessionFromDb, cascades to
// nxflo_session_entries) and the on-disk JSONL. The cache is invalidated so
// any in-flight appendMessage for this id is forced to re-resolve the owner.
// Returns true if anything was actually removed.
export async function deleteSession(client: string, sessionId: string): Promise<boolean> {
  let removed = false

  if (isPostgresEnabled()) {
    try {
      const rows = await deleteSessionFromDb(client, sessionId)
      if (rows > 0) removed = true
    } catch (err) {
      console.warn('[session] deleteSessionFromDb failed:', err instanceof Error ? err.message : String(err))
    }
  }

  const fsPath = getSessionPath(client, sessionId)
  if (existsSync(fsPath)) {
    try {
      const { unlink } = await import('fs/promises')
      await unlink(fsPath)
      removed = true
    } catch (err) {
      console.warn('[session] filesystem unlink failed:', err instanceof Error ? err.message : String(err))
    }
  }

  sessionClientCache.delete(sessionId)
  return removed
}

export async function loadSessionMessages(sessionId: string): Promise<MessageParam[]> {
  const client = await findClientForSession(sessionId)
  if (!client) return []

  const dbMessages = await loadSessionMessagesFromDbSafe(client, sessionId)
  const fsMessages = await loadSessionMessagesFromFilesystem(client, sessionId)

  if (dbMessages.length > 0) {
    return stripOrphanedToolUse(mergeByJson(dbMessages, fsMessages))
  }
  return stripOrphanedToolUse(fsMessages)
}

export async function loadSessionCost(sessionId: string): Promise<{ totalCostUsd: number; byModel: Record<string, number> }> {
  const client = await findClientForSession(sessionId)
  if (!client) return { totalCostUsd: 0, byModel: {} }

  const dbCostEntries = await loadSessionCostEntriesFromDbSafe(client, sessionId)
  const fsCostEntries = await loadSessionCostEntriesFromFilesystem(client, sessionId)
  return summarizeCostEntries(mergeCostEntries(dbCostEntries, fsCostEntries))
}

export async function listSessions(client: string): Promise<SessionMeta[]> {
  if (isPostgresEnabled()) {
    const dbOutcome = await withStorageFallback<SessionMeta[]>({
      op: 'listSessions',
      opType: 'list',
      client,
      allowFallback: false,
      postgres: async () => {
        const sessions = await listSessionsFromDb(client)
        return sessions.map((s) => ({
          id: s.id,
          client,
          createdAt: s.createdAt,
          ...(s.lastPrompt ? { lastPrompt: s.lastPrompt } : {}),
        }))
      },
    })

    if (dbOutcome.ok && dbOutcome.value) {
      const dbSessions = dbOutcome.value
      const dbSessionIds = new Set(dbSessions.map((s) => s.id))
      const localSessions = await listSessionsFromFilesystem(client)

      for (const local of localSessions) {
        if (dbSessionIds.has(local.id)) continue
        dbSessions.push(local)
      }

      return dbSessions.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    }
  }

  return listSessionsFromFilesystem(client)
}

interface CostEntry extends SessionEntry {
  model: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  costUsd: number
}

async function loadSessionMessagesFromDbSafe(client: string, sessionId: string): Promise<MessageParam[]> {
  const outcome = await withStorageFallback<MessageParam[]>({
    op: 'loadSessionMessages',
    opType: 'read',
    client,
    allowFallback: false,
    postgres: async () => {
      const entries = await loadSessionMessagesFromDb(client, sessionId)
      return entries
        .map((entry) => (entry as { message?: MessageParam }).message)
        .filter((message): message is MessageParam => Boolean(message))
    },
  })

  return outcome.ok ? (outcome.value ?? []) : []
}

async function loadSessionCostEntriesFromDbSafe(client: string, sessionId: string): Promise<CostEntry[]> {
  if (!isPostgresEnabled()) return []

  const outcome = await withStorageFallback<CostEntry[]>({
    op: 'loadSessionCostEntries',
    opType: 'read',
    client,
    allowFallback: false,
    postgres: async () => {
      const entries = await loadSessionCostEntriesFromDb(client, sessionId)
      return entries.filter(isCostEntry)
    },
  })

  return outcome.ok ? (outcome.value ?? []) : []
}

async function loadSessionMessagesFromFilesystem(client: string, sessionId: string): Promise<MessageParam[]> {
  const entries = await readSessionEntriesFromFilesystem(client, sessionId)
  return entries
    .filter((entry) => entry.type === 'message' && Boolean(entry.message))
    .map((entry) => entry.message as MessageParam)
}

async function loadSessionCostEntriesFromFilesystem(client: string, sessionId: string): Promise<CostEntry[]> {
  const entries = await readSessionEntriesFromFilesystem(client, sessionId)
  return entries.filter((entry): entry is CostEntry => isCostEntry(entry))
}

/** Remove trailing assistant messages with tool_use blocks that have no following tool_result. */
function stripOrphanedToolUse(messages: MessageParam[]): MessageParam[] {
  while (messages.length > 0) {
    const last = messages[messages.length - 1]
    if (last.role !== 'assistant' || typeof last.content === 'string') break
    const hasToolUse = Array.isArray(last.content) && last.content.some(
      (b: { type: string }) => b.type === 'tool_use',
    )
    if (!hasToolUse) break
    messages.pop()
  }
  return messages
}

function mergeByJson<T>(primary: T[], secondary: T[]): T[] {
  const entries = [...primary, ...secondary]
  const unique = new Map<string, T>()

  for (const entry of entries) {
    const key = JSON.stringify(entry)
    if (!unique.has(key)) unique.set(key, entry)
  }

  return [...unique.values()]
}

function isCostEntry(entry: unknown): entry is CostEntry {
  if (!entry || typeof entry !== 'object') return false
  const candidate = entry as { type?: unknown; model?: unknown; costUsd?: unknown }
  return candidate.type === 'cost'
    && typeof candidate.model === 'string'
    && typeof candidate.costUsd === 'number'
}

export function summarizeCostEntries(entries: CostEntry[]): { totalCostUsd: number; byModel: Record<string, number> } {
  let totalCostUsd = 0
  const byModel: Record<string, number> = {}

  for (const entry of entries) {
    const model = entry.model
    totalCostUsd += entry.costUsd
    byModel[model] = (byModel[model] ?? 0) + entry.costUsd
  }

  return { totalCostUsd, byModel }
}

export function mergeCostEntries(primary: CostEntry[], secondary: CostEntry[]): CostEntry[] {
  return mergeByJson(primary, secondary)
}

async function listSessionsFromFilesystem(client: string): Promise<SessionMeta[]> {
  const dir = getSessionsDir(client)
  if (!existsSync(dir)) return []

  const files = await readdir(dir)
  const sessions: SessionMeta[] = []

  for (const file of files.filter((name) => name.endsWith('.jsonl')).sort()) {
    try {
      const raw = await readFile(join(dir, file), 'utf-8')
      const firstLine = raw.split('\n')[0]
      const meta = JSON.parse(firstLine) as SessionMeta & { lastPrompt?: string }

      // Extract lastPrompt from last line for fast display.
      const lines = raw.trim().split('\n').filter(Boolean)
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          const entry = JSON.parse(lines[i]) as SessionEntry
          if (entry.lastPrompt) {
            meta.lastPrompt = entry.lastPrompt as string
            break
          }
        } catch { /* skip malformed */ }
      }

      sessions.push(meta)
    } catch { /* skip malformed */ }
  }

  return sessions.sort((a, b) =>
    new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  )
}

async function readSessionEntriesFromFilesystem(client: string, sessionId: string): Promise<SessionEntry[]> {
  const path = getSessionPath(client, sessionId)
  if (!existsSync(path)) return []

  const raw = await readFile(path, 'utf-8')
  const lines = raw.trim().split('\n').filter(Boolean)
  const entries: SessionEntry[] = []

  for (const line of lines) {
    try {
      const entry = JSON.parse(line) as SessionEntry
      entries.push(entry)
    } catch {
      // skip malformed lines
    }
  }

  return entries
}

async function findClientForSession(sessionId: string): Promise<string | null> {
  const cached = sessionClientCache.get(sessionId)
  if (cached) return cached

  const dbOutcome = await withStorageFallback<string | null>({
    op: 'findSessionClient',
    opType: 'read',
    allowFallback: false,
    postgres: () => findSessionClientInDb(sessionId),
  })
  if (dbOutcome.ok && dbOutcome.value) {
    sessionClientCache.set(sessionId, dbOutcome.value)
    return dbOutcome.value
  }

  const { listClients } = await import('../memory/clientMemory.js')
  const clients = await listClients()
  for (const client of clients) {
    if (existsSync(getSessionPath(client, sessionId))) {
      sessionClientCache.set(sessionId, client)
      return client
    }
  }
  return null
}
