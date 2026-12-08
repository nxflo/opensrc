import { existsSync } from 'fs'
import { mkdir, readdir, readFile, writeFile } from 'fs/promises'
import { join } from 'path'
import { getNxfloHomeDir } from '../../shared/config/paths.js'
import {
  isPostgresStorageEnabled,
  listIntegrationPlatformsFromDb,
  listMemoryFilesFromDb,
  listSessionsFromDb,
  saveTokenInDb,
  upsertMemoryFileInDb,
  createSessionInDb,
  appendSessionEntryInDb,
} from './postgresStorage.js'
import { normalizeMemoryCategory } from '../memory/taxonomy.js'

const clientsDir = () => join(getNxfloHomeDir(), 'clients')
export const POSTGRES_MIGRATION_MARKER = '.nxflo-postgres-migrated'
const GOOGLE_APPS_TOKEN_FILE = 'google_apps.json'
const GOOGLE_APPS_TOKEN_FILE_LEGACY = 'google_calendar.json'
const GOOGLE_CLOUD_TOKEN_FILE = 'google_cloud.json'

interface MemoryFrontMatter {
  name?: string
  type?: string
}

export interface FilesystemMigrationResult {
  client: string
  skipped: boolean
  reason: string
  memoryFiles: number
  sessions: number
  sessionEntries: number
  tokens: number
  invalidMemoryCategory: number
  invalidJsonLines: number
  invalidTokenPayload: number
}

interface MigrationOptions {
  dryRun?: boolean
  force?: boolean
  skipIfDbHasData?: boolean
}

function parseFrontMatter(raw: string): { meta: MemoryFrontMatter; body: string } {
  if (!raw.startsWith('---\n') && !raw.startsWith('---\r\n')) {
    return { meta: {}, body: raw }
  }
  const close = raw.indexOf('\n---', 3)
  if (close < 0) return { meta: {}, body: raw }
  const header = raw.slice(3, close).trim()
  const body = raw.slice(close + 4).trimStart()
  const meta: MemoryFrontMatter = {}

  for (const line of header.split(/\r?\n/)) {
    const [rawKey, ...rest] = line.split(':')
    if (!rawKey || rest.length === 0) continue
    const key = rawKey.trim().toLowerCase()
    const value = rest.join(':').trim()
    if (!value) continue
    if (key === 'name') meta.name = value
    if (key === 'type') meta.type = value
  }

  return { meta, body }
}

export function normalizeCategory(type: string | undefined): 'brand' | 'audience' | 'campaign' | 'reference' {
  const safe = type?.trim().toLowerCase()
  if (!safe) return 'brand'
  if (safe === 'brand' || safe === 'audience' || safe === 'campaign' || safe === 'reference') return safe
  return normalizeMemoryCategory(safe) ?? 'brand'
}

function toSummary(text: string): string {
  const collapsed = text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim()
  return collapsed.slice(0, 120)
}

function collectTokenCandidates(fileNames: string[]): { platform: string; fileName: string }[] {
  const platformByName = new Map<string, string>()

  for (const fileName of fileNames) {
    const lower = fileName.toLowerCase()
    if (lower === GOOGLE_APPS_TOKEN_FILE) {
      platformByName.set('google_apps', fileName)
      continue
    }
    if (lower === GOOGLE_APPS_TOKEN_FILE_LEGACY) {
      platformByName.set('google_apps', platformByName.get('google_apps') ?? fileName)
      continue
    }
    if (lower === GOOGLE_CLOUD_TOKEN_FILE) {
      platformByName.set('google_cloud', fileName)
      continue
    }
    const match = lower.match(/^(.*)_ads\.json$/)
    if (!match) continue
    const platform = match[1].trim()
    if (!platform) continue
    if (!platformByName.has(platform)) {
      platformByName.set(platform, fileName)
    }
  }

  return [...platformByName.entries()].map(([platform, fileName]) => ({ platform, fileName }))
}

async function hasPostgresState(client: string): Promise<boolean> {
  const [memoryRows, sessionRows, tokenRows] = await Promise.all([
    listMemoryFilesFromDb(client),
    listSessionsFromDb(client),
    listIntegrationPlatformsFromDb(client),
  ])
  return memoryRows.length > 0 || sessionRows.length > 0 || tokenRows.length > 0
}

export async function migrateClientFromFilesystemToPostgres(
  client: string,
  options: MigrationOptions = {},
): Promise<FilesystemMigrationResult> {
  const normalized = client.trim().toLowerCase()
  const dryRun = options.dryRun === true
  const skipIfDbHasData = options.skipIfDbHasData !== false
  const force = options.force === true
  const markerPath = join(clientsDir(), normalized, POSTGRES_MIGRATION_MARKER)
  const summary: FilesystemMigrationResult = {
    client: normalized,
    skipped: false,
    reason: 'migrated',
    memoryFiles: 0,
    sessions: 0,
    sessionEntries: 0,
    tokens: 0,
    invalidMemoryCategory: 0,
    invalidJsonLines: 0,
    invalidTokenPayload: 0,
  }

  if (!isPostgresStorageEnabled()) {
    summary.skipped = true
    summary.reason = 'postgres-disabled'
    return summary
  }

  if (!force && existsSync(markerPath)) {
    summary.skipped = true
    summary.reason = 'marker-present'
    return summary
  }

  const clientDir = join(clientsDir(), normalized)
  if (!existsSync(clientDir)) {
    summary.skipped = true
    summary.reason = 'client-missing'
    return summary
  }

  if (skipIfDbHasData && await hasPostgresState(normalized)) {
    summary.skipped = true
    summary.reason = 'db-has-data'
    return summary
  }

  const memoryDir = join(clientDir, 'memory')
  if (existsSync(memoryDir)) {
    const memoryFiles = await readdir(memoryDir)
    for (const fileName of memoryFiles) {
      if (!fileName.endsWith('.md')) continue
      if (fileName === 'MEMORY.md') continue

      const rawPath = join(memoryDir, fileName)
      try {
        const raw = await readFile(rawPath, 'utf-8')
        const { meta, body } = parseFrontMatter(raw)
        const safeType = normalizeCategory(meta.type)
        summary.memoryFiles += 1

        if (meta.type && safeType !== meta.type.trim().toLowerCase()) {
          summary.invalidMemoryCategory += 1
        }

        if (!dryRun) {
          await upsertMemoryFileInDb(
            normalized,
            fileName,
            meta.name || fileName,
            safeType,
            raw,
            toSummary(body),
          )
        }
      } catch (error) {
        console.log(`[warn] Failed memory migration for ${normalized}/${fileName}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  const sessionsDir = join(clientDir, 'sessions')
  if (existsSync(sessionsDir)) {
    const sessionFiles = await readdir(sessionsDir)
    for (const fileName of sessionFiles) {
      if (!fileName.endsWith('.jsonl')) continue
      const sessionId = fileName.replace(/\.jsonl$/i, '')
      const rawPath = join(sessionsDir, fileName)
      try {
        const raw = await readFile(rawPath, 'utf-8')
        const lines = raw.split('\n').map((line) => line.trim()).filter(Boolean)
        summary.sessions += 1
        if (!dryRun) {
          await createSessionInDb(sessionId, normalized)
        }

        for (const line of lines) {
          try {
            const entry = JSON.parse(line) as { type?: string; [key: string]: unknown }
            if (!dryRun) {
              await appendSessionEntryInDb(
                normalized,
                sessionId,
                entry.type ?? 'message',
                entry,
                typeof entry.lastPrompt === 'string' ? entry.lastPrompt : undefined,
              )
            }
            summary.sessionEntries += 1
          } catch {
            summary.invalidJsonLines += 1
          }
        }
      } catch (error) {
        console.log(`[warn] Failed session migration for ${normalized}/${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  const integrationsDir = join(clientDir, 'integrations')
  if (existsSync(integrationsDir)) {
    const files = await readdir(integrationsDir)
    for (const { platform, fileName } of collectTokenCandidates(files)) {
      const rawPath = join(integrationsDir, fileName)
      summary.tokens += 1
      try {
        const raw = await readFile(rawPath, 'utf-8')
        const parsed = JSON.parse(raw)
        if (!dryRun) {
          await saveTokenInDb(normalized, platform, parsed)
        }
      } catch (error) {
        if (error instanceof SyntaxError) {
          summary.invalidTokenPayload += 1
        }
        console.log(`[warn] Failed token migration for ${normalized}/${fileName}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  const hasData = summary.memoryFiles + summary.sessions + summary.tokens > 0
  if (!dryRun && hasData) {
    await mkdir(clientsDir(), { recursive: true })
    await writeFile(markerPath, JSON.stringify({ migratedAt: new Date().toISOString(), client: normalized }), 'utf-8')
  }

  return summary
}
