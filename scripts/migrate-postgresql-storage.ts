#!/usr/bin/env bun
import { existsSync } from 'fs'
import { mkdir, readdir, readFile } from 'fs/promises'
import { join } from 'path'
import { getNxfloHomeDir } from '../src/shared/config/paths.js'
import {
  createSessionInDb,
  upsertMemoryFileInDb,
  appendSessionEntryInDb,
  saveTokenInDb,
  isPostgresStorageEnabled,
  getClientsFromDb,
  listMemoryFilesFromDb,
  listSessionsFromDb,
  listIntegrationPlatformsFromDb,
} from '../src/core/storage/postgresStorage.js'
import { migrateClientFromFilesystemToPostgres } from '../src/core/storage/filesystemMigration.js'
import {
  normalizeMemoryCategory,
  MEMORY_CATEGORY,
} from '../src/core/memory/taxonomy.js'

type MigrationMode = 'migrate' | 'verify'

interface Stats {
  clients: number
  memoryFilesChecked: number
  memoryFilesInserted: number
  sessionsChecked: number
  sessionsInserted: number
  sessionEntriesChecked: number
  sessionEntriesInserted: number
  tokensChecked: number
  tokensInserted: number
  invalidMemoryCategory: number
  invalidJsonLines: number
  invalidTokenPayload: number
  dbInconsistencies: number
  dbOnlyClients: number
  fsOnlyClients: number
}

interface MemoryFrontMatter {
  name?: string
  type?: string
}

interface TokenCandidate {
  platform: string
  fileName: string
}

interface ClientFsSummary {
  client: string
  memoryFiles: number
  sessions: number
  tokens: number
}

const ROOT = getNxfloHomeDir()
const CLIENTS_DIR = join(ROOT, 'clients')
const GOOGLE_APPS_TOKEN_FILE = 'google_apps.json'
const GOOGLE_APPS_TOKEN_FILE_LEGACY = 'google_calendar.json'
const GOOGLE_CLOUD_TOKEN_FILE = 'google_cloud.json'

const mode: MigrationMode = process.argv.includes('--verify') || process.argv.includes('-v') ? 'verify' : 'migrate'
const dryRun = process.argv.includes('--dry-run') || process.argv.includes('--check')

function usage(): void {
  console.log(`Usage:
  bun run scripts/migrate-postgresql-storage.ts [--verify] [--dry-run]

  --verify    Run filesystem + optional PostgreSQL consistency checks (no writes).
  --dry-run   Parse and validate, but do not write to Postgres.
`)
}

function parseArgs(): void {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    usage()
    process.exit(0)
  }
}

async function getClientDirs(): Promise<string[]> {
  if (!existsSync(CLIENTS_DIR)) return []
  const entries = await readdir(CLIENTS_DIR, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name.toLowerCase())
    .sort()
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

function isValidMemoryCategory(type: string | undefined): boolean {
  return normalizeMemoryCategory(type) !== null
}

function toSummary(text: string): string {
  const collapsed = text.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim()
  return collapsed.slice(0, 120)
}

function collectTokenCandidates(fileNames: string[]): TokenCandidate[] {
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

async function migrateMemoryForClient(
  client: string,
  stats: Stats,
  summary: ClientFsSummary,
): Promise<void> {
  const memoryDir = join(CLIENTS_DIR, client, 'memory')
  if (!existsSync(memoryDir)) return

  const files = await readdir(memoryDir)
  for (const fileName of files) {
    if (!fileName.endsWith('.md')) continue
    if (fileName === 'MEMORY.md') continue

    const rawPath = join(memoryDir, fileName)
    try {
      const raw = await readFile(rawPath, 'utf-8')
      stats.memoryFilesChecked += 1
      summary.memoryFiles += 1

      const { meta, body } = parseFrontMatter(raw)
      const safeType = normalizeMemoryCategory(meta.type) ?? MEMORY_CATEGORY.brand

      if (!isValidMemoryCategory(meta.type)) {
        stats.invalidMemoryCategory += 1
        console.log(`[warn] ${client}/${fileName}: unknown memory type "${meta.type ?? '<none>'}", defaulted to "${MEMORY_CATEGORY.brand}"`)
      }

      if (mode === 'migrate' && !dryRun) {
        await upsertMemoryFileInDb(
          client,
          fileName,
          meta.name || fileName,
          safeType,
          raw,
          toSummary(body),
        )
        stats.memoryFilesInserted += 1
      }
    } catch (err) {
      console.log(`[warn] Failed memory migration for ${client}/${fileName}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

async function migrateSessionsForClient(
  client: string,
  stats: Stats,
  summary: ClientFsSummary,
): Promise<void> {
  const sessionsDir = join(CLIENTS_DIR, client, 'sessions')
  if (!existsSync(sessionsDir)) return

  const files = await readdir(sessionsDir)

  for (const fileName of files) {
    if (!fileName.endsWith('.jsonl')) continue
    const sessionId = fileName.replace(/\.jsonl$/i, '')
    const rawPath = join(sessionsDir, fileName)

    try {
      const raw = await readFile(rawPath, 'utf-8')
      const lines = raw.split('\n').map((line) => line.trim()).filter(Boolean)
      stats.sessionsChecked += 1
      summary.sessions += 1
      let parsedEntries = 0
      let writtenEntries = 0

      if (mode === 'migrate' && !dryRun) {
        await createSessionInDb(sessionId, client)
        stats.sessionsInserted += 1
      }

      for (const line of lines) {
        try {
          const entry = JSON.parse(line) as { type?: string; [key: string]: unknown }
          parsedEntries += 1
          if (mode === 'migrate' && !dryRun) {
            await appendSessionEntryInDb(
              client,
              sessionId,
              entry.type ?? 'message',
              entry,
              typeof entry.lastPrompt === 'string' ? entry.lastPrompt : undefined,
            )
            writtenEntries += 1
          }
        } catch {
          stats.invalidJsonLines += 1
        }
      }

      stats.sessionEntriesChecked += parsedEntries
      if (mode === 'migrate' && !dryRun) {
        stats.sessionEntriesInserted += writtenEntries
      }
    } catch (err) {
      console.log(`[warn] Failed session migration for ${client}/${sessionId}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

async function migrateTokensForClient(
  client: string,
  stats: Stats,
  summary: ClientFsSummary,
): Promise<void> {
  const integrationsDir = join(CLIENTS_DIR, client, 'integrations')
  if (!existsSync(integrationsDir)) return

  const files = await readdir(integrationsDir)
  const tokenCandidates = collectTokenCandidates(files)

  for (const { platform, fileName } of tokenCandidates) {
    const rawPath = join(integrationsDir, fileName)
    stats.tokensChecked += 1
    summary.tokens += 1

    try {
      const raw = await readFile(rawPath, 'utf-8')
      const parsed = JSON.parse(raw)

      if (mode === 'migrate' && !dryRun) {
        await saveTokenInDb(client, platform, parsed)
        stats.tokensInserted += 1
      }
    } catch (err) {
      if (err instanceof SyntaxError) {
        stats.invalidTokenPayload += 1
      }
      console.log(`[warn] Failed token migration for ${client}/${fileName}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

async function runPostgresReport(
  summaries: Map<string, ClientFsSummary>,
  stats: Stats,
): Promise<void> {
  if (!isPostgresStorageEnabled()) {
    console.log('[warn] Postgres not enabled, skipping parity checks against database.')
    return
  }

  let dbClients: string[]
  try {
    dbClients = await getClientsFromDb()
  } catch (err) {
    console.log('[warn] Failed to read PostgreSQL client list:', err instanceof Error ? err.message : String(err))
    return
  }

  const dbClientSet = new Set(dbClients)
  const fsClientSet = new Set(summaries.keys())
  const unionClients = new Set<string>([...dbClientSet, ...fsClientSet])
  const sorted = Array.from(unionClients).sort()

  let fsOnlyClients = 0
  let dbOnlyClients = 0

  for (const client of sorted) {
    const fs = summaries.get(client) ?? { client, memoryFiles: 0, sessions: 0, tokens: 0 }

    if (!dbClientSet.has(client)) {
      dbOnlyClients += 1
      console.log(`[warn] ${client}: present on filesystem but not in PostgreSQL client index`)
      continue
    }
    if (!fsClientSet.has(client)) {
      fsOnlyClients += 1
      console.log(`[warn] ${client}: present in PostgreSQL but no filesystem data found`)
      continue
    }

    try {
      const [dbMemory, dbSessions, dbTokens] = await Promise.all([
        listMemoryFilesFromDb(client),
        listSessionsFromDb(client),
        listIntegrationPlatformsFromDb(client),
      ])
      const dbMemoryCount = dbMemory.filter((file) => file.fileName !== 'MEMORY.md').length
      const dbSessionCount = dbSessions.length
      const dbTokenCount = dbTokens.length

      if (
        fs.memoryFiles !== dbMemoryCount
        || fs.sessions !== dbSessionCount
        || fs.tokens !== dbTokenCount
      ) {
        stats.dbInconsistencies += 1
        console.log(`[warn] ${client}: parity mismatch (fs: mem=${fs.memoryFiles}, sessions=${fs.sessions}, tokens=${fs.tokens}; db: mem=${dbMemoryCount}, sessions=${dbSessionCount}, tokens=${dbTokenCount})`)
      }
    } catch (err) {
      stats.dbInconsistencies += 1
      console.log(`[warn] ${client}: failed to verify PostgreSQL parity - ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  stats.fsOnlyClients = fsOnlyClients
  stats.dbOnlyClients = dbOnlyClients

  console.log(`[check] Client parity mismatches: ${stats.dbInconsistencies}`)
  console.log(`[check] Filesystem-only clients (not in PostgreSQL): ${dbOnlyClients}`)
  console.log(`[check] PostgreSQL-only clients (not on filesystem): ${fsOnlyClients}`)
}

async function run(): Promise<void> {
  parseArgs()

  if (!isPostgresStorageEnabled()) {
    if (mode === 'migrate' && !dryRun) {
      console.error('[error] Postgres storage is not enabled. Set NXFLO_PG_DSN or PGHOST+PGDATABASE.')
      process.exitCode = 1
      return
    }
    if (mode === 'verify') {
      console.log('[warn] Postgres not enabled, running filesystem checks only.')
    }
  }

  await mkdir(CLIENTS_DIR, { recursive: true })

  const stats: Stats = {
    clients: 0,
    memoryFilesChecked: 0,
    memoryFilesInserted: 0,
    sessionsChecked: 0,
    sessionsInserted: 0,
    sessionEntriesChecked: 0,
    sessionEntriesInserted: 0,
    tokensChecked: 0,
    tokensInserted: 0,
    invalidMemoryCategory: 0,
    invalidJsonLines: 0,
    invalidTokenPayload: 0,
    dbInconsistencies: 0,
    dbOnlyClients: 0,
    fsOnlyClients: 0,
  }

  const clientSummaries = new Map<string, ClientFsSummary>()
  const clients = await getClientDirs()
  stats.clients = clients.length

  for (const client of clients) {
    const summary: ClientFsSummary = { client, memoryFiles: 0, sessions: 0, tokens: 0 }
    const migrationResult = await migrateClientFromFilesystemToPostgres(client, {
      dryRun,
      skipIfDbHasData: mode !== 'verify',
    })

    summary.memoryFiles = migrationResult.memoryFiles
    summary.sessions = migrationResult.sessions
    summary.tokens = migrationResult.tokens
    stats.memoryFilesChecked += migrationResult.memoryFiles
    stats.sessionsChecked += migrationResult.sessions
    stats.tokensChecked += migrationResult.tokens
    stats.sessionEntriesChecked += migrationResult.sessionEntries
    stats.invalidMemoryCategory += migrationResult.invalidMemoryCategory
    stats.invalidJsonLines += migrationResult.invalidJsonLines
    stats.invalidTokenPayload += migrationResult.invalidTokenPayload

    if (mode === 'migrate' && !dryRun && !migrationResult.skipped) {
      stats.memoryFilesInserted += migrationResult.memoryFiles
      stats.sessionsInserted += migrationResult.sessions
      stats.sessionEntriesInserted += migrationResult.sessionEntries
      stats.tokensInserted += migrationResult.tokens
    }

    if (migrationResult.skipped && migrationResult.reason === 'marker-present') {
      console.log(`[info] Skipping migration for ${client}; already migrated to PostgreSQL.`)
    }
    clientSummaries.set(client, summary)
  }

  if (mode === 'verify') {
    console.log('[check] Filesystem taxonomy/shape validation complete.')
  } else {
    const label = dryRun ? 'preview' : 'migration'
    console.log(`[${label}] Processed ${stats.clients} client(s).`)
  }

  console.log(`[summary] memory files checked: ${stats.memoryFilesChecked}`)
  console.log(`[summary] memory files ${mode === 'migrate' ? 'migrated' : 'validated'}: ${mode === 'migrate' ? stats.memoryFilesInserted : stats.memoryFilesChecked}`)
  console.log(`[summary] sessions checked: ${stats.sessionsChecked}`)
  console.log(`[summary] sessions ${mode === 'migrate' ? 'created' : 'seen'}: ${mode === 'migrate' ? stats.sessionsInserted : stats.sessionsChecked}`)
  console.log(`[summary] session entries checked: ${stats.sessionEntriesChecked}`)
  console.log(`[summary] session entries written: ${stats.sessionEntriesInserted}`)
  console.log(`[summary] integration tokens checked: ${stats.tokensChecked}`)
  console.log(`[summary] integration tokens written: ${stats.tokensInserted}`)
  console.log(`[summary] invalid memory categories: ${stats.invalidMemoryCategory}`)
  console.log(`[summary] malformed session lines: ${stats.invalidJsonLines}`)
  console.log(`[summary] malformed token payloads: ${stats.invalidTokenPayload}`)

  if (stats.invalidMemoryCategory > 0) {
    console.log('[warn] Some memory file types are outside taxonomy and defaulted to "brand".')
  }

  await runPostgresReport(clientSummaries, stats)

  if (stats.dbInconsistencies > 0 || stats.fsOnlyClients > 0 || stats.dbOnlyClients > 0) {
    console.log('[warn] One or more filesystem/PostgreSQL consistency checks failed.')
  }

  if (mode === 'migrate' && !dryRun) {
    console.log('[ok] Migration pass completed.')
  } else if (dryRun) {
    console.log('[dry-run] No writes were made.')
  }
}

run().catch((err) => {
  console.error('[error]', err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
