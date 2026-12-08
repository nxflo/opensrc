import { useEffect, useMemo, useState, type CSSProperties } from "react"
import { SocialIcon } from "./SocialIcon.js"
import { GoogleAiCard } from "./GoogleAiCard.js"

const CSRF_HEADER = 'X-NXFLO-CSRF'
const CSRF_VALUE = '1'

interface Platform {
  name: string
  slug: string
  path?: string
  appKey?: string
  connected: boolean
  configured?: boolean
  setupState?: 'ready_to_connect' | 'credentials_missing'
  setupMessage?: string
  account?: string
  lastSync?: string
  appId?: string
  graphApiVersion?: string
  techProviderTokenConfigured?: boolean
}

interface GoogleAppsStatus {
  connected: boolean
  email?: string
  calendarId?: string
  expiresAt?: string
  connectedAt?: string
  updatedAt?: string
  requestedApps?: string[]
  grantedScopes?: string[]
  appAccess?: Record<string, boolean>
}

interface CalendarAuditEvent {
  at: string
  action: string
  actor?: string
  source?: string
  email?: string
  detail?: string
}

interface CalendarLink {
  title: string
  href: string
  start?: string
  end?: string
  location?: string
}

interface WordPressStatus {
  connected: boolean
  account?: string
  baseUrl?: string
  username?: string
}

const initialAdPlatforms: Platform[] = [
  { slug: "adcp", name: "ADCP", connected: false },
  { slug: "meta", name: "Meta", connected: false },
  { slug: "google-ads", name: "Google Ads", connected: false },
  { slug: "tiktok", name: "TikTok", connected: false },
  { slug: "pinterest", name: "Pinterest", connected: false },
  { slug: "linkedin", name: "LinkedIn", connected: false },
  { slug: "snapchat", name: "Snapchat", connected: false },
]

const initialGoogleWorkspace: Platform[] = [
  { slug: "google-gmail", path: "google/apps", appKey: "gmail", name: "Gmail", connected: false },
  { slug: "google-drive", path: "google/apps", appKey: "drive", name: "Drive", connected: false },
  { slug: "google-sheets", path: "google/apps", appKey: "sheets", name: "Sheets", connected: false },
  { slug: "google-adsense", path: "google/apps", appKey: "adsense", name: "AdSense", connected: false },
]

const oauthResultLabels = [
  ["gcal", "Google apps"],
  ["gcloud", "Google Cloud"],
  ["meta", "Meta Ads"],
  ["adcp", "ADCP"],
  ["google-ads", "Google Ads"],
  ["tiktok", "TikTok Ads"],
  ["pinterest", "Pinterest Ads"],
  ["linkedin", "LinkedIn Ads"],
  ["snapchat", "Snapchat Ads"],
  ["meta-pages", "Meta Pages + Instagram"],
] as const

const panelStyle: CSSProperties = {
  backgroundColor: "var(--aw-bg-container)",
  border: "1px solid var(--aw-line)",
  borderRadius: 4,
}

const labelStyle: CSSProperties = {
  fontFamily: "var(--aw-font)",
  fontSize: 11,
  fontWeight: 700,
  color: "var(--aw-text-secondary)",
  letterSpacing: "0.04em",
  textTransform: "uppercase",
}

const inputStyle: CSSProperties = {
  width: "100%",
  height: 28,
  background: "var(--aw-bg-input)",
  border: "1px solid var(--aw-line)",
  borderRadius: 2,
  color: "var(--aw-text)",
  fontFamily: "var(--aw-font)",
  fontSize: 12,
  padding: "0 8px",
  outline: "none",
}

const primaryButton: CSSProperties = {
  backgroundColor: "var(--aw-orange)",
  border: "1px solid var(--aw-orange)",
  borderRadius: 2,
  color: "#ffffff",
  fontFamily: "var(--aw-font)",
  fontSize: 12,
  fontWeight: 500,
  cursor: "pointer",
  padding: "5px 14px",
  height: 28,
}

const secondaryButton: CSSProperties = {
  backgroundColor: "var(--aw-bg-input)",
  border: "1px solid var(--aw-line-strong)",
  borderRadius: 2,
  color: "var(--aw-text)",
  fontFamily: "var(--aw-font)",
  fontSize: 12,
  fontWeight: 500,
  cursor: "pointer",
  padding: "5px 14px",
  height: 28,
}

const dangerButton: CSSProperties = {
  backgroundColor: "transparent",
  border: "1px solid transparent",
  borderRadius: 2,
  color: "var(--aw-status-error)",
  fontFamily: "var(--aw-font)",
  fontSize: 12,
  fontWeight: 500,
  padding: "5px 14px",
  height: 28,
  cursor: "pointer",
}

const disabledButton: CSSProperties = {
  ...secondaryButton,
  cursor: "not-allowed",
  opacity: 0.58,
}

function currentReturnTo(): string {
  return `${window.location.pathname}${window.location.search}`
}

function statusDot(connected: boolean): CSSProperties {
  return {
    width: 7,
    height: 7,
    backgroundColor: connected ? "var(--aw-status-success)" : "var(--aw-text-disabled)",
    borderRadius: "50%",
    flexShrink: 0,
  }
}

function platformStatusLabel(platform: Platform): string {
  if (platform.connected) return platform.configured === false ? 'connected, config missing' : 'connected'
  if (platform.configured === false) return 'credentials missing'
  if (platform.configured === true) return 'ready to connect'
  return 'not connected'
}

function platformStatusColor(platform: Platform): string {
  if (platform.connected) return 'var(--aw-status-success)'
  if (platform.configured === false) return 'var(--aw-status-error)'
  if (platform.configured === true) return 'var(--aw-status-warning)'
  return 'var(--aw-text-secondary)'
}

function platformDetail(platform: Platform): string {
  if (platform.setupMessage) return platform.setupMessage
  if (platform.account) return platform.account
  if (platform.configured === true && !platform.connected) return `${platform.name} credentials ready`
  return `${platform.name} not connected`
}

function canStartConnect(platform: Platform): boolean {
  return platform.connected || platform.configured !== false
}

function connectButtonLabel(platform: Platform): string {
  if (platform.connected) return 'manage'
  if (platform.configured === false) return 'needs config'
  return 'connect'
}

function metaProviderLabel(platform: Platform, data: { appId?: string; graphApiVersion?: string; techProviderTokenConfigured?: boolean }): string | undefined {
  if (platform.slug !== 'meta') return undefined
  const parts: string[] = []
  if (data.appId) parts.push(`app ${data.appId}`)
  if (data.graphApiVersion) parts.push(data.graphApiVersion)
  if (data.techProviderTokenConfigured) parts.push('tech provider token ready')
  return parts.length > 0 ? parts.join(' · ') : undefined
}

function connectButtonStyle(platform: Platform): CSSProperties {
  if (!canStartConnect(platform)) return disabledButton
  if (platform.connected) return secondaryButton
  return primaryButton
}

function noticePanelStyle(tone: "success" | "error" | "info"): CSSProperties {
  if (tone === "success") {
    return {
      ...panelStyle,
      borderColor: "rgba(78,201,176,0.42)",
      background: "rgba(78,201,176,0.08)",
    }
  }
  if (tone === "error") {
    return {
      ...panelStyle,
      borderColor: "rgba(244,135,113,0.42)",
      background: "rgba(244,135,113,0.08)",
    }
  }
  return {
    ...panelStyle,
    borderColor: "var(--aw-line-strong)",
    background: "var(--aw-bg-container)",
  }
}

function noticeTitleColor(tone: "success" | "error" | "info"): string {
  if (tone === "success") return "var(--aw-status-success)"
  if (tone === "error") return "var(--aw-status-error)"
  return "var(--aw-text-strong)"
}

function calendarConnectionLabel(calendarConnected: boolean, googleConnected: boolean | undefined): string {
  if (calendarConnected) return "calendar connected"
  if (googleConnected) return "google connected, calendar missing"
  return "not connected"
}

function toLocalInputValue(offsetHours: number): string {
  const d = new Date(Date.now() + offsetHours * 60 * 60 * 1000)
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function toIso(value: string): string {
  if (!value.trim()) return ''
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value.trim() : parsed.toISOString()
}

function safeCalendarHref(value: string): string | null {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

function parseCalendarLinks(output: string): CalendarLink[] {
  const links: CalendarLink[] = []
  for (const rawLine of output.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue

    if (line.startsWith('- ') && line.includes('link: ')) {
      const parts = line.slice(2).split('|').map(part => part.trim())
      const title = parts[0] || 'Calendar event'
      const detail = new Map<string, string>()
      for (const part of parts.slice(1)) {
        const idx = part.indexOf(':')
        if (idx > 0) detail.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim())
      }
      const href = safeCalendarHref(detail.get('link') ?? '')
      if (href) {
        links.push({
          title,
          href,
          start: detail.get('start'),
          end: detail.get('end'),
          location: detail.get('location'),
        })
      }
      continue
    }

    const viewMatch = line.match(/^View:\s+(https?:\/\/\S+)/)
    if (viewMatch) {
      const href = safeCalendarHref(viewMatch[1])
      if (href) links.push({ title: 'Open event in Google Calendar', href })
    }
  }
  return links
}

function outputWithoutCalendarLinks(output: string): string {
  return output
    .split('\n')
    .filter(line => !line.trim().startsWith('View: '))
    .map(line => line.replace(/\s+\|\s+link:\s+https?:\/\/\S+/, ''))
    .join('\n')
    .trim()
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: {
      [CSRF_HEADER]: CSRF_VALUE,
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  })
  if (!res.ok) {
    let message = `${res.status}: ${res.statusText}`
    try {
      const body = await res.json() as { error?: string }
      if (body.error) message = body.error
    } catch {
      // keep status text
    }
    throw new Error(message)
  }
  return await res.json() as T
}

export function Integrations() {
  const [adPlatforms, setAdPlatforms] = useState(initialAdPlatforms)
  const [googleWorkspace, setGoogleWorkspace] = useState(initialGoogleWorkspace)
  const [connectNotice, setConnectNotice] = useState<{ tone: "success" | "error" | "info"; title: string; message?: string } | null>(null)
  const [calendarStatus, setCalendarStatus] = useState<GoogleAppsStatus | null>(null)
  const [calendarBusy, setCalendarBusy] = useState<string | null>(null)
  const [calendarError, setCalendarError] = useState<string | null>(null)
  const [calendarOutput, setCalendarOutput] = useState<string>('')
  const [auditEvents, setAuditEvents] = useState<CalendarAuditEvent[]>([])
  const [eventForm, setEventForm] = useState({
    summary: '',
    start: toLocalInputValue(24),
    end: toLocalInputValue(25),
    attendees: '',
    location: '',
    description: '',
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  })
  const [wp, setWp] = useState<WordPressStatus>({ connected: false })
  const [wpForm, setWpForm] = useState({ base_url: '', username: '', app_password: '' })
  const [wpBusy, setWpBusy] = useState(false)
  const [wpError, setWpError] = useState<string | null>(null)

  const calendarConnected = Boolean(calendarStatus?.connected && calendarStatus.appAccess?.calendar)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    let found = false
    for (const [key, label] of oauthResultLabels) {
      const value = params.get(key)
      if (!value) continue
      const message = params.get(`${key}_message`) ?? undefined
      setConnectNotice({
        tone: value === "connected" ? "success" : "error",
        title: value === "connected" ? `${label} connected.` : `${label} connection failed.`,
        message,
      })
      params.delete(key)
      params.delete(`${key}_message`)
      found = true
      if (value === "connected") void refreshStatuses()
      break
    }
    if (!found) return
    for (const [key] of oauthResultLabels) {
      params.delete(key)
      params.delete(`${key}_message`)
    }
    const next = params.toString()
    window.history.replaceState({}, "", `${window.location.pathname}${next ? `?${next}` : ""}`)
  }, [])

  async function refreshWp() {
    try {
      const data = await requestJson<WordPressStatus>('/api/integrations/wordpress/status')
      setWp(data)
    } catch {
      // noop
    }
  }

  async function refreshStatuses() {
    async function loadStatus(platforms: Platform[]) {
      const updates: Platform[] = []
      for (const platform of platforms) {
        try {
          const route = platform.path ?? platform.slug
          const data = await requestJson<GoogleAppsStatus & {
            account?: string
            lastSync?: string
            configured?: boolean
            setupState?: Platform['setupState']
            setupMessage?: string
            buyerUrl?: string
            label?: string
            appId?: string
            graphApiVersion?: string
            techProviderTokenConfigured?: boolean
          }>(`/api/integrations/${route}/status`)
          const connected = platform.appKey
            ? Boolean(data.connected && data.appAccess?.[platform.appKey])
            : Boolean(data.connected)
          const providerLabel = metaProviderLabel(platform, data)
          updates.push({
            ...platform,
            connected,
            configured: data.configured,
            setupState: data.setupState,
            setupMessage: data.setupMessage,
            account: data.email ?? data.account ?? data.label ?? data.buyerUrl ?? providerLabel ?? platform.account,
            lastSync: data.updatedAt ?? data.lastSync ?? platform.lastSync,
            appId: data.appId ?? platform.appId,
            graphApiVersion: data.graphApiVersion ?? platform.graphApiVersion,
            techProviderTokenConfigured: data.techProviderTokenConfigured ?? platform.techProviderTokenConfigured,
          })
          if (route === 'google/apps' || route === 'google/calendar') {
            setCalendarStatus(data)
          }
        } catch {
          updates.push(platform)
        }
      }
      return updates
    }

    const [nextAdPlatforms, nextGoogleWorkspace, googleStatus] = await Promise.all([
      loadStatus(initialAdPlatforms),
      loadStatus(initialGoogleWorkspace),
      requestJson<GoogleAppsStatus>('/api/integrations/google/calendar/status').catch(() => null),
    ])

    setAdPlatforms(nextAdPlatforms)
    setGoogleWorkspace(nextGoogleWorkspace)
    if (googleStatus) setCalendarStatus(googleStatus)
  }

  async function connectWp() {
    setWpBusy(true)
    setWpError(null)
    try {
      const data = await requestJson<{ connected?: boolean; account?: string; error?: string }>('/api/integrations/wordpress/connect', {
        method: 'POST',
        body: JSON.stringify(wpForm),
      })
      if (!data.connected) {
        setWpError(data.error ?? 'Failed to connect WordPress.')
      } else {
        setWp({ connected: true, account: data.account })
        setWpForm({ base_url: '', username: '', app_password: '' })
      }
    } catch (err) {
      setWpError(err instanceof Error ? err.message : 'Network error.')
    } finally {
      setWpBusy(false)
    }
  }

  async function disconnectWp() {
    setWpBusy(true)
    try {
      await requestJson('/api/integrations/wordpress/disconnect', { method: 'POST' })
      setWp({ connected: false })
    } finally {
      setWpBusy(false)
    }
  }

  async function disconnectPlatform(platform: Platform) {
    const route = platform.path ?? platform.slug
    await requestJson(`/api/integrations/${route}/disconnect`, { method: 'POST' })
    await refreshStatuses()
  }

  function connectPlatform(platform: Platform) {
    const route = platform.path ?? platform.slug
    const qs = new URLSearchParams({ returnTo: currentReturnTo() })
    if (platform.appKey) qs.set('apps', platform.appKey)
    setConnectNotice({ tone: "info", title: `Opening ${platform.name} connection...` })
    window.location.href = `/api/integrations/${route}/connect?${qs.toString()}`
  }

  function connectCalendar() {
    const qs = new URLSearchParams({ apps: 'calendar', returnTo: currentReturnTo() })
    setConnectNotice({ tone: "info", title: "Opening Google Calendar connection..." })
    window.location.href = `/api/integrations/google/calendar/connect?${qs.toString()}`
  }

  async function runCalendarAction(label: string, action: () => Promise<string>) {
    setCalendarBusy(label)
    setCalendarError(null)
    try {
      const result = await action()
      setCalendarOutput(result)
    } catch (err) {
      setCalendarError(err instanceof Error ? err.message : 'Calendar action failed.')
    } finally {
      setCalendarBusy(null)
    }
  }

  async function loadUpcomingEvents() {
    await runCalendarAction('events', async () => {
      const qs = new URLSearchParams({
        timeMin: new Date().toISOString(),
        timeMax: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
        maxResults: '12',
      })
      const data = await requestJson<{ result: string }>(`/api/integrations/google/calendar/events?${qs.toString()}`)
      return data.result
    })
  }

  async function checkFreeBusy() {
    await runCalendarAction('freebusy', async () => {
      const data = await requestJson<{ result: string }>('/api/integrations/google/calendar/freebusy', {
        method: 'POST',
        body: JSON.stringify({
          timeMin: new Date().toISOString(),
          timeMax: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
          timeZone: eventForm.timeZone,
          calendarIds: ['primary'],
        }),
      })
      return data.result
    })
  }

  async function createEvent() {
    await runCalendarAction('create', async () => {
      const data = await requestJson<{ result: string }>('/api/integrations/google/calendar/events', {
        method: 'POST',
        body: JSON.stringify({
          summary: eventForm.summary,
          start: toIso(eventForm.start),
          end: toIso(eventForm.end),
          timeZone: eventForm.timeZone,
          attendees: eventForm.attendees.split(/[,\s]+/).map(v => v.trim()).filter(Boolean),
          location: eventForm.location || undefined,
          description: eventForm.description || undefined,
        }),
      })
      await refreshStatuses()
      return data.result
    })
  }

  async function syncCalendar() {
    await runCalendarAction('sync', async () => {
      const data = await requestJson<{ result: string }>('/api/integrations/google/calendar/sync', {
        method: 'POST',
        body: JSON.stringify({ reason: 'manual-ui' }),
      })
      await refreshStatuses()
      return data.result
    })
  }

  async function loadCalendarAudit() {
    setCalendarBusy('audit')
    setCalendarError(null)
    try {
      const data = await requestJson<{ events: CalendarAuditEvent[] }>('/api/integrations/google/calendar/audit?limit=12')
      setAuditEvents(data.events)
      setCalendarOutput(data.events.length ? 'Loaded calendar audit trail.' : 'No calendar audit events found.')
    } catch (err) {
      setCalendarError(err instanceof Error ? err.message : 'Failed to load audit trail.')
    } finally {
      setCalendarBusy(null)
    }
  }

  async function disconnectCalendar() {
    await runCalendarAction('disconnect', async () => {
      await requestJson('/api/integrations/google/calendar/disconnect', { method: 'POST' })
      await refreshStatuses()
      return 'Google Calendar disconnected.'
    })
  }

  useEffect(() => {
    let ignore = false
    void (async () => {
      await refreshStatuses()
      await refreshWp()
      if (ignore) return
    })()
    return () => {
      ignore = true
    }
  }, [])

  const calendarCapabilities = useMemo(() => [
    { label: "Read events", ok: calendarConnected },
    { label: "Create events", ok: calendarConnected },
    { label: "Free/busy", ok: calendarConnected },
    { label: "Sync", ok: calendarConnected },
    { label: "Audit", ok: Boolean(calendarStatus?.connected) },
  ], [calendarConnected, calendarStatus?.connected])
  const calendarLinks = useMemo(() => parseCalendarLinks(calendarOutput), [calendarOutput])
  const calendarTextOutput = useMemo(() => outputWithoutCalendarLinks(calendarOutput), [calendarOutput])
  const healthItems = useMemo(() => {
    const items = [
      { key: 'calendar', label: 'Calendar', connected: calendarConnected, detail: calendarStatus?.email ?? 'Google Calendar OAuth missing', action: connectCalendar },
      ...googleWorkspace.map(platform => ({
        key: platform.slug,
        label: platform.name,
        connected: platform.connected,
        detail: platform.account ?? `${platform.name} access missing`,
        action: () => connectPlatform(platform),
      })),
      ...adPlatforms.map(platform => ({
        key: platform.slug,
        label: platform.name,
        connected: platform.connected,
        detail: platformDetail(platform),
        action: canStartConnect(platform) ? () => connectPlatform(platform) : undefined,
      })),
      {
        key: 'wordpress',
        label: 'WordPress',
        connected: wp.connected,
        detail: wp.account ?? wp.baseUrl ?? 'Application password missing',
        action: undefined,
      },
    ]
    const missing = items.filter(item => !item.connected)
    return {
      items,
      missing,
      connectedCount: items.length - missing.length,
      totalCount: items.length,
      readyCount: items.filter(item => item.connected).length,
    }
  }, [adPlatforms, calendarConnected, calendarStatus?.email, googleWorkspace, wp.account, wp.baseUrl, wp.connected])

  function renderHealthAction(item: { connected: boolean; action?: () => void }) {
    if (item.connected) {
      return <span style={{ fontFamily: "var(--aw-mono)", color: "var(--aw-status-success)", fontSize: 11 }}>ready</span>
    }
    if (item.action) {
      return (
        <button type="button" style={primaryButton} onClick={item.action}>
          connect
        </button>
      )
    }
    return <span style={{ fontFamily: "var(--aw-mono)", color: "var(--aw-text-secondary)", fontSize: 11 }}>manual</span>
  }

  function renderGrid(platforms: Platform[]) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {platforms.map((platform) => (
          <div key={`${platform.slug}-${platform.name}`} className="p-4" style={panelStyle}>
            <h3 className="mb-3" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, fontWeight: 700, color: "var(--aw-text-strong)", fontFamily: "var(--aw-font)" }}>
              <SocialIcon name={platform.slug} size={16} style={{ flexShrink: 0, color: "var(--aw-text-secondary)" }} />
              <span>{platform.name}</span>
            </h3>

            <div className="flex items-center gap-2 mb-3">
              <div style={statusDot(platform.connected)} />
              <span style={{
                fontFamily: "var(--aw-mono)",
                fontSize: 11,
                color: platformStatusColor(platform),
              }}>
                {platformStatusLabel(platform)}
              </span>
            </div>

            {(platform.account || platform.setupMessage) && (
              <p className="mb-1" style={{ fontSize: 12, fontFamily: "var(--aw-mono)", color: "var(--aw-text-secondary)" }}>
                {platform.account ?? platform.setupMessage}
              </p>
            )}
            {platform.lastSync && (
              <p className="mb-3" style={{ fontSize: 11, fontFamily: "var(--aw-mono)", color: "var(--aw-text-disabled)" }}>
                updated: {new Date(platform.lastSync).toLocaleString()}
              </p>
            )}

            <div className="flex gap-2">
              <button
                style={connectButtonStyle(platform)}
                type="button"
                disabled={!canStartConnect(platform)}
                title={!canStartConnect(platform) ? platform.setupMessage : undefined}
                onClick={() => connectPlatform(platform)}
              >
                {connectButtonLabel(platform)}
              </button>
              {platform.connected ? (
                <button style={dangerButton} type="button" onClick={() => void disconnectPlatform(platform)}>
                  disconnect
                </button>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="flex-1 overflow-y-auto" style={{ backgroundColor: "var(--aw-bg-body)" }}>
      <div className="max-w-7xl mx-auto p-6">
        <div className="mb-8">
          <p style={labelStyle}>integrations</p>
          <h1 style={{ fontSize: 24, fontWeight: 700, color: "var(--aw-text-strong)", marginTop: 4, marginBottom: 8 }}>
            Connect your platforms
          </h1>
        </div>

        {connectNotice ? (
          <div className="mb-6 p-4" style={noticePanelStyle(connectNotice.tone)}>
            <div style={{
              color: noticeTitleColor(connectNotice.tone),
              fontSize: 14,
              fontWeight: 700,
            }}>
              {connectNotice.title}
            </div>
            {connectNotice.message ? (
              <div style={{ color: "var(--aw-text-secondary)", fontSize: 12, marginTop: 6, overflowWrap: "anywhere" }}>
                {connectNotice.message}
              </div>
            ) : null}
          </div>
        ) : null}

        <div className="mb-8">
          <h2 style={{ ...labelStyle, marginBottom: 12 }}>AI platform</h2>
          <GoogleAiCard />
        </div>

        <div className="mb-12">
          <div className="mb-4 flex items-center justify-between">
            <h2 style={labelStyle}>health center</h2>
            <span style={{ fontFamily: "var(--aw-mono)", fontSize: 11, color: healthItems.missing.length === 0 ? "var(--aw-status-success)" : "var(--aw-status-warning)" }}>
              {healthItems.connectedCount}/{healthItems.totalCount} ready
            </span>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-[0.7fr_1.3fr] gap-4">
            <div className="p-4" style={panelStyle}>
              <div style={{ fontSize: 32, fontWeight: 700, color: healthItems.missing.length === 0 ? "var(--aw-status-success)" : "var(--aw-text-strong)", lineHeight: 1 }}>
                {healthItems.connectedCount}
              </div>
              <div style={{ marginTop: 8, color: "var(--aw-text-secondary)", fontSize: 12 }}>
                integrations ready for automations, workflows, and action cards
              </div>
              <div style={{ marginTop: 14, display: "grid", gap: 8 }}>
                <div style={{ height: 6, background: "var(--aw-bg-input)", border: "1px solid var(--aw-line)" }}>
                  <div style={{
                    height: "100%",
                    width: `${Math.round((healthItems.connectedCount / Math.max(healthItems.totalCount, 1)) * 100)}%`,
                    background: healthItems.missing.length === 0 ? "var(--aw-status-success)" : "var(--aw-orange)",
                  }} />
                </div>
                <span style={{ fontFamily: "var(--aw-mono)", fontSize: 11, color: "var(--aw-text-disabled)" }}>
                  {healthItems.missing.length === 0 ? "all systems connected" : `${healthItems.missing.length} need attention`}
                </span>
              </div>
            </div>
            <div className="p-4" style={panelStyle}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 10 }}>
                <h3 style={{ margin: 0, fontSize: 14, color: "var(--aw-text-strong)", fontWeight: 700 }}>Fix next</h3>
                <button type="button" style={secondaryButton} onClick={() => void refreshStatuses()}>
                  rescan
                </button>
              </div>
              <div style={{ display: "grid", gap: 8 }}>
                {(healthItems.missing.length > 0 ? healthItems.missing.slice(0, 6) : healthItems.items.slice(0, 6)).map(item => (
                  <div key={item.key} style={{
                    display: "grid",
                    gridTemplateColumns: "minmax(0, 1fr) auto",
                    gap: 12,
                    alignItems: "center",
                    border: "1px solid var(--aw-line)",
                    background: "var(--aw-bg-input)",
                    padding: 10,
                  }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <div style={statusDot(item.connected)} />
                        <span style={{ color: "var(--aw-text)", fontSize: 13, fontWeight: 600 }}>{item.label}</span>
                      </div>
                      <div style={{ color: "var(--aw-text-secondary)", fontSize: 11, marginTop: 4, overflowWrap: "anywhere" }}>
                        {item.detail}
                      </div>
                    </div>
                    {renderHealthAction(item)}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="mb-12">
          <div className="mb-4 flex items-center justify-between">
            <h2 style={labelStyle}>calendar</h2>
            <button type="button" style={secondaryButton} onClick={() => void refreshStatuses()}>
              refresh
            </button>
          </div>
          <div className="p-4" style={panelStyle}>
            <div className="grid grid-cols-1 lg:grid-cols-[1fr_1.4fr] gap-5">
              <div>
                <div className="flex items-center gap-2 mb-3">
                  <div style={statusDot(calendarConnected)} />
                  <span style={{ fontFamily: "var(--aw-mono)", fontSize: 11, color: calendarConnected ? "var(--aw-status-success)" : "var(--aw-text-secondary)" }}>
                    {calendarConnectionLabel(calendarConnected, calendarStatus?.connected)}
                  </span>
                </div>
                <h3 style={{ fontSize: 16, fontWeight: 700, color: "var(--aw-text-strong)", marginBottom: 8 }}>
                  Google Calendar
                </h3>
                <div style={{ display: "grid", gap: 6, marginBottom: 14, fontSize: 12, color: "var(--aw-text-secondary)", fontFamily: "var(--aw-mono)" }}>
                  <span>{calendarStatus?.email ?? "No account linked"}</span>
                  <span>calendar: {calendarStatus?.calendarId ?? "primary"}</span>
                  <span>scopes: {calendarStatus?.grantedScopes?.length ?? 0}</span>
                </div>

                <div className="flex flex-wrap gap-2 mb-4">
                  {calendarCapabilities.map(item => (
                    <span key={item.label} style={{
                      border: `1px solid ${item.ok ? "rgba(78,201,176,0.32)" : "var(--aw-line)"}`,
                      color: item.ok ? "var(--aw-status-success)" : "var(--aw-text-secondary)",
                      borderRadius: 2,
                      padding: "2px 7px",
                      fontSize: 11,
                      fontFamily: "var(--aw-mono)",
                    }}>
                      {item.label}
                    </span>
                  ))}
                </div>

                <div className="flex flex-wrap gap-2">
                  <button type="button" style={calendarConnected ? secondaryButton : primaryButton} onClick={connectCalendar}>
                    {calendarConnected ? "manage" : "connect calendar"}
                  </button>
                  <button type="button" style={secondaryButton} disabled={!calendarConnected || Boolean(calendarBusy)} onClick={() => void loadUpcomingEvents()}>
                    events
                  </button>
                  <button type="button" style={secondaryButton} disabled={!calendarConnected || Boolean(calendarBusy)} onClick={() => void checkFreeBusy()}>
                    free/busy
                  </button>
                  <button type="button" style={secondaryButton} disabled={!calendarConnected || Boolean(calendarBusy)} onClick={() => void syncCalendar()}>
                    sync
                  </button>
                  <button type="button" style={secondaryButton} disabled={Boolean(calendarBusy)} onClick={() => void loadCalendarAudit()}>
                    audit
                  </button>
                  {calendarStatus?.connected ? (
                    <button type="button" style={dangerButton} disabled={Boolean(calendarBusy)} onClick={() => void disconnectCalendar()}>
                      disconnect
                    </button>
                  ) : null}
                </div>
              </div>

              <div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
                  <label style={{ display: "grid", gap: 5 }}>
                    <span style={labelStyle}>summary</span>
                    <input style={inputStyle} value={eventForm.summary} onChange={e => setEventForm({ ...eventForm, summary: e.target.value })} placeholder="Campaign review" />
                  </label>
                  <label style={{ display: "grid", gap: 5 }}>
                    <span style={labelStyle}>attendees</span>
                    <input style={inputStyle} value={eventForm.attendees} onChange={e => setEventForm({ ...eventForm, attendees: e.target.value })} placeholder="name@example.com" />
                  </label>
                  <label style={{ display: "grid", gap: 5 }}>
                    <span style={labelStyle}>start</span>
                    <input type="datetime-local" style={inputStyle} value={eventForm.start} onChange={e => setEventForm({ ...eventForm, start: e.target.value })} />
                  </label>
                  <label style={{ display: "grid", gap: 5 }}>
                    <span style={labelStyle}>end</span>
                    <input type="datetime-local" style={inputStyle} value={eventForm.end} onChange={e => setEventForm({ ...eventForm, end: e.target.value })} />
                  </label>
                  <label style={{ display: "grid", gap: 5 }}>
                    <span style={labelStyle}>time zone</span>
                    <input style={inputStyle} value={eventForm.timeZone} onChange={e => setEventForm({ ...eventForm, timeZone: e.target.value })} />
                  </label>
                  <label style={{ display: "grid", gap: 5 }}>
                    <span style={labelStyle}>location</span>
                    <input style={inputStyle} value={eventForm.location} onChange={e => setEventForm({ ...eventForm, location: e.target.value })} />
                  </label>
                </div>
                <label style={{ display: "grid", gap: 5, marginBottom: 10 }}>
                  <span style={labelStyle}>description</span>
                  <textarea style={{ ...inputStyle, minHeight: 58, paddingTop: 7, resize: "vertical" }} value={eventForm.description} onChange={e => setEventForm({ ...eventForm, description: e.target.value })} />
                </label>
                <button type="button" style={primaryButton} disabled={!calendarConnected || Boolean(calendarBusy) || !eventForm.summary || !eventForm.start || !eventForm.end} onClick={() => void createEvent()}>
                  {calendarBusy === 'create' ? "creating..." : "create event"}
                </button>
              </div>
            </div>

            {(calendarError || calendarOutput || auditEvents.length > 0) && (
              <div style={{ marginTop: 16, display: "grid", gap: 10 }}>
                {calendarError && <div style={{ color: "var(--aw-status-error)", fontSize: 12 }}>{calendarError}</div>}
                {calendarLinks.length > 0 && (
                  <div style={{ display: "grid", gap: 8 }}>
                    {calendarLinks.map((item, idx) => (
                      <a
                        key={`${item.href}-${idx}`}
                        href={item.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          display: "block",
                          border: "1px solid var(--aw-line)",
                          background: "var(--aw-bg-input)",
                          color: "var(--aw-text)",
                          padding: 10,
                          textDecoration: "none",
                          borderRadius: 2,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                          <span style={{ color: "var(--aw-text)", fontSize: 13, fontWeight: 600 }}>{item.title}</span>
                          <span style={{ color: "var(--aw-text-secondary)", fontSize: 11, fontFamily: "var(--aw-mono)", whiteSpace: "nowrap" }}>
                            open
                          </span>
                        </div>
                        {(item.start || item.end || item.location) && (
                          <div style={{ marginTop: 6, display: "grid", gap: 3, color: "var(--aw-text-secondary)", fontSize: 11, fontFamily: "var(--aw-mono)" }}>
                            {item.start && <span>start: {item.start}</span>}
                            {item.end && <span>end: {item.end}</span>}
                            {item.location && <span>location: {item.location}</span>}
                          </div>
                        )}
                      </a>
                    ))}
                  </div>
                )}
                {calendarTextOutput && (
                  <pre style={{ background: "var(--aw-bg-input)", border: "1px solid var(--aw-line)", color: "var(--aw-text)", padding: 10, fontSize: 12, overflow: "auto", whiteSpace: "pre-wrap", margin: 0 }}>
                    {calendarTextOutput}
                  </pre>
                )}
                {auditEvents.length > 0 && (
                  <div style={{ display: "grid", gap: 6 }}>
                    {auditEvents.map((event, idx) => (
                      <div key={`${event.at}-${event.action}-${idx}`} style={{ display: "flex", gap: 8, fontSize: 12, color: "var(--aw-text-secondary)", fontFamily: "var(--aw-mono)" }}>
                        <span>{new Date(event.at).toLocaleString()}</span>
                        <span>{event.action}</span>
                        {event.email && <span>{event.email}</span>}
                        {event.detail && <span>{event.detail}</span>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="mb-12">
          <h2 className="mb-4" style={labelStyle}>ad platforms</h2>
          {renderGrid(adPlatforms)}
        </div>

        <div className="mb-12">
          <h2 className="mb-4" style={labelStyle}>google workspace</h2>
          {renderGrid(googleWorkspace)}
        </div>

        <div className="mb-12">
          <h2 className="mb-4" style={labelStyle}>content management</h2>
          <div className="p-4" style={{ ...panelStyle, maxWidth: 520 }}>
            <h3 className="mb-3" style={{ fontSize: 15, fontWeight: 700, color: "var(--aw-text-strong)" }}>WordPress</h3>
            <div className="flex items-center gap-2 mb-3">
              <div style={statusDot(wp.connected)} />
              <span style={{ fontFamily: "var(--aw-mono)", fontSize: 11, color: wp.connected ? "var(--aw-status-success)" : "var(--aw-text-secondary)" }}>
                {wp.connected ? "connected" : "not connected"}
              </span>
            </div>
            {wp.connected ? (
              <>
                <p className="mb-1" style={{ fontSize: 12, color: "var(--aw-text-secondary)" }}>{wp.account ?? wp.baseUrl}</p>
                <p className="mb-3" style={{ fontSize: 11, color: "var(--aw-text-disabled)" }}>User: {wp.username}</p>
                <button style={dangerButton} onClick={() => void disconnectWp()} disabled={wpBusy}>
                  {wpBusy ? 'disconnecting...' : 'disconnect'}
                </button>
              </>
            ) : (
              <>
                <div style={{ display: "grid", gap: 8, marginBottom: 10 }}>
                  <input type="text" placeholder="https://example.com" value={wpForm.base_url} onChange={e => setWpForm({ ...wpForm, base_url: e.target.value })} style={inputStyle} />
                  <input type="text" placeholder="username" value={wpForm.username} onChange={e => setWpForm({ ...wpForm, username: e.target.value })} style={inputStyle} />
                  <input type="password" placeholder="application password" value={wpForm.app_password} onChange={e => setWpForm({ ...wpForm, app_password: e.target.value })} style={inputStyle} />
                </div>
                {wpError && <p style={{ color: "var(--aw-status-error)", fontSize: 11, marginBottom: 8 }}>{wpError}</p>}
                <button style={primaryButton} onClick={() => void connectWp()} disabled={wpBusy || !wpForm.base_url || !wpForm.username || !wpForm.app_password}>
                  {wpBusy ? 'connecting...' : 'connect'}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
