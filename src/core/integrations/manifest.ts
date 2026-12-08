import { normalizeClientKey, withDbClient } from '../storage/postgres/connection.js'
import { logSilentFallback } from '../observability/silentFallback.js'

const CACHE_TTL_MS = 30_000

type CachedManifest = {
  ts: number
  manifest: string
}

type IntegrationTokenRow = {
  platform: string
  record: unknown
}

const manifestCache = new Map<string, CachedManifest>()

export function invalidateManifestCache(client: string): void {
  manifestCache.delete(normalizeClientKey(client))
}

export type ConnectorWriteRisk = 'workspace_write' | 'external_write'

export interface ConnectorWriteTool {
  name: string
  label: string
  risk: ConnectorWriteRisk
}

export interface ConnectorInfo {
  platform: string
  label: string
  connected: boolean
  writeTools: ConnectorWriteTool[]
}

interface ConnectorCatalogEntry {
  platform: string
  label: string
  writeTools: ConnectorWriteTool[]
}

// Maps each nxflo integration platform (the `platform` column in
// nxflo_integration_tokens) to a friendly connector + the write tools it
// unlocks. Risks mirror TOOL_RISK_OVERRIDES in core/workflows/policy.ts --
// keep the two in sync. Connectors without write tools yet list [].
const CONNECTOR_CATALOG: ConnectorCatalogEntry[] = [
  { platform: 'google_apps', label: 'Google Workspace', writeTools: [
    { name: 'google_gmail_send_message', label: 'Send Gmail', risk: 'external_write' },
    { name: 'google_calendar_create_event', label: 'Create calendar event', risk: 'external_write' },
    { name: 'google_drive_create_file', label: 'Create Drive file', risk: 'workspace_write' },
    { name: 'google_sheets_write_values', label: 'Write to Sheets', risk: 'workspace_write' },
  ] },
  { platform: 'meta_ads', label: 'Meta Ads', writeTools: [
    { name: 'meta_ads_create_campaign', label: 'Create campaign', risk: 'external_write' },
    { name: 'meta_ads_update_campaign', label: 'Update campaign', risk: 'external_write' },
    { name: 'meta_ads_pause_campaign', label: 'Pause campaign', risk: 'external_write' },
  ] },
  { platform: 'meta_capi', label: 'Meta Conversions API', writeTools: [
    { name: 'capi_send_event', label: 'Send conversion event', risk: 'external_write' },
  ] },
  // Bookings flow through the public /api/bookings/* routes (storefront → daemon),
  // not an agent tool — so no write tools here.
  { platform: 'booqable', label: 'Booqable', writeTools: [] },
  { platform: 'ga4_mp', label: 'GA4 Measurement Protocol', writeTools: [
    { name: 'ga4_send_event', label: 'Send GA4 event', risk: 'external_write' },
  ] },
  { platform: 'google_ads', label: 'Google Ads', writeTools: [] },
  { platform: 'adcp', label: 'ADCP', writeTools: [] },
  { platform: 'tiktok', label: 'TikTok Ads', writeTools: [] },
  { platform: 'tiktok_ads', label: 'TikTok Ads', writeTools: [] },
  { platform: 'pinterest', label: 'Pinterest Ads', writeTools: [] },
  { platform: 'pinterest_ads', label: 'Pinterest Ads', writeTools: [] },
  { platform: 'linkedin', label: 'LinkedIn Ads', writeTools: [] },
  { platform: 'linkedin_ads', label: 'LinkedIn Ads', writeTools: [] },
  { platform: 'snapchat', label: 'Snapchat Ads', writeTools: [] },
  { platform: 'snapchat_ads', label: 'Snapchat Ads', writeTools: [] },
]

// Structured view of which connectors a workspace has actually connected.
// Powers the Routines editor "Connectors" tab (chips) and the "Permissions"
// tab (which write tools a routine may use). Returns only connected platforms.
export async function loadConnectedConnectors(client: string): Promise<ConnectorInfo[]> {
  const key = normalizeClientKey(client)
  let platforms: Set<string>
  try {
    const result = await withDbClient(async (db) => {
      return db.query<{ platform: string }>(
        'SELECT DISTINCT platform FROM nxflo_integration_tokens WHERE client = $1',
        [key],
      )
    })
    platforms = new Set(result.rows.map(row => row.platform))
  } catch (err) {
    logSilentFallback({
      component: 'integrations.loadConnectedConnectors',
      reason: 'load_failed',
      context: { client: key, error: err instanceof Error ? err.message : String(err) },
    })
    return []
  }

  const seenLabels = new Set<string>()
  const connectors: ConnectorInfo[] = []
  for (const entry of CONNECTOR_CATALOG) {
    if (!platforms.has(entry.platform) || seenLabels.has(entry.label)) continue
    seenLabels.add(entry.label)
    connectors.push({
      platform: entry.platform,
      label: entry.label,
      connected: true,
      writeTools: entry.writeTools,
    })
  }
  return connectors
}

// Pure (no DB) lookup of the write tools unlocked by a set of connector
// platforms. Used by the workflow runner to build a routine's connector-scoped
// write-tool allowlist from its grant. Deduped by tool name. Never includes
// destructive tools (the catalog has none) -- destructive stays blocked.
export function writeToolsForConnectors(platforms: string[]): ConnectorWriteTool[] {
  const wanted = new Set(platforms)
  const tools = new Map<string, ConnectorWriteTool>()
  for (const entry of CONNECTOR_CATALOG) {
    if (!wanted.has(entry.platform)) continue
    for (const tool of entry.writeTools) tools.set(tool.name, tool)
  }
  return [...tools.values()]
}

export async function loadConnectedIntegrationsManifest(client: string): Promise<string> {
  const key = normalizeClientKey(client)
  const cached = manifestCache.get(key)
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.manifest
  }

  try {
    const result = await withDbClient(async (db) => {
      return db.query<IntegrationTokenRow>(
        'SELECT platform, record FROM nxflo_integration_tokens WHERE client = $1 ORDER BY platform',
        [key],
      )
    })

    const lines: string[] = []
    for (const row of result.rows) {
      try {
        lines.push(...decodeIntegrationLine(row.platform, row.record))
      } catch (error) {
        console.warn('[integrations-manifest] failed to decode row', {
          platform: row.platform,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    const manifest = lines.length > 0
      ? [
          '## Connected Integrations',
          'The following integrations are configured for this workspace. Use these IDs directly in tool calls -- do not ask the user to provide them. If a tool needs an ID not listed here, then ask.',
          ...lines,
        ].join('\n')
      : ''

    manifestCache.set(key, { ts: Date.now(), manifest })
    return manifest
  } catch (err) {
    logSilentFallback({
      component: 'integrations.loadConnectedIntegrationsManifest',
      reason: 'load_failed',
      context: { client: key, error: err instanceof Error ? err.message : String(err) },
    })
    manifestCache.set(key, { ts: Date.now(), manifest: '' })
    return ''
  }
}

function decodeIntegrationLine(platform: string, rawRecord: unknown): string[] {
  const record = asRecord(rawRecord)
  if (!record) return []

  switch (platform) {
    case 'ga4_mp':
      return decodeGA4(record)
    case 'meta_capi':
      return decodeMetaCAPI(record)
    case 'booqable':
      return decodeBooqable(record)
    case 'google_ai':
      return ['- Google AI (Gemini / AI Studio): API key configured for this workspace']
    case 'meta_ads':
      return [`- Meta Ads: ${connectedAs(record)} (account ID required at call time -- use meta_list_ad_accounts to discover)`]
    case 'adcp':
      return decodeAdcp(record)
    case 'google_ads':
      return [`- Google Ads: ${connectedAs(record)} (customer ID required at call time -- use google_ads_list_accounts to discover)`]
    case 'google_apps':
      return decodeGoogleApps(record)
    case 'tiktok':
    case 'tiktok_ads':
      return decodeTikTok(record)
    case 'pinterest':
    case 'pinterest_ads':
      return ['- Pinterest Ads: connected (ad account ID required at call time -- use pinterest_list_ad_accounts to discover)']
    case 'linkedin':
    case 'linkedin_ads':
      return [`- LinkedIn Ads: ${connectedAs(record, 'userName')} (account ID required at call time -- use linkedin_list_ad_accounts to discover)`]
    case 'snapchat':
    case 'snapchat_ads':
      return ['- Snapchat Ads: connected (organization and ad account IDs required at call time -- use snapchat_list_organizations, then snapchat_list_ad_accounts to discover)']
    case 'booqable':
      return decodeBooqable(record)
    default:
      return []
  }
}

function decodeAdcp(record: Record<string, unknown>): string[] {
  const buyerUrl = safeText(asString(record.buyerUrl))
  if (!buyerUrl) return []
  const label = safeText(asString(record.label)) || 'ADCP buyer'
  return [`- ADCP: ${label} at ${buyerUrl} (use adcp_list_sellers and adcp_get_products to discover inventory; live media buys require approval)`]
}

function decodeGA4(record: Record<string, unknown>): string[] {
  const extra = asRecord(record.extra)
  const measurementId = safeText(asString(extra?.measurementId))
  if (!measurementId) return []

  return [`- GA4 Measurement Protocol: measurementId ${measurementId}, apiSecret configured`]
}

function decodeMetaCAPI(record: Record<string, unknown>): string[] {
  const extra = asRecord(record.extra)
  const pixelId = safeText(asString(extra?.pixelId))
  if (!pixelId) return []

  const parts = [`pixelId ${pixelId}`, 'accessToken configured']
  const testEventCode = safeText(asString(extra?.testEventCode))
  if (testEventCode) parts.push(`testEventCode ${testEventCode}`)
  return [`- Meta Conversions API: ${parts.join(', ')}`]
}

function decodeGoogleApps(record: Record<string, unknown>): string[] {
  const lines: string[] = []
  const requestedApps = asStringArray(record.requestedApps)
  const grantedScopes = [
    ...asStringArray(record.grantedScopes),
    ...asString(record.scope).split(/\s+/),
  ].filter(Boolean)

  if (requestedApps.includes('search_console') || grantedScopes.some(scope => scope.includes('webmasters'))) {
    lines.push(`- Google Search Console: ${connectedAs(record)} (siteUrl required at call time -- use gsc_list_sites to discover)`)
  }
  if (requestedApps.includes('adsense') || grantedScopes.some(scope => scope.includes('adsense'))) {
    lines.push(`- Google AdSense: ${connectedAs(record)} (account ID required at call time -- use adsense_list_accounts to discover)`)
  }
  return lines
}

function decodeTikTok(record: Record<string, unknown>): string[] {
  const extra = asRecord(record.extra)
  const advertiserIds = asStringArray(extra?.advertiserIds).map(safeText).filter(Boolean)
  if (advertiserIds.length > 0) {
    return [`- TikTok Ads: advertiserIds ${advertiserIds.join(', ')}`]
  }
  return ['- TikTok Ads: connected (advertiser ID required at call time -- use tiktok_list_ad_accounts to discover)']
}

function decodeBooqable(record: Record<string, unknown>): string[] {
  const slug = safeText(asString(record.companySlug))
  if (!slug) return []
  return [`- Booqable: ${slug}.booqable.com (rental bookings; reads/writes flow through the /api/bookings endpoints and the booqable webhook, not orchestrator tools)`]
}

function connectedAs(_record: Record<string, unknown>, _fallbackNameField = 'email'): string {
  // Used to surface "connected as user@example.com" — leaks PII into every
  // orchestrator + specialist system prompt for the workspace. The agent
  // does not need the identity to operate (it calls *_list_accounts to
  // discover IDs at runtime). Parameters preserved for caller compatibility
  // but ignored; intentional underscore prefix marks them unused.
  return 'connected'
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []
}

function safeText(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim()
}
