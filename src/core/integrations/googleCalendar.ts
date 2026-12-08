import { createHash } from 'crypto'
import { mkdir, readFile, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import { getClientDir } from '../memory/clientMemory.js'
import { deleteTokenFromDb, isPostgresStorageEnabled, loadTokenFromDb, saveTokenInDb } from '../storage/postgresStorage.js'
import { appendGoogleCalendarAuditEvent } from './googleCalendarAudit.js'
import type { GoogleCalendarAuditAction } from './googleCalendarAudit.js'
import { withStorageFallback } from '../storage/storagePolicy.js'
import { invalidateManifestCache } from './manifest.js'

const GOOGLE_OAUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo'
const GOOGLE_CALENDAR_API = 'https://www.googleapis.com/calendar/v3'
const GOOGLE_GMAIL_API = 'https://gmail.googleapis.com/gmail/v1'
const GOOGLE_DRIVE_API = 'https://www.googleapis.com/drive/v3'
const GOOGLE_SHEETS_API = 'https://sheets.googleapis.com/v4'

const BASE_SCOPES: readonly string[] = [
  'openid',
  'email',
  'profile',
]

export type GoogleAppKey =
  | 'calendar'
  | 'caldav'
  | 'gmail'
  | 'gmail_postmaster'
  | 'drive'
  | 'drive_labels'
  | 'drive_activity'
  | 'sheets'
  | 'docs'
  | 'slides'
  | 'forms'
  | 'tasks'
  | 'people'
  | 'chat'
  | 'meet'
  | 'keep'
  | 'classroom'
  | 'apps_script'
  | 'admin_sdk'
  | 'cloud_identity'
  | 'cloud_search'
  | 'workspace_events'
  | 'workspace_marketplace'
  | 'workspace_marketplace_sdk'
  | 'workspace_addons'
  | 'enterprise_license_manager'
  | 'workspace_reseller'
  | 'alert_center'
  | 'groups_migration'
  | 'groups_settings'
  | 'vault'
  | 'ads'
  | 'analytics'
  | 'tagmanager'
  | 'business_profile'
  | 'youtube'
  | 'search_console'
  | 'adsense'

export type GoogleAppAuthMode = 'oauth' | 'admin_oauth' | 'service_account'

interface GoogleAppDefinition {
  key: GoogleAppKey
  label: string
  scopes: string[]
  authMode: GoogleAppAuthMode
  notes?: string
}

const GOOGLE_APP_DEFINITIONS: readonly GoogleAppDefinition[] = [
  { key: 'calendar', label: 'Google Calendar API', scopes: ['https://www.googleapis.com/auth/calendar'], authMode: 'oauth' },
  { key: 'caldav', label: 'CalDAV API', scopes: ['https://www.googleapis.com/auth/calendar'], authMode: 'oauth' },
  { key: 'gmail', label: 'Gmail API', scopes: ['https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/gmail.send'], authMode: 'oauth' },
  { key: 'gmail_postmaster', label: 'Gmail Postmaster Tools API', scopes: ['https://www.googleapis.com/auth/postmaster.readonly'], authMode: 'admin_oauth' },
  { key: 'drive', label: 'Google Drive API', scopes: ['https://www.googleapis.com/auth/drive.file'], authMode: 'oauth' },
  { key: 'drive_labels', label: 'Drive Labels API', scopes: ['https://www.googleapis.com/auth/drive.labels.readonly'], authMode: 'admin_oauth' },
  { key: 'drive_activity', label: 'Google Drive Activity API', scopes: ['https://www.googleapis.com/auth/drive.activity.readonly'], authMode: 'oauth' },
  { key: 'sheets', label: 'Google Sheets API', scopes: ['https://www.googleapis.com/auth/spreadsheets'], authMode: 'oauth' },
  { key: 'docs', label: 'Google Docs API', scopes: ['https://www.googleapis.com/auth/documents'], authMode: 'oauth' },
  { key: 'slides', label: 'Google Slides API', scopes: ['https://www.googleapis.com/auth/presentations'], authMode: 'oauth' },
  { key: 'forms', label: 'Google Forms API', scopes: ['https://www.googleapis.com/auth/forms.body'], authMode: 'oauth' },
  { key: 'tasks', label: 'Google Tasks API', scopes: ['https://www.googleapis.com/auth/tasks'], authMode: 'oauth' },
  { key: 'people', label: 'Google People API', scopes: ['https://www.googleapis.com/auth/contacts.readonly'], authMode: 'oauth' },
  { key: 'chat', label: 'Google Chat API', scopes: ['https://www.googleapis.com/auth/chat.messages'], authMode: 'oauth' },
  { key: 'meet', label: 'Google Meet REST API', scopes: [], authMode: 'service_account', notes: 'Requires service account or dedicated Meet app auth.' },
  { key: 'keep', label: 'Google Keep API', scopes: ['https://www.googleapis.com/auth/keep'], authMode: 'oauth' },
  { key: 'classroom', label: 'Google Classroom API', scopes: ['https://www.googleapis.com/auth/classroom.courses.readonly'], authMode: 'oauth' },
  { key: 'apps_script', label: 'Apps Script API', scopes: ['https://www.googleapis.com/auth/script.projects'], authMode: 'oauth' },
  { key: 'admin_sdk', label: 'Admin SDK API', scopes: ['https://www.googleapis.com/auth/admin.directory.user.readonly'], authMode: 'admin_oauth' },
  { key: 'cloud_identity', label: 'Cloud Identity API', scopes: ['https://www.googleapis.com/auth/cloud-identity.groups.readonly'], authMode: 'admin_oauth' },
  { key: 'cloud_search', label: 'Cloud Search API', scopes: ['https://www.googleapis.com/auth/cloud_search.query'], authMode: 'admin_oauth' },
  { key: 'workspace_events', label: 'Google Workspace Events API', scopes: [], authMode: 'service_account', notes: 'Requires workspace event subscription setup with service credentials.' },
  { key: 'workspace_marketplace', label: 'Google Workspace Marketplace API', scopes: [], authMode: 'service_account', notes: 'Managed via marketplace/service credentials, not workspace user OAuth.' },
  { key: 'workspace_marketplace_sdk', label: 'Google Workspace Marketplace SDK', scopes: [], authMode: 'service_account', notes: 'Managed via marketplace/service credentials, not workspace user OAuth.' },
  { key: 'workspace_addons', label: 'Google Workspace Add-ons API', scopes: [], authMode: 'service_account', notes: 'Requires add-on project auth flow and deployment metadata.' },
  { key: 'enterprise_license_manager', label: 'Enterprise License Manager API', scopes: [], authMode: 'service_account', notes: 'Requires reseller/service account credentials.' },
  { key: 'workspace_reseller', label: 'Google Workspace Reseller API', scopes: ['https://www.googleapis.com/auth/apps.order'], authMode: 'admin_oauth' },
  { key: 'alert_center', label: 'Google Workspace Alert Center API', scopes: ['https://www.googleapis.com/auth/apps.alerts'], authMode: 'admin_oauth' },
  { key: 'groups_migration', label: 'Groups Migration API', scopes: ['https://www.googleapis.com/auth/apps.groups.migration'], authMode: 'admin_oauth' },
  { key: 'groups_settings', label: 'Groups Settings API', scopes: ['https://www.googleapis.com/auth/apps.groups.settings'], authMode: 'admin_oauth' },
  { key: 'vault', label: 'Google Vault API', scopes: ['https://www.googleapis.com/auth/ediscovery'], authMode: 'admin_oauth' },
  { key: 'ads', label: 'Google Ads API', scopes: ['https://www.googleapis.com/auth/adwords'], authMode: 'oauth' },
  { key: 'analytics', label: 'Google Analytics API', scopes: ['https://www.googleapis.com/auth/analytics.readonly'], authMode: 'oauth' },
  { key: 'tagmanager', label: 'Google Tag Manager API', scopes: ['https://www.googleapis.com/auth/tagmanager.edit.containers', 'https://www.googleapis.com/auth/tagmanager.publish'], authMode: 'oauth' },
  { key: 'business_profile', label: 'Google Business Profile API', scopes: ['https://www.googleapis.com/auth/business.manage'], authMode: 'oauth' },
  { key: 'youtube', label: 'YouTube API', scopes: ['https://www.googleapis.com/auth/youtube.readonly'], authMode: 'oauth' },
  { key: 'search_console', label: 'Google Search Console API', scopes: ['https://www.googleapis.com/auth/webmasters.readonly'], authMode: 'oauth' },
  { key: 'adsense', label: 'Google AdSense Management API', scopes: ['https://www.googleapis.com/auth/adsense.readonly'], authMode: 'oauth' },
]

const GOOGLE_APP_KEY_ALIASES: Record<string, GoogleAppKey> = {
  google_calendar: 'calendar',
  google_calendar_api: 'calendar',
  caldav_api: 'caldav',
  google_people: 'people',
  google_people_api: 'people',
  gmail_api: 'gmail',
  gmail_postmaster_tools: 'gmail_postmaster',
  gmail_postmaster_tools_api: 'gmail_postmaster',
  google_drive: 'drive',
  google_drive_api: 'drive',
  drive_labels_api: 'drive_labels',
  google_drive_activity_api: 'drive_activity',
  google_chat: 'chat',
  google_chat_api: 'chat',
  google_tasks: 'tasks',
  google_tasks_api: 'tasks',
  google_docs: 'docs',
  google_docs_api: 'docs',
  google_sheets: 'sheets',
  google_sheets_api: 'sheets',
  google_slides: 'slides',
  google_slides_api: 'slides',
  google_forms: 'forms',
  google_forms_api: 'forms',
  google_keep: 'keep',
  google_keep_api: 'keep',
  google_classroom: 'classroom',
  google_classroom_api: 'classroom',
  apps_script_api: 'apps_script',
  admin_sdk_api: 'admin_sdk',
  cloud_identity_api: 'cloud_identity',
  cloud_search_api: 'cloud_search',
  google_workspace_events_api: 'workspace_events',
  google_workspace_marketplace_api: 'workspace_marketplace',
  google_workspace_marketplace_sdk: 'workspace_marketplace_sdk',
  google_workspace_add_ons_api: 'workspace_addons',
  enterprise_license_manager_api: 'enterprise_license_manager',
  google_workspace_reseller_api: 'workspace_reseller',
  google_workspace_alert_center_api: 'alert_center',
  groups_migration_api: 'groups_migration',
  groups_settings_api: 'groups_settings',
  google_vault_api: 'vault',
  google_ads_api: 'ads',
  google_analytics_api: 'analytics',
  google_tag_manager_api: 'tagmanager',
  google_business_profile_api: 'business_profile',
  youtube_api: 'youtube',
  google_search_console_api: 'search_console',
  google_adsense: 'adsense',
  google_adsense_api: 'adsense',
  adsense_api: 'adsense',
  adsense_management_api: 'adsense',
}

const GOOGLE_APP_INDEX = new Map<GoogleAppKey, GoogleAppDefinition>(
  GOOGLE_APP_DEFINITIONS.map(def => [def.key, def]),
)
// Allowlist of Google APIs requested in the default OAuth consent screen.
// Two categories:
//   (a) Apps the code currently exercises (calendar, gmail, drive, sheets,
//       tagmanager, analytics, search_console, adsense, ads).
//   (b) Apps the product roadmap requires asking for during onboarding even
//       though there is no code path yet (docs, slides, forms, tasks, people,
//       drive_activity, business_profile, youtube). These are planned
//       integrations — keeping them in the initial consent ask avoids a
//       second consent screen later when the integration ships. The LLM
//       surface in particular needs Docs/Slides to read and write customer
//       content end-to-end.
//
// Deliberately NOT in the default ask:
//   - keep: requires Workspace domain-wide delegation, Google returns
//     invalid_scope on standard projects.
//   - chat: requires a configured Google Chat app (not a user OAuth flow).
//   - caldav: redundant — same scope as calendar.
//   Each remains in the catalog (GOOGLE_APP_DEFINITIONS) so a caller can
//   opt in by name when the prerequisites are met.
const DEFAULT_GOOGLE_APPS: readonly GoogleAppKey[] = [
  // Category (a) — actively exercised
  'calendar',
  'gmail',
  'drive',
  'sheets',
  'tagmanager',
  'analytics',
  'search_console',
  'adsense',
  'ads',
  // Category (b) — roadmap-planned (LLM/Workspace surface)
  'docs',
  'slides',
  'forms',
  'tasks',
  'people',
  'drive_activity',
  'business_profile',
  'youtube',
]

function unique(values: string[]): string[] {
  return Array.from(new Set(values))
}

async function appendGoogleAudit(client: string, action: GoogleCalendarAuditAction, detail?: string): Promise<void> {
  try {
    await appendGoogleCalendarAuditEvent(client, {
      action,
      actor: 'tool',
      source: 'tool_api',
      detail,
    })
  } catch {
    // best-effort audit logging only
  }
}

function splitScopes(raw: string | undefined): string[] {
  if (!raw) return []
  return raw.split(/[,\s]+/).map(s => s.trim()).filter(Boolean)
}

function appAccessMap(scopes: string[]): Record<GoogleAppKey, boolean> {
  const set = new Set(scopes)
  const out = {} as Record<GoogleAppKey, boolean>
  for (const app of GOOGLE_APP_DEFINITIONS) {
    if (app.scopes.length === 0) {
      out[app.key] = false
      continue
    }
    out[app.key] = app.scopes.every(scope => set.has(scope))
  }
  return out
}

function scopesForApps(apps: GoogleAppKey[]): string[] {
  const scopes = [...BASE_SCOPES]
  for (const key of apps) {
    const def = GOOGLE_APP_INDEX.get(key)
    if (!def) continue
    // Skip apps whose authMode isn't standard user OAuth. admin_oauth needs a
    // Workspace admin consent flow (separate). service_account uses GCP
    // credentials, not user OAuth, so requesting its scopes here is a no-op
    // at best and a Google rejection at worst.
    if (def.authMode !== 'oauth') continue
    scopes.push(...def.scopes)
  }
  return unique(scopes)
}

export function normalizeGoogleAppKeys(input: unknown): GoogleAppKey[] {
  if (!Array.isArray(input) || input.length === 0) {
    return [...DEFAULT_GOOGLE_APPS]
  }
  const picked: GoogleAppKey[] = []
  for (const raw of input) {
    if (typeof raw !== 'string') continue
    const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, '_').replace(/[^a-z0-9_]/g, '')
    const alias = GOOGLE_APP_KEY_ALIASES[normalized]
    const key = (alias ?? normalized) as GoogleAppKey
    if (!GOOGLE_APP_INDEX.has(key)) continue
    if (!picked.includes(key)) picked.push(key)
  }
  return picked.length > 0 ? picked : [...DEFAULT_GOOGLE_APPS]
}

export function listGoogleApps(): Array<{ key: GoogleAppKey; label: string; scopes: string[]; authMode: GoogleAppAuthMode; notes?: string }> {
  return GOOGLE_APP_DEFINITIONS.map(def => ({
    key: def.key,
    label: def.label,
    scopes: [...def.scopes],
    authMode: def.authMode,
    notes: def.notes,
  }))
}

interface GoogleCalendarTokenRecord {
  refreshToken: string
  accessToken?: string
  expiresAt?: string
  scope?: string
  tokenType?: string
  idToken?: string
  email?: string
  calendarId?: string
  requestedApps?: GoogleAppKey[]
  grantedScopes?: string[]
  connectedAt: string
  updatedAt: string
}

export interface GoogleCalendarConnectionStatus {
  connected: boolean
  email?: string
  calendarId?: string
  scope?: string
  expiresAt?: string
  connectedAt?: string
  updatedAt?: string
  hasRefreshToken: boolean
  requestedApps?: GoogleAppKey[]
  grantedScopes?: string[]
  appAccess?: Record<GoogleAppKey, boolean>
  availableApps?: Array<{ key: GoogleAppKey; label: string; authMode: GoogleAppAuthMode; requiredScopes: string[]; notes?: string }>
}

interface GoogleConfig {
  clientId: string
  clientSecret: string
  scopes: string[]
  requestedApps: GoogleAppKey[]
}

function getGoogleConfig(requestedAppsInput?: unknown): GoogleConfig {
  const clientId = process.env.GOOGLE_CLIENT_ID ?? process.env.NXFLO_GOOGLE_CLIENT_ID ?? ''
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET ?? process.env.NXFLO_GOOGLE_CLIENT_SECRET ?? ''
  const requestedApps = normalizeGoogleAppKeys(requestedAppsInput)
  const requestedScopes = scopesForApps(requestedApps)
  const rawScopes =
    process.env.GOOGLE_OAUTH_SCOPES ??
    process.env.NXFLO_GOOGLE_OAUTH_SCOPES ??
    process.env.GOOGLE_CALENDAR_SCOPES ??
    process.env.NXFLO_GOOGLE_CALENDAR_SCOPES
  const scopes = rawScopes
    ? unique([...splitScopes(rawScopes), ...requestedScopes])
    : requestedScopes

  if (!clientId || !clientSecret) {
    throw new Error('Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.')
  }

  return { clientId, clientSecret, scopes, requestedApps }
}

export function getGoogleOAuthRedirectUri(publicUrl: string): string {
  const configured = process.env.GOOGLE_OAUTH_REDIRECT_URI ?? process.env.NXFLO_GOOGLE_OAUTH_REDIRECT_URI
  if (configured?.trim()) return configured.trim()
  return `${publicUrl.replace(/\/+$/, '')}/api/integrations/google/calendar/callback`
}

function getIntegrationsDir(client: string): string {
  return join(getClientDir(client), 'integrations')
}

const GOOGLE_APPS_TOKEN_FILE = 'google_apps.json'
const GOOGLE_APPS_TOKEN_LEGACY = 'google_calendar.json'
const GOOGLE_APPS_TOKEN_PLATFORM = 'google_apps'

function googleAppsTokenPath(client: string): string {
  return join(getIntegrationsDir(client), GOOGLE_APPS_TOKEN_FILE)
}

function googleAppsLegacyTokenPath(client: string): string {
  return join(getIntegrationsDir(client), GOOGLE_APPS_TOKEN_LEGACY)
}

async function loadTokenRecordFromFile(client: string): Promise<GoogleCalendarTokenRecord | null> {
  const primaryPath = googleAppsTokenPath(client)
  const legacyPath = googleAppsLegacyTokenPath(client)

  const readFromPath = async (path: string): Promise<GoogleCalendarTokenRecord | null> => {
    try {
      const raw = await readFile(path, 'utf-8')
      return JSON.parse(raw) as GoogleCalendarTokenRecord
    } catch (error) {
      const fsError = error as NodeJS.ErrnoException
      if (fsError?.code === 'ENOENT') return null
      return null
    }
  }

  const primary = await readFromPath(primaryPath)
  if (primary) return primary
  return readFromPath(legacyPath)
}

async function loadTokenRecord(client: string): Promise<GoogleCalendarTokenRecord | null> {
  if (isPostgresStorageEnabled()) {
    const dbOutcome = await withStorageFallback<GoogleCalendarTokenRecord | null>({
      op: 'googleCalendarTokenLoad',
      opType: 'read',
      client,
      postgres: async () => {
        const record = await loadTokenFromDb(client, GOOGLE_APPS_TOKEN_PLATFORM)
        return record ? record as GoogleCalendarTokenRecord : null
      },
    })
    if (dbOutcome.ok && dbOutcome.value) {
      return dbOutcome.value
    }
  }

  const fileOutcome = await withStorageFallback<GoogleCalendarTokenRecord | null>({
    op: 'googleCalendarTokenLoad',
    opType: 'read',
    client,
    filesystem: async () => loadTokenRecordFromFile(client),
  })
  if (fileOutcome.ok && fileOutcome.value) {
    return fileOutcome.value
  }

  if (fileOutcome.ok && !fileOutcome.value) {
    return null
  }
  return null
}

async function saveTokenRecord(client: string, record: GoogleCalendarTokenRecord): Promise<void> {
  const filesystemOutcome = await withStorageFallback<void>({
    op: 'googleCalendarTokenSave',
    opType: 'write',
    client,
    filesystem: async () => {
      const dir = getIntegrationsDir(client)
      await mkdir(dir, { recursive: true })
      await writeFile(googleAppsTokenPath(client), JSON.stringify(record, null, 2), {
        encoding: 'utf-8',
        mode: 0o600,
      })
      return
    },
  })

  if (!filesystemOutcome.ok && !isPostgresStorageEnabled()) {
    return
  }

  if (isPostgresStorageEnabled()) {
    await withStorageFallback<void>({
      op: 'googleCalendarTokenSave',
      opType: 'write',
      client,
      postgres: async () => {
        await saveTokenInDb(client, GOOGLE_APPS_TOKEN_PLATFORM, record)
        return
      },
    })
  }
  invalidateManifestCache(client)
}

function decodeJwtPayload(idToken: string): Record<string, unknown> | null {
  const parts = idToken.split('.')
  if (parts.length < 2) return null
  const payload = parts[1]
  if (!payload) return null
  try {
    const padded = payload.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(payload.length / 4) * 4, '=')
    return JSON.parse(Buffer.from(padded, 'base64').toString('utf-8')) as Record<string, unknown>
  } catch {
    return null
  }
}

function isoFromExpiresIn(seconds: number | undefined): string | undefined {
  if (!seconds || Number.isNaN(seconds)) return undefined
  return new Date(Date.now() + seconds * 1000).toISOString()
}

function parseIso(value: string | undefined): number {
  if (!value) return 0
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : 0
}

async function tokenRequest(form: URLSearchParams): Promise<Record<string, unknown>> {
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  })
  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      parsed = { raw: text }
    }
  }
  if (!res.ok) {
    let err: string
    if (typeof parsed.error_description === 'string') {
      err = parsed.error_description
    } else if (typeof parsed.error === 'string') {
      err = parsed.error
    } else {
      err = `HTTP ${res.status}`
    }
    throw new Error(`Google token request failed: ${err}`)
  }
  return parsed
}

async function resolveEmailFromAccessToken(accessToken: string): Promise<string | undefined> {
  const res = await fetch(GOOGLE_USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!res.ok) return undefined
  const data = await res.json() as { email?: string }
  return typeof data.email === 'string' ? data.email : undefined
}

async function getValidAccessToken(client: string): Promise<{ token: string; record: GoogleCalendarTokenRecord }> {
  const cfg = getGoogleConfig()
  const record = await loadTokenRecord(client)
  if (!record || !record.refreshToken) {
    throw new Error('Google Calendar is not connected for this workspace.')
  }

  const now = Date.now()
  const expiry = parseIso(record.expiresAt)
  if (record.accessToken && expiry > now + 60_000) {
    return { token: record.accessToken, record }
  }

  const refreshed = await tokenRequest(new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: record.refreshToken,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
  }))

  const accessToken = typeof refreshed.access_token === 'string' ? refreshed.access_token : ''
  if (!accessToken) throw new Error('Google refresh did not return an access token.')

  const idToken = typeof refreshed.id_token === 'string' ? refreshed.id_token : undefined
  const jwtPayload = idToken ? decodeJwtPayload(idToken) : null
  const jwtEmail = typeof jwtPayload?.email === 'string' ? jwtPayload.email : undefined
  const resolvedEmail = jwtEmail ?? await resolveEmailFromAccessToken(accessToken) ?? record.email

  const next: GoogleCalendarTokenRecord = {
    ...record,
    accessToken,
    expiresAt: isoFromExpiresIn(Number(refreshed.expires_in ?? 0)),
    scope: typeof refreshed.scope === 'string' ? refreshed.scope : record.scope,
    tokenType: typeof refreshed.token_type === 'string' ? refreshed.token_type : record.tokenType,
    idToken: idToken ?? record.idToken,
    email: resolvedEmail,
    requestedApps: normalizeGoogleAppKeys(record.requestedApps),
    grantedScopes: splitScopes(typeof refreshed.scope === 'string' ? refreshed.scope : record.scope),
    updatedAt: new Date().toISOString(),
  }
  await saveTokenRecord(client, next)
  return { token: accessToken, record: next }
}

/**
 * Get a valid Google Apps access token for use by other integrations (GTM, etc.).
 * Handles auto-refresh if expired.
 */
export async function getGoogleAppsAccessToken(client: string): Promise<string> {
  const { token } = await getValidAccessToken(client)
  return token
}

type GoogleQueryValue = string | number | boolean | Array<string | number | boolean> | undefined | null

async function googleApiRequest(
  client: string,
  baseUrl: string,
  path: string,
  init: { method?: string; query?: Record<string, GoogleQueryValue>; body?: unknown } = {},
): Promise<Record<string, unknown>> {
  const { token } = await getValidAccessToken(client)
  const method = init.method ?? 'GET'
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(init.query ?? {})) {
    if (value === undefined || value === null || value === '') continue
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item === undefined || item === null || item === '') continue
        query.append(key, String(item))
      }
      continue
    }
    query.set(key, String(value))
  }

  const url = query.toString()
    ? `${baseUrl}${path}?${query.toString()}`
    : `${baseUrl}${path}`

  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  })
  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>
    } catch {
      parsed = { raw: text }
    }
  }
  if (!res.ok) {
    const msg = (parsed.error as { message?: string } | undefined)?.message
      ?? (parsed.error_description as string | undefined)
      ?? `HTTP ${res.status}`
    throw new Error(`Google API error: ${msg}`)
  }
  return parsed
}

async function calendarRequest(
  client: string,
  path: string,
  init: { method?: string; query?: Record<string, GoogleQueryValue>; body?: unknown } = {},
): Promise<Record<string, unknown>> {
  return googleApiRequest(client, GOOGLE_CALENDAR_API, path, init)
}

function eventStartValue(item: Record<string, unknown>): string {
  const start = item.start as Record<string, unknown> | undefined
  return String(start?.dateTime ?? start?.date ?? 'unknown time')
}

function formatEventLine(item: Record<string, unknown>): string {
  const summary = typeof item.summary === 'string' ? item.summary : '(untitled)'
  const start = eventStartValue(item)
  const endObj = item.end as Record<string, unknown> | undefined
  const end = String(endObj?.dateTime ?? endObj?.date ?? '')
  const location = typeof item.location === 'string' ? item.location : ''
  const htmlLink = typeof item.htmlLink === 'string' ? item.htmlLink : ''
  const bits = [`- ${summary}`, `start: ${start}`]
  if (end) bits.push(`end: ${end}`)
  if (location) bits.push(`location: ${location}`)
  if (htmlLink) bits.push(`link: ${htmlLink}`)
  return bits.join(' | ')
}

export function getGoogleCalendarAuthUrl(state: string, redirectUri: string, requestedAppsInput?: unknown): string {
  const cfg = getGoogleConfig(requestedAppsInput)
  const params = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    scope: cfg.scopes.join(' '),
    state,
  })
  return `${GOOGLE_OAUTH_URL}?${params.toString()}`
}

export async function exchangeGoogleCalendarCode(
  client: string,
  code: string,
  redirectUri: string,
  opts?: { requestedApps?: unknown },
): Promise<GoogleCalendarConnectionStatus> {
  const cfg = getGoogleConfig(opts?.requestedApps)
  const existing = await loadTokenRecord(client)
  const token = await tokenRequest(new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: cfg.clientId,
    client_secret: cfg.clientSecret,
    redirect_uri: redirectUri,
  }))

  const accessToken = typeof token.access_token === 'string' ? token.access_token : ''
  if (!accessToken) throw new Error('Google did not return an access token.')

  const refreshToken = typeof token.refresh_token === 'string'
    ? token.refresh_token
    : existing?.refreshToken
  if (!refreshToken) {
    throw new Error('Google did not return a refresh token. Revoke existing app access and reconnect.')
  }

  const idToken = typeof token.id_token === 'string' ? token.id_token : undefined
  const jwtPayload = idToken ? decodeJwtPayload(idToken) : null
  const jwtEmail = typeof jwtPayload?.email === 'string' ? jwtPayload.email : undefined
  const resolvedEmail = jwtEmail ?? await resolveEmailFromAccessToken(accessToken) ?? existing?.email
  const scope = typeof token.scope === 'string' ? token.scope : cfg.scopes.join(' ')
  const grantedScopes = splitScopes(scope)

  const next: GoogleCalendarTokenRecord = {
    refreshToken,
    accessToken,
    expiresAt: isoFromExpiresIn(Number(token.expires_in ?? 0)),
    scope,
    tokenType: typeof token.token_type === 'string' ? token.token_type : 'Bearer',
    idToken,
    email: resolvedEmail,
    calendarId: existing?.calendarId ?? 'primary',
    requestedApps: cfg.requestedApps,
    grantedScopes,
    connectedAt: existing?.connectedAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  await saveTokenRecord(client, next)
  return getGoogleCalendarConnectionStatus(client)
}

export async function getGoogleCalendarConnectionStatus(client: string): Promise<GoogleCalendarConnectionStatus> {
  const record = await loadTokenRecord(client)
  const availableApps = GOOGLE_APP_DEFINITIONS.map(app => ({
    key: app.key,
    label: app.label,
    authMode: app.authMode,
    requiredScopes: [...app.scopes],
    notes: app.notes,
  }))
  if (!record) {
    return {
      connected: false,
      hasRefreshToken: false,
      requestedApps: [...DEFAULT_GOOGLE_APPS],
      grantedScopes: [],
      appAccess: appAccessMap([]),
      availableApps,
    }
  }
  const grantedScopes = Array.isArray(record.grantedScopes) && record.grantedScopes.length > 0
    ? unique(record.grantedScopes.filter((scope): scope is string => typeof scope === 'string' && scope.trim().length > 0))
    : splitScopes(record.scope)
  const requestedApps = normalizeGoogleAppKeys(record.requestedApps)
  return {
    connected: true,
    email: record.email,
    calendarId: record.calendarId ?? 'primary',
    scope: record.scope,
    expiresAt: record.expiresAt,
    connectedAt: record.connectedAt,
    updatedAt: record.updatedAt,
    hasRefreshToken: Boolean(record.refreshToken),
    requestedApps,
    grantedScopes,
    appAccess: appAccessMap(grantedScopes),
    availableApps,
  }
}

export async function disconnectGoogleCalendar(client: string): Promise<boolean> {
  let deleted = false
  const fsOutcome = await withStorageFallback<boolean>({
    op: 'googleCalendarTokenDelete',
    opType: 'delete',
    client,
    filesystem: async () => {
      let removed = false
      try {
        await unlink(googleAppsTokenPath(client))
        removed = true
      } catch (error) {
        const fsError = error as NodeJS.ErrnoException
        if (fsError?.code !== 'ENOENT') throw error
      }
      try {
        await unlink(googleAppsLegacyTokenPath(client))
        removed = true
      } catch (error) {
        const fsError = error as NodeJS.ErrnoException
        if (fsError?.code !== 'ENOENT') throw error
      }
      return removed
    },
  })
  if (fsOutcome.ok && fsOutcome.value) {
    deleted = true
  }

  if (isPostgresStorageEnabled()) {
    const pgOutcome = await withStorageFallback<boolean>({
      op: 'googleCalendarTokenDelete',
      opType: 'delete',
      client,
      postgres: async () => {
        return deleteTokenFromDb(client, GOOGLE_APPS_TOKEN_PLATFORM)
      },
    })
    if (pgOutcome.ok && pgOutcome.value) {
      deleted = true
    }
  }

  invalidateManifestCache(client)
  return deleted
}

export async function listGoogleCalendarEvents(client: string, input: Record<string, unknown>): Promise<string> {
  const calendarId = typeof input.calendarId === 'string' && input.calendarId.trim() ? input.calendarId.trim() : 'primary'
  const data = await calendarRequest(client, `/calendars/${encodeURIComponent(calendarId)}/events`, {
    query: {
      timeMin: typeof input.timeMin === 'string' ? input.timeMin : new Date().toISOString(),
      timeMax: typeof input.timeMax === 'string' ? input.timeMax : undefined,
      maxResults: typeof input.maxResults === 'number' ? Math.max(1, Math.min(50, Math.floor(input.maxResults))) : 10,
      q: typeof input.query === 'string' ? input.query : undefined,
      singleEvents: 'true',
      orderBy: 'startTime',
    },
  })

  const items = Array.isArray(data.items) ? data.items as Record<string, unknown>[] : []
  if (items.length === 0) return 'No upcoming calendar events found for the requested window.'
  return items.map(formatEventLine).join('\n')
}

export async function createGoogleCalendarEvent(client: string, input: Record<string, unknown>): Promise<string> {
  const summary = typeof input.summary === 'string' ? input.summary.trim() : ''
  const start = typeof input.start === 'string' ? input.start.trim() : ''
  const end = typeof input.end === 'string' ? input.end.trim() : ''
  if (!summary || !start || !end) {
    throw new Error('google_calendar_create_event requires summary, start, and end.')
  }

  const calendarId = typeof input.calendarId === 'string' && input.calendarId.trim() ? input.calendarId.trim() : 'primary'
  const timeZone = typeof input.timeZone === 'string' && input.timeZone.trim() ? input.timeZone.trim() : 'UTC'
  const attendees = Array.isArray(input.attendees)
    ? input.attendees
        .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
        .map(email => ({ email }))
    : []

  const created = await calendarRequest(client, `/calendars/${encodeURIComponent(calendarId)}/events`, {
    method: 'POST',
    body: {
      summary,
      description: typeof input.description === 'string' ? input.description : undefined,
      location: typeof input.location === 'string' ? input.location : undefined,
      start: { dateTime: start, timeZone },
      end: { dateTime: end, timeZone },
      attendees: attendees.length > 0 ? attendees : undefined,
    },
  })

  const id = typeof created.id === 'string' ? created.id : 'unknown'
  const link = typeof created.htmlLink === 'string' ? created.htmlLink : ''
  const result = [`Created event "${summary}" (id: ${id}).`]
  if (link) result.push(`View: ${link}`)
  return result.join('\n')
}

export async function getGoogleCalendarFreeBusy(client: string, input: Record<string, unknown>): Promise<string> {
  const timeMin = typeof input.timeMin === 'string' ? input.timeMin.trim() : ''
  const timeMax = typeof input.timeMax === 'string' ? input.timeMax.trim() : ''
  if (!timeMin || !timeMax) {
    throw new Error('google_calendar_freebusy requires timeMin and timeMax.')
  }

  const calendarIds = Array.isArray(input.calendarIds)
    ? input.calendarIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : ['primary']
  const timeZone = typeof input.timeZone === 'string' && input.timeZone.trim() ? input.timeZone.trim() : 'UTC'

  const data = await calendarRequest(client, '/freeBusy', {
    method: 'POST',
    body: {
      timeMin,
      timeMax,
      timeZone,
      items: calendarIds.map(id => ({ id })),
    },
  })

  const calendars = data.calendars as Record<string, { busy?: Array<{ start: string; end: string }> }> | undefined
  if (!calendars || Object.keys(calendars).length === 0) {
    return 'No busy blocks returned for the requested calendars.'
  }

  const lines: string[] = []
  for (const [id, cal] of Object.entries(calendars)) {
    const busy = Array.isArray(cal?.busy) ? cal.busy : []
    if (busy.length === 0) {
      lines.push(`- ${id}: free for the entire requested window`)
      continue
    }
    for (const slot of busy) {
      lines.push(`- ${id}: busy from ${slot.start} to ${slot.end}`)
    }
  }
  return lines.join('\n')
}

function gmailHeader(payload: Record<string, unknown> | undefined, name: string): string {
  if (!payload) return ''
  const headers = Array.isArray(payload.headers) ? payload.headers as Array<Record<string, unknown>> : []
  const target = name.toLowerCase()
  for (const header of headers) {
    const headerName = typeof header.name === 'string' ? header.name.toLowerCase() : ''
    if (headerName !== target) continue
    return typeof header.value === 'string' ? header.value : ''
  }
  return ''
}

function shortText(value: string, max = 140): string {
  const clean = value.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1)}…`
}

export async function listGoogleGmailMessages(client: string, input: Record<string, unknown>): Promise<string> {
  const maxResults = typeof input.maxResults === 'number'
    ? Math.max(1, Math.min(25, Math.floor(input.maxResults)))
    : 10
  const query = typeof input.query === 'string' ? input.query.trim() : ''
  const labels = Array.isArray(input.labels)
    ? input.labels.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    : []

  const listed = await googleApiRequest(client, GOOGLE_GMAIL_API, '/users/me/messages', {
    query: {
      maxResults,
      q: query || undefined,
      labelIds: labels.length > 0 ? labels : undefined,
    },
  })
  const messages = Array.isArray(listed.messages) ? listed.messages as Array<Record<string, unknown>> : []
  if (messages.length === 0) {
    await appendGoogleAudit(client, 'gmail_list_messages', `query=${query || '-'} labels=${labels.join(',') || '-'} count=0`)
    return 'No Gmail messages matched the requested filters.'
  }

  const details = await Promise.all(messages.map(async (message) => {
    const id = typeof message.id === 'string' ? message.id : ''
    if (!id) return null
    const full = await googleApiRequest(client, GOOGLE_GMAIL_API, `/users/me/messages/${encodeURIComponent(id)}`, {
      query: {
        format: 'metadata',
        metadataHeaders: ['From', 'Subject', 'Date'],
      },
    })
    return full
  }))

  const lines: string[] = []
  for (const detail of details) {
    if (!detail) continue
    const id = typeof detail.id === 'string' ? detail.id : 'unknown'
    const snippet = shortText(typeof detail.snippet === 'string' ? detail.snippet : '')
    const payload = detail.payload as Record<string, unknown> | undefined
    const from = gmailHeader(payload, 'From') || 'unknown'
    const subject = gmailHeader(payload, 'Subject') || '(no subject)'
    const date = gmailHeader(payload, 'Date') || 'unknown date'
    const bits = [`- ${subject}`, `from: ${from}`, `date: ${date}`, `id: ${id}`]
    if (snippet) bits.push(`snippet: ${snippet}`)
    lines.push(bits.join(' | '))
  }
  if (lines.length === 0) {
    await appendGoogleAudit(client, 'gmail_list_messages', `query=${query || '-'} labels=${labels.join(',') || '-'} count=0`)
    return 'No readable Gmail message metadata was returned.'
  }
  await appendGoogleAudit(client, 'gmail_list_messages', `query=${query || '-'} labels=${labels.join(',') || '-'} count=${lines.length}`)
  return lines.join('\n')
}

export async function listGoogleDriveFiles(client: string, input: Record<string, unknown>): Promise<string> {
  const pageSize = typeof input.pageSize === 'number'
    ? Math.max(1, Math.min(100, Math.floor(input.pageSize)))
    : 20
  const query = typeof input.query === 'string' ? input.query.trim() : ''
  const sharedWithMe = input.sharedWithMe === true
  const queryParts: string[] = []
  if (query) queryParts.push(`(${query})`)
  if (sharedWithMe) queryParts.push('sharedWithMe')
  const driveQuery = queryParts.length > 0 ? queryParts.join(' and ') : undefined

  const data = await googleApiRequest(client, GOOGLE_DRIVE_API, '/files', {
    query: {
      pageSize,
      q: driveQuery,
      orderBy: 'modifiedTime desc',
      fields: 'files(id,name,mimeType,webViewLink,modifiedTime,owners(displayName,emailAddress))',
    },
  })
  const files = Array.isArray(data.files) ? data.files as Array<Record<string, unknown>> : []
  if (files.length === 0) {
    await appendGoogleAudit(client, 'drive_list_files', `query=${query || '-'} sharedWithMe=${sharedWithMe} count=0`)
    return 'No Google Drive files matched the requested filters.'
  }

  const lines: string[] = []
  for (const file of files) {
    const id = typeof file.id === 'string' ? file.id : 'unknown'
    const name = typeof file.name === 'string' ? file.name : '(untitled)'
    const mimeType = typeof file.mimeType === 'string' ? file.mimeType : 'unknown'
    const modified = typeof file.modifiedTime === 'string' ? file.modifiedTime : 'unknown'
    const link = typeof file.webViewLink === 'string' ? file.webViewLink : ''
    const owners = Array.isArray(file.owners) ? file.owners as Array<Record<string, unknown>> : []
    const firstOwner = owners[0]
    let owner = 'unknown'
    if (firstOwner) {
      if (typeof firstOwner.displayName === 'string') {
        owner = firstOwner.displayName
      } else if (typeof firstOwner.emailAddress === 'string') {
        owner = firstOwner.emailAddress
      }
    }
    const bits = [`- ${name}`, `mime: ${mimeType}`, `owner: ${owner}`, `modified: ${modified}`, `id: ${id}`]
    if (link) bits.push(`link: ${link}`)
    lines.push(bits.join(' | '))
  }
  await appendGoogleAudit(client, 'drive_list_files', `query=${query || '-'} sharedWithMe=${sharedWithMe} count=${lines.length}`)
  return lines.join('\n')
}

export async function readGoogleSheetsValues(client: string, input: Record<string, unknown>): Promise<string> {
  const spreadsheetId = typeof input.spreadsheetId === 'string' ? input.spreadsheetId.trim() : ''
  if (!spreadsheetId) {
    throw new Error('google_sheets_read_values requires spreadsheetId.')
  }
  const range = typeof input.range === 'string' && input.range.trim()
    ? input.range.trim()
    : 'A1:Z50'
  const majorDimension = input.majorDimension === 'COLUMNS' ? 'COLUMNS' : 'ROWS'
  let valueRenderOption: 'UNFORMATTED_VALUE' | 'FORMULA' | 'FORMATTED_VALUE' = 'FORMATTED_VALUE'
  if (input.valueRenderOption === 'UNFORMATTED_VALUE') {
    valueRenderOption = 'UNFORMATTED_VALUE'
  } else if (input.valueRenderOption === 'FORMULA') {
    valueRenderOption = 'FORMULA'
  }

  const data = await googleApiRequest(
    client,
    GOOGLE_SHEETS_API,
    `/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
    {
      query: {
        majorDimension,
        valueRenderOption,
      },
    },
  )

  const values = Array.isArray(data.values) ? data.values as Array<Array<unknown>> : []
  if (values.length === 0) {
    await appendGoogleAudit(client, 'sheets_read_values', `spreadsheetId=${spreadsheetId} range=${range} rows=0`)
    return `No values found for spreadsheet ${spreadsheetId} in range ${range}.`
  }

  const maxRows = 25
  const rows = values.slice(0, maxRows)
  const lines: string[] = [`Sheet ${spreadsheetId} | range ${range} | dimension ${majorDimension}`]
  for (const row of rows) {
    const cells = Array.isArray(row) ? row.map(cell => String(cell ?? '')).join(' | ') : String(row ?? '')
    lines.push(`- ${cells}`)
  }
  if (values.length > maxRows) {
    lines.push(`... ${values.length - maxRows} more rows omitted.`)
  }
  await appendGoogleAudit(client, 'sheets_read_values', `spreadsheetId=${spreadsheetId} range=${range} rows=${values.length}`)
  return lines.join('\n')
}

function toBase64UrlUtf8(input: string): string {
  return Buffer.from(input, 'utf-8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
}

function coerceAddressList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      .map(v => v.trim())
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return [value.trim()]
  }
  return []
}

export async function sendGoogleGmailMessage(client: string, input: Record<string, unknown>): Promise<string> {
  const toList = coerceAddressList(input.to)
  const ccList = coerceAddressList(input.cc)
  const bccList = coerceAddressList(input.bcc)

  const subject = typeof input.subject === 'string' ? input.subject.trim() : ''
  const textBody = typeof input.textBody === 'string' ? input.textBody : ''
  const htmlBody = typeof input.htmlBody === 'string' ? input.htmlBody : ''
  if (toList.length === 0) {
    throw new Error('google_gmail_send_message requires at least one recipient in "to".')
  }
  if (!subject) {
    throw new Error('google_gmail_send_message requires "subject".')
  }
  if (!textBody && !htmlBody) {
    throw new Error('google_gmail_send_message requires "textBody" or "htmlBody".')
  }

  const lines: string[] = []
  lines.push(`To: ${toList.join(', ')}`)
  if (ccList.length > 0) lines.push(`Cc: ${ccList.join(', ')}`)
  if (bccList.length > 0) lines.push(`Bcc: ${bccList.join(', ')}`)
  lines.push(`Subject: ${subject}`)
  lines.push('MIME-Version: 1.0')
  if (htmlBody) {
    lines.push('Content-Type: text/html; charset="UTF-8"')
    lines.push('')
    lines.push(htmlBody)
  } else {
    lines.push('Content-Type: text/plain; charset="UTF-8"')
    lines.push('')
    lines.push(textBody)
  }

  const raw = toBase64UrlUtf8(lines.join('\r\n'))
  const sent = await googleApiRequest(client, GOOGLE_GMAIL_API, '/users/me/messages/send', {
    method: 'POST',
    body: { raw },
  })
  const id = typeof sent.id === 'string' ? sent.id : 'unknown'
  const threadId = typeof sent.threadId === 'string' ? sent.threadId : 'unknown'
  await appendGoogleAudit(client, 'gmail_send_message', `to=${toList.join(',')} subject=${shortText(subject, 80)} id=${id}`)
  return `Gmail message sent. id=${id} threadId=${threadId}`
}

export async function createGoogleDriveFile(client: string, input: Record<string, unknown>): Promise<string> {
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) {
    throw new Error('google_drive_create_file requires "name".')
  }
  const mimeType = typeof input.mimeType === 'string' && input.mimeType.trim()
    ? input.mimeType.trim()
    : 'text/plain'
  const folderId = typeof input.folderId === 'string' && input.folderId.trim() ? input.folderId.trim() : ''
  const description = typeof input.description === 'string' ? input.description : ''
  const content = typeof input.content === 'string' ? input.content : ''

  const body: Record<string, unknown> = {
    name,
    mimeType,
  }
  if (folderId) body.parents = [folderId]
  if (description) body.description = shortText(description, 1024)
  if (content) body.contentHints = { indexableText: shortText(content, 4096) }

  const created = await googleApiRequest(client, GOOGLE_DRIVE_API, '/files', {
    method: 'POST',
    query: {
      fields: 'id,name,mimeType,webViewLink,webContentLink,createdTime',
    },
    body,
  })

  const id = typeof created.id === 'string' ? created.id : 'unknown'
  const webViewLink = typeof created.webViewLink === 'string' ? created.webViewLink : ''
  await appendGoogleAudit(client, 'drive_create_file', `name=${shortText(name, 80)} id=${id}`)
  return [
    `Google Drive file created: ${name}`,
    `id: ${id}`,
    webViewLink ? `link: ${webViewLink}` : '',
  ].filter(Boolean).join('\n')
}

export async function writeGoogleSheetsValues(client: string, input: Record<string, unknown>): Promise<string> {
  const spreadsheetId = typeof input.spreadsheetId === 'string' ? input.spreadsheetId.trim() : ''
  const range = typeof input.range === 'string' ? input.range.trim() : ''
  if (!spreadsheetId || !range) {
    throw new Error('google_sheets_write_values requires spreadsheetId and range.')
  }
  const valuesRaw = input.values
  if (!Array.isArray(valuesRaw) || valuesRaw.length === 0 || !valuesRaw.every(row => Array.isArray(row))) {
    throw new Error('google_sheets_write_values requires "values" as a non-empty 2D array.')
  }
  const values = (valuesRaw as unknown[][]).map(row => row.map(cell => (cell === null || cell === undefined) ? '' : String(cell)))
  const majorDimension = input.majorDimension === 'COLUMNS' ? 'COLUMNS' : 'ROWS'
  const valueInputOption = input.valueInputOption === 'USER_ENTERED' ? 'USER_ENTERED' : 'RAW'

  const result = await googleApiRequest(
    client,
    GOOGLE_SHEETS_API,
    `/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`,
    {
      method: 'PUT',
      query: {
        valueInputOption,
      },
      body: {
        majorDimension,
        values,
      },
    },
  )

  const updatedRange = typeof result.updatedRange === 'string' ? result.updatedRange : range
  const updatedRows = typeof result.updatedRows === 'number' ? result.updatedRows : values.length
  const fallbackColumnCount = Array.isArray(values[0]) ? values[0].length : 0
  const updatedColumns = typeof result.updatedColumns === 'number' ? result.updatedColumns : fallbackColumnCount
  await appendGoogleAudit(client, 'sheets_write_values', `spreadsheetId=${spreadsheetId} range=${updatedRange} rows=${updatedRows}`)
  return `Google Sheets updated: range=${updatedRange}, rows=${updatedRows}, columns=${updatedColumns}, inputOption=${valueInputOption}`
}

export async function triggerGoogleCalendarSyncFunction(client: string, input: Record<string, unknown>): Promise<string> {
  const endpoint =
    process.env.GOOGLE_CALENDAR_SYNC_FUNCTION_URL ??
    process.env.NXFLO_GOOGLE_CALENDAR_SYNC_FUNCTION_URL ??
    process.env.GOOGLE_CLOUD_FUNCTION_URL

  if (!endpoint) {
    return 'Cloud Function sync endpoint is not configured. Set GOOGLE_CALENDAR_SYNC_FUNCTION_URL.'
  }

  const authToken =
    process.env.GOOGLE_CALENDAR_SYNC_FUNCTION_TOKEN ??
    process.env.NXFLO_GOOGLE_CALENDAR_SYNC_FUNCTION_TOKEN ??
    process.env.GOOGLE_CLOUD_FUNCTION_TOKEN

  const payload = {
    client,
    requestedAt: new Date().toISOString(),
    requestId: createHash('sha1').update(`${client}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 16),
    ...input,
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    },
    body: JSON.stringify(payload),
  })

  const text = await res.text()
  if (!res.ok) {
    throw new Error(`Cloud Function call failed (HTTP ${res.status}): ${text.slice(0, 400)}`)
  }

  if (!text) return 'Cloud Function sync triggered successfully.'
  return `Cloud Function sync triggered:\n${text.slice(0, 1200)}`
}
