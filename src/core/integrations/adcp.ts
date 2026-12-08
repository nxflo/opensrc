import { deleteTokenFromDb, isPostgresStorageEnabled, loadTokenFromDb, saveTokenInDb } from '../storage/postgresStorage.js'
import { withStorageFallback } from '../storage/storagePolicy.js'
import { invalidateManifestCache } from './manifest.js'
import { assertPublicWebhookTarget } from './webhooks.js'

const ADCP_TOKEN_PLATFORM = 'adcp'
const FETCH_TIMEOUT_MS = 20_000

export interface AdcpConnectionRecord {
  buyerUrl: string
  apiKey?: string
  label?: string
  connectedAt: string
  updatedAt: string
}

export interface AdcpConnectionStatus {
  connected: boolean
  configured: boolean
  setupState: 'ready_to_connect' | 'credentials_missing'
  setupMessage?: string
  buyerUrl?: string
  label?: string
  connectedAt?: string
  updatedAt?: string
  source?: 'workspace' | 'environment'
}

export interface AdcpSeller {
  name?: string
  url?: string
  type?: string
  status?: string
  source?: string
  has_auth?: boolean
  tools?: string[]
  can_sell?: boolean
  supported_protocols?: string[]
  extensions_supported?: string[]
  adcp_versions?: string[]
}

export interface AdcpProduct {
  rank?: number
  seller?: string
  seller_url?: string
  product_id?: string
  name?: string
  description?: string
  price_cpm?: number | null
  pricing_option_id?: string | null
  channels?: string[]
  formats?: string[]
  format_ids?: unknown[]
}

export interface AdcpProductSearchInput {
  brief: string
  brandName?: string
  brandUrl?: string
  limit?: number
}

export interface AdcpProductSearchResult {
  products: AdcpProduct[]
  count: number
  sellersQueried: number
}

interface BuyerProductResponse {
  products?: AdcpProduct[]
  count?: number
  sellers_queried?: number
}

interface BuyerDiscoverResponse {
  sellers?: AdcpSeller[]
  count?: number
}

export function configuredAdcpRecord(): AdcpConnectionRecord | null {
  const buyerUrl = normalizeBuyerUrl(process.env.NXFLO_ADCP_BUYER_URL ?? process.env.ADCP_BUYER_URL)
  if (!buyerUrl) return null
  const now = new Date().toISOString()
  return {
    buyerUrl,
    apiKey: cleanOptional(process.env.NXFLO_ADCP_API_KEY ?? process.env.ADCP_API_KEY),
    label: cleanOptional(process.env.NXFLO_ADCP_LABEL ?? process.env.ADCP_LABEL) ?? 'Environment ADCP buyer',
    connectedAt: now,
    updatedAt: now,
  }
}

export async function loadAdcpConnection(client: string): Promise<AdcpConnectionRecord | null> {
  if (isPostgresStorageEnabled()) {
    const outcome = await withStorageFallback<AdcpConnectionRecord | null>({
      op: 'adcpConnectionLoad',
      opType: 'read',
      client,
      postgres: async () => {
        const record = await loadTokenFromDb(client, ADCP_TOKEN_PLATFORM)
        return normalizeRecord(record)
      },
    })
    if (outcome.ok && outcome.value) return outcome.value
  }
  return configuredAdcpRecord()
}

export async function saveAdcpConnection(
  client: string,
  input: { buyerUrl?: string; apiKey?: string; label?: string } = {},
): Promise<AdcpConnectionRecord> {
  const envRecord = configuredAdcpRecord()
  const buyerUrl = normalizeBuyerUrl(input.buyerUrl) ?? envRecord?.buyerUrl
  if (!buyerUrl) {
    throw new Error('ADCP buyer URL is not configured. Set NXFLO_ADCP_BUYER_URL or provide buyerUrl.')
  }
  if (cleanOptional(input.buyerUrl)) {
    await assertPublicWebhookTarget(buyerUrl)
  }

  const existing = await loadAdcpConnection(client)
  const now = new Date().toISOString()
  const record: AdcpConnectionRecord = {
    buyerUrl,
    apiKey: cleanOptional(input.apiKey) ?? existing?.apiKey ?? envRecord?.apiKey,
    label: cleanOptional(input.label) ?? existing?.label ?? envRecord?.label ?? 'ADCP buyer',
    connectedAt: existing?.connectedAt ?? now,
    updatedAt: now,
  }

  if (!isPostgresStorageEnabled()) return record

  await withStorageFallback({
    op: 'adcpConnectionSave',
    opType: 'write',
    client,
    postgres: async () => {
      await saveTokenInDb(client, ADCP_TOKEN_PLATFORM, record)
      return
    },
  })
  invalidateManifestCache(client)
  return record
}

export async function disconnectAdcp(client: string): Promise<boolean> {
  if (!isPostgresStorageEnabled()) return false
  const outcome = await withStorageFallback<boolean>({
    op: 'adcpConnectionDelete',
    opType: 'delete',
    client,
    postgres: async () => deleteTokenFromDb(client, ADCP_TOKEN_PLATFORM),
  })
  if (outcome.ok && outcome.value) {
    invalidateManifestCache(client)
    return true
  }
  return false
}

export async function getAdcpConnectionStatus(client: string): Promise<AdcpConnectionStatus> {
  const workspaceRecord = isPostgresStorageEnabled()
    ? normalizeRecord(await loadTokenFromDb(client, ADCP_TOKEN_PLATFORM))
    : null
  const envRecord = configuredAdcpRecord()
  const record = workspaceRecord ?? envRecord

  if (!record) {
    return {
      connected: false,
      configured: false,
      setupState: 'credentials_missing',
      setupMessage: 'ADCP buyer is not configured. Set NXFLO_ADCP_BUYER_URL.',
    }
  }

  return {
    connected: true,
    configured: true,
    setupState: 'ready_to_connect',
    buyerUrl: record.buyerUrl,
    label: record.label,
    connectedAt: record.connectedAt,
    updatedAt: record.updatedAt,
    source: workspaceRecord ? 'workspace' : 'environment',
  }
}

export async function listAdcpSellers(client: string): Promise<{ sellers: AdcpSeller[]; count: number }> {
  const record = await requireAdcpConnection(client)
  const body = await adcpFetch<BuyerDiscoverResponse>(record, '/discover', { method: 'GET' })
  const sellers = Array.isArray(body.sellers) ? body.sellers : []
  return { sellers, count: body.count ?? sellers.length }
}

export async function searchAdcpProducts(
  client: string,
  input: AdcpProductSearchInput,
): Promise<AdcpProductSearchResult> {
  const brandName = input.brandName?.trim()
  const brandUrl = input.brandUrl?.trim()
  if (!brandName || !brandUrl) {
    throw new Error('ADCP product search needs brandName and brandUrl for the advertiser the brief is for.')
  }
  const record = await requireAdcpConnection(client)
  const body = await adcpFetch<BuyerProductResponse>(record, '/products', {
    method: 'POST',
    body: JSON.stringify({
      brief: input.brief,
      brand_name: brandName,
      brand_url: brandUrl,
    }),
  })
  const products = Array.isArray(body.products) ? body.products : []
  const limit = clampLimit(input.limit, products.length)
  return {
    products: products.slice(0, limit),
    count: body.count ?? products.length,
    sellersQueried: body.sellers_queried ?? 0,
  }
}

async function requireAdcpConnection(client: string): Promise<AdcpConnectionRecord> {
  const record = await loadAdcpConnection(client)
  if (!record) {
    throw new Error('ADCP buyer is not connected for this workspace.')
  }
  return record
}

async function adcpFetch<T>(record: AdcpConnectionRecord, path: string, init: RequestInit): Promise<T> {
  const url = `${record.buyerUrl}${path}`
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init.body ? { 'Content-Type': 'application/json' } : {}),
  }
  if (record.apiKey) headers.Authorization = `Bearer ${record.apiKey}`

  const res = await fetch(url, {
    ...init,
    headers,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })

  if (!res.ok) {
    const detail = await safeResponseText(res)
    throw new Error(`ADCP buyer request failed (${res.status}): ${detail || res.statusText}`)
  }

  return await res.json() as T
}

async function safeResponseText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 500)
  } catch {
    return ''
  }
}

function normalizeRecord(value: unknown): AdcpConnectionRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const raw = value as Record<string, unknown>
  const buyerUrl = normalizeBuyerUrl(raw.buyerUrl)
  if (!buyerUrl) return null
  return {
    buyerUrl,
    apiKey: cleanOptional(raw.apiKey),
    label: cleanOptional(raw.label),
    connectedAt: cleanOptional(raw.connectedAt) ?? new Date().toISOString(),
    updatedAt: cleanOptional(raw.updatedAt) ?? new Date().toISOString(),
  }
}

function normalizeBuyerUrl(value: unknown): string | null {
  const raw = cleanOptional(value)
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    url.pathname = url.pathname.replace(/\/+$/, '')
    url.search = ''
    url.hash = ''
    return url.toString().replace(/\/+$/, '')
  } catch {
    return null
  }
}

function cleanOptional(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function clampLimit(value: number | undefined, fallback: number): number {
  if (!value || !Number.isFinite(value)) return fallback
  return Math.max(1, Math.min(50, Math.floor(value)))
}
