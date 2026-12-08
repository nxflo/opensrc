import { useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { Navigate } from 'react-router-dom'
import { BrandName, brandDisplayText, isNxfloName } from '../components/BrandName.js'
import { useAuth } from '../contexts/AuthContext.js'
import type { WorkspaceRole, WorkspaceSeat } from '../types.js'

const CSRF_HEADER = 'X-NXFLO-CSRF'
const CSRF_VALUE = '1'

const NOTIFICATION_OPTIONS = [
  { key: 'campaignCompletion', label: 'Campaign completion alerts' },
  { key: 'budgetThreshold', label: 'Budget threshold alerts' },
  { key: 'security', label: 'Security alerts' },
  { key: 'weeklyDigest', label: 'Weekly performance digest' },
] as const

type NotificationKey = typeof NOTIFICATION_OPTIONS[number]['key']

export function SettingsPage() {
  const { session, isLoading, logout } = useAuth()
  const canManageSeats = session?.permissions?.includes('seat_manage') ?? false
  const [notifications, setNotifications] = useState({
    campaignCompletion: true,
    budgetThreshold: true,
    security: true,
    weeklyDigest: false,
  })
  const [revealed, setRevealed] = useState(false)
  const [seats, setSeats] = useState<WorkspaceSeat[]>([])
  const [seatEmail, setSeatEmail] = useState('')
  const [seatRole, setSeatRole] = useState<WorkspaceRole>('operator')
  const [seatMessage, setSeatMessage] = useState('')
  const [seatBusy, setSeatBusy] = useState(false)
  const canManageWidget = session?.permissions?.includes('integration_connect') ?? false
  const [widget, setWidget] = useState({
    enabled: false,
    instructions: '',
    title: '',
    greeting: '',
    primaryColor: '#d97757',
    // windowsText is one drop-off window per line in the UI; converted to a
    // string[] on save (and joined back from the server's array on load).
    booking: { enabled: false, days: 14, windowsText: '', dropoffLocation: '', notifyEmail: '', instructions: '' },
  })
  const [embedSnippet, setEmbedSnippet] = useState('')
  const [widgetBusy, setWidgetBusy] = useState(false)
  const [widgetStatus, setWidgetStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [widgetMessage, setWidgetMessage] = useState('')
  const [pixelSnippet, setPixelSnippet] = useState('')
  const [pixelStatus, setPixelStatus] = useState<{
    lastEventAt: string | null
    events24h: number
    visitors24h: number
    formSubmits24h: number
  } | null>(null)
  const [pixelChecking, setPixelChecking] = useState(false)

  useEffect(() => {
    if (!canManageSeats) return
    void loadSeats()
  }, [canManageSeats])

  useEffect(() => {
    if (!canManageWidget) return
    void loadWidgetConfig()
  }, [canManageWidget])

  useEffect(() => {
    if (!canManageWidget) return
    void loadPixelStatus()
  }, [canManageWidget])

  if (isLoading) return <div className="no-client">Loading...</div>
  if (!session) return <Navigate to="/login" replace />
  if (!session.onboarded) return <Navigate to="/onboarding" replace />

  const maskedClient = `${session.client.slice(0, 4)}...${session.client.slice(-4)}`

  function toggleNotification(key: NotificationKey) {
    setNotifications(prev => ({ ...prev, [key]: !prev[key] }))
  }

  function revokeAllSessions() {
    if (!window.confirm('Revoke all active sessions for this workspace?')) return
    void fetch('/api/auth/revoke-all', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: CSRF_VALUE },
      body: '{}',
    }).then(() => logout())
  }

  async function loadSeats() {
    try {
      const res = await fetch('/api/workspace/seats', {
        credentials: 'include',
        headers: { [CSRF_HEADER]: CSRF_VALUE },
      })
      if (!res.ok) return
      const data = await res.json() as { seats?: WorkspaceSeat[] }
      setSeats(data.seats ?? [])
    } catch {
      // Team management stays optional if the request fails.
    }
  }

  async function inviteSeat(e: FormEvent) {
    e.preventDefault()
    if (!seatEmail.trim()) return
    setSeatBusy(true)
    setSeatMessage('')
    try {
      const res = await fetch('/api/workspace/seats', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: CSRF_VALUE },
        body: JSON.stringify({ email: seatEmail, role: seatRole }),
      })
      const data = await res.json() as { inviteUrl?: string; error?: string }
      if (!res.ok) {
        setSeatMessage(data.error ?? 'Could not invite seat.')
        return
      }
      setSeatEmail('')
      setSeatMessage(data.inviteUrl ? `Invite created: ${data.inviteUrl}` : 'Invite created.')
      await loadSeats()
    } catch {
      setSeatMessage('Could not invite seat.')
    } finally {
      setSeatBusy(false)
    }
  }

  async function patchSeat(id: string, patch: Partial<Pick<WorkspaceSeat, 'role' | 'status'>>) {
    setSeatBusy(true)
    setSeatMessage('')
    try {
      const res = await fetch(`/api/workspace/seats/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: CSRF_VALUE },
        body: JSON.stringify(patch),
      })
      const data = await res.json() as { error?: string }
      if (!res.ok) {
        setSeatMessage(data.error ?? 'Could not update seat.')
        return
      }
      await loadSeats()
    } catch {
      setSeatMessage('Could not update seat.')
    } finally {
      setSeatBusy(false)
    }
  }

  async function loadPixelStatus() {
    setPixelChecking(true)
    try {
      const res = await fetch('/api/pixel/status', { credentials: 'include', headers: { [CSRF_HEADER]: CSRF_VALUE } })
      if (!res.ok) return
      const data = await res.json() as {
        snippet?: string
        status?: { lastEventAt: string | null; events24h: number; visitors24h: number; formSubmits24h: number }
      }
      if (data.snippet) setPixelSnippet(data.snippet)
      if (data.status) setPixelStatus(data.status)
    } catch {
      // Pixel status stays optional if the request fails.
    } finally {
      setPixelChecking(false)
    }
  }

  async function loadWidgetConfig() {
    try {
      const res = await fetch('/api/widget/config', { credentials: 'include', headers: { [CSRF_HEADER]: CSRF_VALUE } })
      if (!res.ok) return
      const data = await res.json() as {
        config?: {
          enabled?: boolean; instructions?: string; title?: string; greeting?: string; primaryColor?: string
          booking?: { enabled?: boolean; days?: number; windows?: string[]; dropoffLocation?: string; notifyEmail?: string; instructions?: string }
        }
        embedSnippet?: string
      }
      if (data.config) {
        const b = data.config.booking
        setWidget(prev => ({
          enabled: data.config?.enabled ?? false,
          instructions: data.config?.instructions ?? '',
          title: data.config?.title ?? '',
          greeting: data.config?.greeting ?? '',
          primaryColor: data.config?.primaryColor ?? prev.primaryColor,
          booking: {
            enabled: b?.enabled ?? false,
            days: b?.days ?? 14,
            windowsText: (b?.windows ?? []).join('\n'),
            dropoffLocation: b?.dropoffLocation ?? '',
            notifyEmail: b?.notifyEmail ?? '',
            instructions: b?.instructions ?? '',
          },
        }))
      }
      if (data.embedSnippet) setEmbedSnippet(data.embedSnippet)
    } catch {
      // Widget config stays optional if the request fails.
    }
  }

  async function saveWidgetConfig() {
    setWidgetBusy(true)
    setWidgetStatus('saving')
    setWidgetMessage('')
    try {
      const { booking, ...rest } = widget
      const payload = {
        ...rest,
        booking: {
          enabled: booking.enabled,
          days: booking.days,
          windows: booking.windowsText.split('\n').map(s => s.trim()).filter(Boolean),
          dropoffLocation: booking.dropoffLocation,
          notifyEmail: booking.notifyEmail,
          instructions: booking.instructions,
        },
      }
      const res = await fetch('/api/widget/config', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', [CSRF_HEADER]: CSRF_VALUE },
        body: JSON.stringify(payload),
      })
      const data = await res.json() as { error?: string; embedSnippet?: string }
      if (!res.ok) {
        setWidgetStatus('error')
        setWidgetMessage(data.error ?? 'Could not save widget settings.')
        return
      }
      // Keep the user's local field values (already authoritative for what was
      // just saved); only refresh the server-derived embed snippet + status.
      if (data.embedSnippet) setEmbedSnippet(data.embedSnippet)
      setWidgetStatus('saved')
    } catch {
      setWidgetStatus('error')
      setWidgetMessage('Could not save widget settings.')
    } finally {
      setWidgetBusy(false)
    }
  }

  return (
    <main className="ed-page">
      <header className="ed-page-header">
        <div className="lhs">
          <h1>
            settings
            <em><BrandName value={session.displayName} /></em>
          </h1>
        </div>
        <button className="ed-btn ed-btn-ghost" onClick={logout}>Log out</button>
      </header>

      <div style={{ padding: 24, display: 'grid', gap: 18, maxWidth: 860 }}>
        <section className="ed-card">
          <div className="ed-eyebrow">profile</div>
          <div style={{ display: 'grid', gap: 12, marginTop: 14 }}>
            <label style={labelStyle}>
              Display name
              <input
                className={isNxfloName(session.displayName) ? 'ed-input brand-wordmark' : 'ed-input'}
                value={brandDisplayText(session.displayName)}
                readOnly
                placeholder="Workspace display name"
              />
            </label>
            <label style={labelStyle}>
              Email
              <input className="ed-input" value={session.email ?? 'No email on file'} readOnly />
            </label>
            <label style={labelStyle}>
              Workspace
              <input className="ed-input" value={session.client} readOnly />
            </label>
            <label style={labelStyle}>
              Role
              <input className="ed-input" value={session.role ?? 'owner'} readOnly />
            </label>
            <label style={labelStyle}>
              Permissions
              <input className="ed-input" value={(session.permissions ?? []).join(', ') || 'none'} readOnly />
            </label>
          </div>
        </section>

        <section className="ed-card">
          <div className="ed-eyebrow">notifications</div>
          <div style={{ display: 'grid', gap: 10, marginTop: 14 }}>
            {NOTIFICATION_OPTIONS.map(item => (
              <label key={item.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, color: 'var(--aw-text)' }}>
                <span>{item.label}</span>
                <input
                  type="checkbox"
                  checked={notifications[item.key]}
                  onChange={() => toggleNotification(item.key)}
                />
              </label>
            ))}
          </div>
        </section>

        <section className="ed-card">
          <div className="ed-eyebrow">api and access</div>
          <div style={{ display: 'grid', gap: 12, marginTop: 14 }}>
            <label style={labelStyle}>
              Workspace identifier
              <input className="ed-input" value={revealed ? session.client : maskedClient} readOnly />
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="ed-btn ed-btn-ghost" onClick={() => setRevealed(prev => !prev)}>
                {revealed ? 'Hide' : 'Reveal'}
              </button>
              <button
                className="ed-btn ed-btn-ghost"
                onClick={revokeAllSessions}
              >
                Revoke sessions
              </button>
            </div>
          </div>
        </section>

        {canManageSeats && (
          <section className="ed-card">
            <div className="ed-eyebrow">team</div>
            <form onSubmit={inviteSeat} style={{ display: 'grid', gap: 12, marginTop: 14 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(180px, 1fr) 150px auto', gap: 8 }}>
                <input
                  className="ed-input"
                  value={seatEmail}
                  onChange={event => setSeatEmail(event.target.value)}
                  placeholder="teammate@example.com"
                  type="email"
                />
                <select
                  className="ed-input"
                  value={seatRole}
                  onChange={event => setSeatRole(event.target.value as WorkspaceRole)}
                >
                  <option value="admin">Admin</option>
                  <option value="operator">Operator</option>
                  <option value="analyst">Analyst</option>
                  <option value="billing-only">Billing</option>
                </select>
                <button className="ed-btn" type="submit" disabled={seatBusy || !seatEmail.trim()}>
                  Invite
                </button>
              </div>
              {seatMessage && <div style={{ color: 'var(--aw-text-secondary)', fontSize: 12 }}>{seatMessage}</div>}
            </form>
            <div style={{ display: 'grid', gap: 8, marginTop: 14 }}>
              {seats.map(seat => (
                <div key={seat.id} style={seatRowStyle}>
                  <div>
                    <div style={{ color: 'var(--aw-text)', fontSize: 13 }}>
                      {seat.displayName ? <BrandName value={seat.displayName} /> : seat.email}
                    </div>
                    <div style={{ color: 'var(--aw-text-secondary)', fontSize: 12 }}>{seat.email} · {seat.status}</div>
                  </div>
                  <select
                    className="ed-input"
                    value={seat.role}
                    disabled={seatBusy}
                    onChange={event => { void patchSeat(seat.id, { role: event.target.value as WorkspaceRole }) }}
                  >
                    <option value="owner">Owner</option>
                    <option value="admin">Admin</option>
                    <option value="operator">Operator</option>
                    <option value="analyst">Analyst</option>
                    <option value="billing-only">Billing</option>
                  </select>
                  <button
                    className="ed-btn ed-btn-ghost"
                    type="button"
                    disabled={seatBusy || seat.id === session.user?.id}
                    onClick={() => { void patchSeat(seat.id, { status: seat.status === 'disabled' ? 'active' : 'disabled' }) }}
                  >
                    {seat.status === 'disabled' ? 'Enable' : 'Disable'}
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {canManageWidget && (
          <section className="ed-card">
            <div className="ed-eyebrow">website chat widget</div>
            <div style={{ display: 'grid', gap: 12, marginTop: 14 }}>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, color: 'var(--aw-text)' }}>
                <span>Enable the assistant on your website</span>
                <input
                  type="checkbox"
                  checked={widget.enabled}
                  onChange={event => setWidget(prev => ({ ...prev, enabled: event.target.checked }))}
                />
              </label>
              <label style={labelStyle}>
                Assistant instructions / guardrails
                <span style={{ display: 'block', fontWeight: 400, fontSize: 12, opacity: 0.7, marginTop: 4 }}>
                  The assistant is already locked to your business's own topics and automatically
                  redirects off-topic questions — no need to repeat that here. Use this for tone and
                  specifics (e.g. "offer a free estimate, never quote exact prices").
                </span>
                <textarea
                  className="ed-input"
                  value={widget.instructions}
                  onChange={event => setWidget(prev => ({ ...prev, instructions: event.target.value }))}
                  placeholder="e.g. Always be warm and concise. Offer a free estimate; never quote exact prices."
                  rows={5}
                  maxLength={4000}
                  style={{ minHeight: 96, padding: 8, lineHeight: 1.5 }}
                />
              </label>
              <label style={labelStyle}>
                Widget title
                <input
                  className="ed-input"
                  value={widget.title}
                  onChange={event => setWidget(prev => ({ ...prev, title: event.target.value }))}
                  placeholder="Chat with us"
                  maxLength={80}
                />
              </label>
              <label style={labelStyle}>
                Greeting
                <input
                  className="ed-input"
                  value={widget.greeting}
                  onChange={event => setWidget(prev => ({ ...prev, greeting: event.target.value }))}
                  placeholder="Hi! How can we help?"
                  maxLength={300}
                />
              </label>
              <label style={labelStyle}>
                Brand color
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input
                    type="color"
                    value={/^#[0-9a-fA-F]{6}$/.test(widget.primaryColor) ? widget.primaryColor : '#d97757'}
                    onChange={event => setWidget(prev => ({ ...prev, primaryColor: event.target.value }))}
                    style={{ width: 40, height: 26, padding: 0, border: '1px solid var(--aw-line)', borderRadius: 6, background: 'transparent', cursor: 'pointer' }}
                  />
                  <input
                    className="ed-input"
                    value={widget.primaryColor}
                    onChange={event => setWidget(prev => ({ ...prev, primaryColor: event.target.value }))}
                    placeholder="#d97757"
                    style={{ minWidth: 120 }}
                  />
                </div>
              </label>
              <div style={{ borderTop: '1px solid var(--aw-line)', marginTop: 6, paddingTop: 12, display: 'grid', gap: 12 }}>
                <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, color: 'var(--aw-text)' }}>
                  <span>Enable “Book a drop-off” (appointments + an AI intake brief to your CRM)</span>
                  <input
                    type="checkbox"
                    checked={widget.booking.enabled}
                    onChange={event => setWidget(prev => ({ ...prev, booking: { ...prev.booking, enabled: event.target.checked } }))}
                  />
                </label>
                {widget.booking.enabled && (
                  <>
                    <label style={labelStyle}>
                      Drop-off windows (one per line)
                      <span style={{ display: 'block', fontWeight: 400, fontSize: 12, opacity: 0.7, marginTop: 4 }}>
                        Visitors pick one of these. Leave blank for sensible defaults (morning / afternoon / late afternoon).
                      </span>
                      <textarea
                        className="ed-input"
                        value={widget.booking.windowsText}
                        onChange={event => setWidget(prev => ({ ...prev, booking: { ...prev.booking, windowsText: event.target.value } }))}
                        placeholder={'Morning (9am–12pm)\nAfternoon (12pm–3pm)\nLate afternoon (3pm–6pm)'}
                        rows={3}
                        style={{ minHeight: 72, padding: 8, lineHeight: 1.5 }}
                      />
                    </label>
                    <label style={labelStyle}>
                      Days ahead bookable
                      <input
                        className="ed-input"
                        type="number"
                        min={1}
                        max={60}
                        value={widget.booking.days}
                        onChange={event => setWidget(prev => ({ ...prev, booking: { ...prev.booking, days: Number(event.target.value) || 14 } }))}
                        style={{ minWidth: 100 }}
                      />
                    </label>
                    <label style={labelStyle}>
                      Drop-off location (shown in the confirmation)
                      <input
                        className="ed-input"
                        value={widget.booking.dropoffLocation}
                        onChange={event => setWidget(prev => ({ ...prev, booking: { ...prev.booking, dropoffLocation: event.target.value } }))}
                        placeholder="123 Main St, Suite 100"
                        maxLength={200}
                      />
                    </label>
                    <label style={labelStyle}>
                      Notify email (where new bookings are sent)
                      <input
                        className="ed-input"
                        type="email"
                        value={widget.booking.notifyEmail}
                        onChange={event => setWidget(prev => ({ ...prev, booking: { ...prev.booking, notifyEmail: event.target.value } }))}
                        placeholder="shop@yourbusiness.com"
                      />
                    </label>
                    <label style={labelStyle}>
                      Intake-brief guidance (optional, for your techs)
                      <textarea
                        className="ed-input"
                        value={widget.booking.instructions}
                        onChange={event => setWidget(prev => ({ ...prev, booking: { ...prev.booking, instructions: event.target.value } }))}
                        placeholder="e.g. Always note whether the customer backed up their data."
                        rows={2}
                        maxLength={1000}
                        style={{ minHeight: 56, padding: 8, lineHeight: 1.5 }}
                      />
                    </label>
                  </>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button className="ed-btn" type="button" disabled={widgetBusy} onClick={() => { void saveWidgetConfig() }}>
                  {widgetSaveLabel(widgetStatus)}
                </button>
                {widgetMessage && <span style={{ color: 'var(--aw-status-error, #f48771)', fontSize: 12 }}>{widgetMessage}</span>}
              </div>
              {embedSnippet && (
                <label style={{ ...labelStyle, marginTop: 6 }}>
                  Embed snippet — paste before the closing body tag on your site
                  <textarea
                    className="ed-input"
                    readOnly
                    value={embedSnippet}
                    onClick={event => (event.target as HTMLTextAreaElement).select()}
                    rows={2}
                    style={{ minHeight: 56, padding: 8, fontFamily: 'var(--aw-mono, monospace)', fontSize: 12, lineHeight: 1.5 }}
                  />
                </label>
              )}
              <div>
                <button
                  className="ed-btn ed-btn-ghost"
                  type="button"
                  disabled={!embedSnippet}
                  onClick={() => { if (embedSnippet) void navigator.clipboard?.writeText(embedSnippet) }}
                >
                  Copy embed code
                </button>
              </div>
            </div>
          </section>
        )}
        {canManageWidget && (
          <section className="ed-card">
            <div className="ed-eyebrow">website pixel</div>
            <div style={{ display: 'grid', gap: 12, marginTop: 14 }}>
              <div style={{ color: 'var(--aw-text-secondary)', fontSize: 13, lineHeight: 1.5 }}>
                First-party analytics you own: pageviews, traffic sources, form activity,
                scroll depth, page speed, and visitor location — stored in your workspace,
                shared with no ad platform. One tag, any website.
              </div>
              {pixelSnippet && (
                <label style={labelStyle}>
                  Install snippet — paste before the closing head tag on every page of your site
                  <textarea
                    className="ed-input"
                    readOnly
                    value={pixelSnippet}
                    onClick={event => (event.target as HTMLTextAreaElement).select()}
                    rows={2}
                    style={{ minHeight: 56, padding: 8, fontFamily: 'var(--aw-mono, monospace)', fontSize: 12, lineHeight: 1.5 }}
                  />
                </label>
              )}
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <button
                  className="ed-btn ed-btn-ghost"
                  type="button"
                  disabled={!pixelSnippet}
                  onClick={() => { if (pixelSnippet) void navigator.clipboard?.writeText(pixelSnippet) }}
                >
                  Copy install snippet
                </button>
                <button
                  className="ed-btn ed-btn-ghost"
                  type="button"
                  disabled={pixelChecking}
                  onClick={() => { void loadPixelStatus() }}
                >
                  {pixelChecking ? 'Checking…' : 'Check installation'}
                </button>
                {pixelStatus && (
                  <span style={{ fontSize: 12, color: pixelStatus.lastEventAt ? 'var(--aw-status-ok, #9fc7ad)' : 'var(--aw-text-secondary)' }}>
                    {pixelStatus.lastEventAt
                      ? `✓ Receiving — last event ${pixelLastSeen(pixelStatus.lastEventAt)} · ${pixelStatus.visitors24h} visitors / ${pixelStatus.events24h} events in 24h`
                      : 'No events yet — install the snippet, visit your site, then check again.'}
                  </span>
                )}
              </div>
            </div>
          </section>
        )}
      </div>
    </main>
  )
}

function pixelLastSeen(iso: string): string {
  const ms = Date.now() - Date.parse(iso)
  if (!Number.isFinite(ms) || ms < 0) return 'just now'
  const mins = Math.round(ms / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.round(mins / 60)
  if (hours < 48) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

function widgetSaveLabel(status: 'idle' | 'saving' | 'saved' | 'error'): string {
  if (status === 'saving') return 'Saving…'
  if (status === 'saved') return '✓ Saved'
  return 'Save widget settings'
}

const labelStyle: CSSProperties = {
  display: 'grid',
  gap: 6,
  color: 'var(--aw-text-secondary)',
  fontSize: 11,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
}

const seatRowStyle: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'minmax(180px, 1fr) 150px auto',
  gap: 8,
  alignItems: 'center',
  padding: 10,
  border: '1px solid var(--aw-border)',
  borderRadius: 8,
}
