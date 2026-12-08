import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { BrandName } from './components/BrandName.js'
import type { GoogleCalendarAdminRecord, WorkspaceAdminRecord } from './types.js'
import { useAuth } from './contexts/AuthContext.js'

const CSRF_HEADERS = { 'X-NXFLO-CSRF': '1' } as const

function jsonHeaders(): HeadersInit {
  return { 'Content-Type': 'application/json', ...CSRF_HEADERS }
}

// ── Create workspace modal ─────────────────────────────────────────────────

function CreateModal({ onCreated, onClose }: { onCreated(): void; onClose(): void }) {
  const [displayName, setDisplayName] = useState('')
  const [clientName, setClientName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [role, setRole] = useState('owner')
  const [result, setResult] = useState<{ token: string; email: string; inviteUrl: string } | null>(null)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!displayName.trim() || !clientName.trim() || !email.trim() || !password.trim()) return
    setCreating(true)
    setError('')
    const res = await fetch('/api/admin/workspaces', {
      method: 'POST',
      headers: jsonHeaders(),
      credentials: 'include',
      body: JSON.stringify({
        displayName: displayName.trim(),
        clientName: clientName.trim(),
        email: email.trim(),
        password: password,
        role,
      }),
    })
    if (res.ok) {
      const data = await res.json() as { token: string; email: string; inviteUrl: string }
      setResult(data)
      onCreated()
    } else {
      const data = await res.json().catch(() => ({})) as { error?: string }
      setError(data.error ?? 'Failed to create workspace.')
      setCreating(false)
    }
  }

  function copy() {
    if (result) {
      void navigator.clipboard.writeText(result.inviteUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }

  const canSubmit = displayName.trim() && clientName.trim() && email.trim() && password.trim()

  return (
    <div className="modal-backdrop" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-card">
        <div className="modal-header">
          <span>Create workspace</span>
          <button className="modal-close" onClick={onClose}>×</button>
        </div>

        {result ? (
          <div>
            <p style={{ color: 'var(--green)', marginBottom: 12 }}>Workspace created.</p>
            <label className="wizard-label">Login credentials</label>
            <p style={{ fontSize: 12, color: 'var(--text)', marginTop: 4 }}>
              Email: <strong>{result.email}</strong>
            </p>
            <p style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 8 }}>Share these credentials with your client. They sign in at <strong>{window.location.origin}</strong></p>
            <label className="wizard-label" style={{ marginTop: 16 }}>Invite link</label>
            <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
              <input className="wizard-input" value={result.inviteUrl} readOnly style={{ flex: 1, fontSize: 11 }} />
              <button className="btn btn-accent" onClick={copy}>{copied ? 'Copied!' : 'Copy'}</button>
            </div>
            <button className="send-btn" style={{ marginTop: 16, width: '100%' }} onClick={onClose}>Done</button>
          </div>
        ) : (
          <form onSubmit={handleCreate}>
            <label className="wizard-label">Client display name</label>
            <input className="wizard-input" placeholder="e.g. Acme Co" value={displayName} onChange={e => setDisplayName(e.target.value)} autoFocus />
            <label className="wizard-label" style={{ marginTop: 12 }}>Workspace ID</label>
            <input className="wizard-input" placeholder="e.g. acme-co (lowercase, no spaces)" value={clientName} onChange={e => setClientName(e.target.value.toLowerCase().replace(/\s+/g, '-'))} />
            <p style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 4 }}>Used as the internal client identifier. Cannot be changed.</p>
            <label className="wizard-label" style={{ marginTop: 12 }}>Login email</label>
            <input className="wizard-input" type="email" placeholder="client@example.com" value={email} onChange={e => setEmail(e.target.value)} />
            <label className="wizard-label" style={{ marginTop: 12 }}>Password</label>
            <input className="wizard-input" type="password" placeholder="Set a password for this client" value={password} onChange={e => setPassword(e.target.value)} />
            <label className="wizard-label" style={{ marginTop: 12 }}>Role</label>
            <select className="wizard-input" value={role} onChange={e => setRole(e.target.value)}>
              <option value="owner">Owner</option>
              <option value="admin">Admin</option>
              <option value="operator">Operator</option>
              <option value="analyst">Analyst</option>
              <option value="billing-only">Billing-only</option>
            </select>
            {error && <p className="login-error">{error}</p>}
            <button className="send-btn" style={{ marginTop: 16, width: '100%' }} type="submit" disabled={creating || !canSubmit}>
              {creating ? 'Creating…' : 'Create workspace'}
            </button>
          </form>
        )}
      </div>
    </div>
  )
}

// ── Workspace table ────────────────────────────────────────────────────────

function WorkspaceTable({
  workspaces,
  currentClient,
  onDeactivated,
  onImpersonate,
}: {
  workspaces: WorkspaceAdminRecord[]
  currentClient: string | null
  onDeactivated(): void
  onImpersonate(client: string, displayName: string): Promise<void>
}) {
  const [impersonatingClient, setImpersonatingClient] = useState<string | null>(null)

  async function deactivate(client: string, name: string) {
    if (!confirm(`Deactivate "${name}"? They will lose access immediately.`)) return
    await fetch(`/api/admin/workspaces/${encodeURIComponent(client)}/deactivate`, {
      method: 'POST',
      headers: CSRF_HEADERS,
      credentials: 'include',
    })
    onDeactivated()
  }

  async function impersonate(client: string, displayName: string) {
    if (impersonatingClient) return
    setImpersonatingClient(client)
    try {
      await onImpersonate(client, displayName)
    } finally {
      setImpersonatingClient(null)
    }
  }

  if (workspaces.length === 0) {
    return <p style={{ color: 'var(--text-dim)', padding: '20px 0' }}>No workspaces yet. Create one to get started.</p>
  }

  return (
    <table className="admin-table">
      <thead>
        <tr>
          <th>Client</th>
          <th>ID</th>
          <th>Role</th>
          <th>Created</th>
          <th>This month</th>
          <th>Billing</th>
          <th>Status</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {workspaces.map(w => (
          <tr key={w.client} style={{ opacity: w.active ? 1 : 0.4 }}>
            <td style={{ fontWeight: 600 }}><BrandName value={w.displayName} /></td>
            <td style={{ color: 'var(--text-dim)', fontSize: 11 }}>{w.client}</td>
            <td style={{ color: 'var(--text-sub)', fontSize: 12 }}>{w.role ?? 'owner'}</td>
            <td style={{ color: 'var(--text-dim)', fontSize: 11 }}>{new Date(w.createdAt).toLocaleDateString()}</td>
            <td style={{ color: w.costUsd > 0 ? 'var(--text)' : 'var(--text-dim)' }}>
              ${w.costUsd.toFixed(2)}
            </td>
            <td style={{ color: 'var(--text-sub)', fontSize: 12 }}>
              {w.billingStatus ?? 'none'}
            </td>
            <td>
              <span className={`badge ${w.active ? 'badge-active' : 'badge-inactive'}`}>
                {w.active ? 'active' : 'inactive'}
              </span>
            </td>
            <td style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
              {w.active && w.client !== currentClient && (
                <button
                  className="btn"
                  style={{ fontSize: 11 }}
                  disabled={impersonatingClient !== null}
                  onClick={() => void impersonate(w.client, w.displayName)}
                >
                  {impersonatingClient === w.client ? 'Opening…' : 'Impersonate'}
                </button>
              )}
              {w.active && (
                <button className="btn" style={{ fontSize: 11 }} onClick={() => void deactivate(w.client, w.displayName)}>
                  Deactivate
                </button>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function formatAuditAction(value: string | undefined): string {
  if (!value) return 'No audit events'
  if (value === 'connect_initiated') return 'Connect started'
  if (value === 'connect_succeeded') return 'Connected'
  if (value === 'connect_failed') return 'Connect failed'
  if (value === 'disconnect') return 'Disconnected'
  return value.replace(/_/g, ' ')
}

function GoogleCalendarTable({ rows }: { rows: GoogleCalendarAdminRecord[] }) {
  const [copiedClient, setCopiedClient] = useState<string | null>(null)

  async function copyConnectLink(row: GoogleCalendarAdminRecord) {
    await navigator.clipboard.writeText(row.connectLink)
    setCopiedClient(row.client)
    setTimeout(() => setCopiedClient(current => (current === row.client ? null : current)), 1800)
  }

  if (rows.length === 0) {
    return <p style={{ color: 'var(--text-dim)', padding: '12px 0 20px' }}>No workspaces found.</p>
  }

  return (
    <table className="admin-table">
      <thead>
        <tr>
          <th>Workspace</th>
          <th>Google</th>
          <th>Account</th>
          <th>Updated</th>
          <th>Audit</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {rows.map(row => (
          <tr key={row.client} style={{ opacity: row.active ? 1 : 0.45 }}>
            <td>
              <div style={{ fontWeight: 600 }}><BrandName value={row.displayName} /></div>
              <div style={{ color: 'var(--text-dim)', fontSize: 11 }}>{row.client}</div>
            </td>
            <td>
              <span className={`badge ${row.connected ? 'badge-active' : 'badge-inactive'}`}>
                {row.connected ? 'connected' : 'not connected'}
              </span>
            </td>
            <td style={{ color: 'var(--text-sub)', fontSize: 12 }}>
              {row.email ?? '—'}
            </td>
            <td style={{ color: 'var(--text-sub)', fontSize: 12 }}>
              {row.updatedAt ? new Date(row.updatedAt).toLocaleString() : '—'}
            </td>
            <td style={{ color: 'var(--text-sub)', fontSize: 12 }}>
              {row.lastAudit?.at ? (
                <>
                  {formatAuditAction(row.lastAudit.action)}
                  <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>{new Date(row.lastAudit.at).toLocaleString()}</div>
                </>
              ) : '—'}
            </td>
            <td>
              <button className="btn" style={{ fontSize: 11 }} onClick={() => void copyConnectLink(row)}>
                {copiedClient === row.client ? 'Copied' : 'Copy connect link'}
              </button>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

// ── Admin panel root ───────────────────────────────────────────────────────

export function AdminPanel() {
  const { session, logout, recheck } = useAuth()
  const navigate = useNavigate()
  const [workspaces, setWorkspaces] = useState<WorkspaceAdminRecord[]>([])
  const [gcalRows, setGcalRows] = useState<GoogleCalendarAdminRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [gcalLoading, setGcalLoading] = useState(true)
  const [showCreate, setShowCreate] = useState(false)
  const [impersonateError, setImpersonateError] = useState<string | null>(null)

  async function impersonate(client: string, displayName: string) {
    setImpersonateError(null)
    const res = await fetch('/api/admin/impersonate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-NXFLO-CSRF': '1' },
      credentials: 'include',
      body: JSON.stringify({ targetClient: client }),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as { error?: string }
      setImpersonateError(body.error ?? `Failed to impersonate ${displayName}.`)
      return
    }
    await recheck()
    navigate('/chat', { replace: true })
  }

  async function loadWorkspaces() {
    setLoading(true)
    try {
      const res = await fetch('/api/admin/workspaces', {
        headers: CSRF_HEADERS,
        credentials: 'include',
      })
      if (res.ok) {
        const data = await res.json() as { workspaces: WorkspaceAdminRecord[] }
        setWorkspaces(data.workspaces)
      } else if (res.status === 401 || res.status === 403) {
        // Session lost or no longer super-user — bounce to login.
        navigate('/login', { replace: true })
      }
    } finally {
      setLoading(false)
    }
  }

  async function loadGoogleCalendarStatus() {
    setGcalLoading(true)
    try {
      const res = await fetch('/api/admin/integrations/google/calendar', {
        headers: CSRF_HEADERS,
        credentials: 'include',
      })
      if (res.ok) {
        const data = await res.json() as { workspaces: GoogleCalendarAdminRecord[] }
        setGcalRows(data.workspaces)
      } else if (res.status === 401 || res.status === 403) {
        navigate('/login', { replace: true })
      } else {
        setGcalRows([])
      }
    } finally {
      setGcalLoading(false)
    }
  }

  async function refreshAdminData() {
    await Promise.all([
      loadWorkspaces(),
      loadGoogleCalendarStatus(),
    ])
  }

  useEffect(() => {
    void refreshAdminData()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const totalCost = workspaces.filter(w => w.active).reduce((s, w) => s + w.costUsd, 0)

  return (
    <div className="admin-layout">
      <div className="admin-header">
        <div className="sidebar-logo"><span className="brand-wordmark">nxflo</span><span style={{ color: 'var(--accent)' }}>.ai</span> <span>/ admin</span></div>
        <div style={{ display: 'flex', gap: 8 }}>
          <a className="btn" href="/admin/monitoring" style={{ textDecoration: 'none', display: 'inline-block', textAlign: 'center' }}>Monitoring</a>
          <a className="btn" href="/analytics" style={{ textDecoration: 'none', display: 'inline-block', textAlign: 'center' }}>Analytics</a>
          <button className="btn" onClick={() => navigate('/chat')}>Back to chat</button>
          <button className="btn" onClick={() => logout()}>Sign out</button>
        </div>
      </div>

      <div className="admin-body">
        <div className="admin-stats">
          <div className="stat-card">
            <div className="stat-value">{workspaces.filter(w => w.active).length}</div>
            <div className="stat-label">Active workspaces</div>
          </div>
          <div className="stat-card">
            <div className="stat-value">${totalCost.toFixed(2)}</div>
            <div className="stat-label">API cost this month</div>
          </div>
        </div>

        <div className="admin-section-header">
          <h2>Workspaces</h2>
          <button className="send-btn" onClick={() => setShowCreate(true)}>+ New workspace</button>
        </div>

        {impersonateError && (
          <p style={{ color: 'var(--red, #f87171)', marginTop: 8, fontSize: 12 }}>{impersonateError}</p>
        )}

        {loading ? (
          <p style={{ color: 'var(--text-dim)' }}>Loading…</p>
        ) : (
          <WorkspaceTable
            workspaces={workspaces}
            currentClient={session?.client ?? null}
            onDeactivated={() => void refreshAdminData()}
            onImpersonate={impersonate}
          />
        )}

        <div className="admin-section-header" style={{ marginTop: 26 }}>
          <h2>Google Calendar</h2>
          <button className="btn" onClick={() => void loadGoogleCalendarStatus()}>Refresh</button>
        </div>
        {gcalLoading ? (
          <p style={{ color: 'var(--text-dim)' }}>Loading integration status…</p>
        ) : (
          <GoogleCalendarTable rows={gcalRows} />
        )}
      </div>

      {showCreate && (
        <CreateModal
          onCreated={() => void refreshAdminData()}
          onClose={() => setShowCreate(false)}
        />
      )}
    </div>
  )
}
