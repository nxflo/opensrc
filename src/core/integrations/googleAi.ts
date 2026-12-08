import { deleteTokenFromDb, isPostgresStorageEnabled, loadTokenFromDb, saveTokenInDb } from '../storage/postgresStorage.js'
import { withStorageFallback } from '../storage/storagePolicy.js'
import { invalidateManifestCache } from './manifest.js'

// Per-workspace Google AI (Gemini / AI Studio) API key — BYOK. Stored in
// nxflo_integration_tokens under platform='google_ai'. This is the customer's
// own key, held so they can build on Google's AI platform. Routing nxflo's own
// inference to Gemini is a deliberate follow-up (D-…); this module only stores,
// reads server-side, and reports connection status. The key is NEVER returned
// to the client by any status read.

const GOOGLE_AI_TOKEN_PLATFORM = 'google_ai'

export interface GoogleAiConnectionRecord {
  apiKey: string
  label?: string
  connectedAt: string
  updatedAt: string
}

// Client-safe status — deliberately omits the key (and any fragment of it).
export interface GoogleAiConnectionStatus {
  connected: boolean
  label?: string
  connectedAt?: string
  updatedAt?: string
}

export async function getGoogleAiConnectionStatus(client: string): Promise<GoogleAiConnectionStatus> {
  const record = await loadRecord(client)
  if (!record) return { connected: false }
  return {
    connected: true,
    label: record.label,
    connectedAt: record.connectedAt,
    updatedAt: record.updatedAt,
  }
}

export async function saveGoogleAiConnection(
  client: string,
  input: { apiKey?: string; label?: string } = {},
): Promise<GoogleAiConnectionStatus> {
  const apiKey = cleanOptional(input.apiKey)
  if (!apiKey) throw new Error('A Google AI API key is required.')
  if (/\s/.test(apiKey)) throw new Error('The API key must not contain spaces.')
  if (apiKey.length < 20 || apiKey.length > 200) throw new Error("That doesn't look like a valid Google AI API key.")
  if (!isPostgresStorageEnabled()) {
    throw new Error('Workspace storage is unavailable; cannot save the Google AI key right now.')
  }

  const existing = await loadRecord(client)
  const now = new Date().toISOString()
  const record: GoogleAiConnectionRecord = {
    apiKey,
    label: cleanOptional(input.label) ?? existing?.label ?? 'Google AI',
    connectedAt: existing?.connectedAt ?? now,
    updatedAt: now,
  }

  await withStorageFallback({
    op: 'googleAiConnectionSave',
    opType: 'write',
    client,
    postgres: async () => {
      await saveTokenInDb(client, GOOGLE_AI_TOKEN_PLATFORM, record)
      return
    },
  })
  invalidateManifestCache(client)

  return {
    connected: true,
    label: record.label,
    connectedAt: record.connectedAt,
    updatedAt: record.updatedAt,
  }
}

export async function disconnectGoogleAi(client: string): Promise<boolean> {
  if (!isPostgresStorageEnabled()) return false
  const outcome = await withStorageFallback<boolean>({
    op: 'googleAiConnectionDelete',
    opType: 'delete',
    client,
    postgres: async () => deleteTokenFromDb(client, GOOGLE_AI_TOKEN_PLATFORM),
  })
  if (outcome.ok && outcome.value) {
    invalidateManifestCache(client)
    return true
  }
  return false
}

// Server-side only accessor for the raw key (e.g. a future Gemini inference
// path). Never expose this through a client-facing response.
export async function loadGoogleAiApiKey(client: string): Promise<string | null> {
  const record = await loadRecord(client)
  return record?.apiKey ?? null
}

async function loadRecord(client: string): Promise<GoogleAiConnectionRecord | null> {
  if (!isPostgresStorageEnabled()) return null
  const outcome = await withStorageFallback<GoogleAiConnectionRecord | null>({
    op: 'googleAiConnectionLoad',
    opType: 'read',
    client,
    postgres: async () => normalizeRecord(await loadTokenFromDb(client, GOOGLE_AI_TOKEN_PLATFORM)),
  })
  return outcome.ok ? (outcome.value ?? null) : null
}

function normalizeRecord(value: unknown): GoogleAiConnectionRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const apiKey = cleanOptional(raw.apiKey)
  if (!apiKey) return null
  return {
    apiKey,
    label: cleanOptional(raw.label),
    connectedAt: cleanOptional(raw.connectedAt) ?? new Date().toISOString(),
    updatedAt: cleanOptional(raw.updatedAt) ?? new Date().toISOString(),
  }
}

function cleanOptional(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}
