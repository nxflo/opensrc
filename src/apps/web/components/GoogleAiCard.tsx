import { useEffect, useState, type CSSProperties } from 'react'

// Per-workspace Google AI (Gemini / AI Studio) BYOK key. Stores the customer's
// own key so they can build on Google's AI platform. The key is write-only from
// the UI's perspective — the status endpoint never returns it. Monochrome,
// matches the Integrations editorial tokens.

const CSRF = { 'Content-Type': 'application/json', 'X-NXFLO-CSRF': '1' } as const

interface GoogleAiStatus {
  connected: boolean
  label?: string
  connectedAt?: string
  updatedAt?: string
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, credentials: 'include', headers: { ...CSRF, ...(init?.headers ?? {}) } })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let message = text || res.statusText
    try { message = (JSON.parse(text) as { error?: string }).error ?? message } catch { /* keep text */ }
    throw new Error(message)
  }
  return res.json() as Promise<T>
}

export function GoogleAiCard() {
  const [status, setStatus] = useState<GoogleAiStatus | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const s = await api<GoogleAiStatus>('/api/integrations/google-ai/status')
        if (!cancelled) setStatus(s)
      } catch {
        if (!cancelled) setStatus({ connected: false })
      }
    })()
    return () => { cancelled = true }
  }, [])

  async function connect() {
    const key = apiKey.trim()
    if (!key) { setError('Paste your Google AI API key first.'); return }
    setBusy(true); setError(null); setNotice(null)
    try {
      const s = await api<GoogleAiStatus>('/api/integrations/google-ai/connect', {
        method: 'POST',
        body: JSON.stringify({ apiKey: key, label: label.trim() || undefined }),
      })
      setStatus(s)
      setApiKey('')
      setNotice('Google AI key saved.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the key.')
    } finally {
      setBusy(false)
    }
  }

  async function disconnect() {
    setBusy(true); setError(null); setNotice(null)
    try {
      await api('/api/integrations/google-ai/disconnect', { method: 'POST', body: JSON.stringify({}) })
      setStatus({ connected: false })
      setNotice('Google AI key removed.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not disconnect.')
    } finally {
      setBusy(false)
    }
  }

  const connected = status?.connected === true

  return (
    <div className="p-4" style={panel}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 4 }}>
        <h3 style={{ margin: 0, fontSize: 14, color: 'var(--aw-text-strong)', fontWeight: 700 }}>Google AI (Gemini / AI Studio)</h3>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontFamily: 'var(--aw-mono)', fontSize: 11, color: connected ? 'var(--aw-status-success)' : 'var(--aw-text-disabled)' }}>
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: connected ? 'var(--aw-status-success)' : 'var(--aw-text-disabled)' }} />
          {connected ? 'connected' : 'not connected'}
        </span>
      </div>
      <p style={{ margin: '0 0 12px', fontSize: 12, color: 'var(--aw-text-secondary)' }}>
        Bring your own Google AI Studio key so this workspace can build on Google's AI platform. Get one at aistudio.google.com/app/apikey. Stored encrypted per workspace; never shown again after saving.
      </p>

      {connected ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 12, color: 'var(--aw-text)' }}>
            Key on file{status?.label ? ` (${status.label})` : ''}{status?.updatedAt ? ` · updated ${new Date(status.updatedAt).toLocaleDateString()}` : ''}.
          </span>
          <button type="button" style={ghostBtn} disabled={busy} onClick={() => void disconnect()}>Disconnect</button>
          <button type="button" style={ghostBtn} disabled={busy} onClick={() => setStatus({ connected: false })}>Replace key</button>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,2fr) minmax(0,1fr) auto', gap: 8, alignItems: 'center' }}>
          <input
            type="password"
            value={apiKey}
            onChange={e => setApiKey(e.target.value)}
            placeholder="AIza… (your Google AI Studio key)"
            autoComplete="off"
            style={input}
          />
          <input
            type="text"
            value={label}
            onChange={e => setLabel(e.target.value)}
            placeholder="Label (optional)"
            style={input}
          />
          <button type="button" style={primaryBtn} disabled={busy || !apiKey.trim()} onClick={() => void connect()}>
            {busy ? 'Saving…' : 'Connect'}
          </button>
        </div>
      )}

      {error && <div style={{ marginTop: 10, fontSize: 12, color: 'var(--aw-status-error)' }}>{error}</div>}
      {notice && <div style={{ marginTop: 10, fontSize: 12, color: 'var(--aw-status-success)' }}>{notice}</div>}
    </div>
  )
}

const panel: CSSProperties = {
  backgroundColor: 'var(--aw-bg-container)',
  border: '1px solid var(--aw-line)',
  borderRadius: 4,
}
const input: CSSProperties = {
  width: '100%',
  height: 28,
  background: 'var(--aw-bg-input)',
  border: '1px solid var(--aw-line)',
  borderRadius: 2,
  color: 'var(--aw-text)',
  fontFamily: 'var(--aw-font)',
  fontSize: 12,
  padding: '0 8px',
  outline: 'none',
  boxSizing: 'border-box',
}
const primaryBtn: CSSProperties = {
  backgroundColor: 'var(--aw-orange)',
  border: '1px solid var(--aw-orange)',
  borderRadius: 2,
  color: '#050507',
  fontFamily: 'var(--aw-font)',
  fontSize: 12,
  fontWeight: 600,
  cursor: 'pointer',
  padding: '5px 14px',
  height: 28,
}
const ghostBtn: CSSProperties = {
  backgroundColor: 'var(--aw-bg-input)',
  border: '1px solid var(--aw-line-strong)',
  borderRadius: 2,
  color: 'var(--aw-text)',
  fontFamily: 'var(--aw-font)',
  fontSize: 12,
  cursor: 'pointer',
  padding: '5px 12px',
  height: 28,
}
