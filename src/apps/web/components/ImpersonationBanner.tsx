import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext.js'
import { BrandName } from './BrandName.js'

const CSRF_HEADERS = { 'X-NXFLO-CSRF': '1' } as const

export function ImpersonationBanner() {
  const { session, recheck } = useAuth()
  const navigate = useNavigate()
  const [exiting, setExiting] = useState(false)

  if (!session?.impersonating) return null

  async function exitImpersonation() {
    setExiting(true)
    try {
      await fetch('/api/admin/impersonate/exit', {
        method: 'POST',
        headers: CSRF_HEADERS,
        credentials: 'include',
      })
    } catch {
      // Best-effort: even on network error, cookie is cleared server-side or
      // will expire; refresh the session locally.
    }
    await recheck()
    navigate('/admin', { replace: true })
    setExiting(false)
  }

  const impersonating = session.impersonating

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        backgroundColor: '#f59e0b',
        color: '#050507',
        padding: '8px 16px',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        fontFamily: "'Space Grotesk', sans-serif",
        fontSize: 13,
        letterSpacing: '0.04em',
        borderBottom: '1px solid rgba(0,0,0,0.2)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
          visibility
        </span>
        <span>
          Acting as <strong><BrandName value={session.displayName} /></strong>
          <span style={{ opacity: 0.7, marginLeft: 8 }}>
            (signed in as <BrandName value={impersonating.originalDisplayName} />)
          </span>
        </span>
      </div>
      <button
        onClick={() => void exitImpersonation()}
        disabled={exiting}
        style={{
          background: 'rgba(0,0,0,0.35)',
          color: '#f59e0b',
          border: 'none',
          padding: '6px 14px',
          fontFamily: 'inherit',
          fontSize: 12,
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
          cursor: exiting ? 'wait' : 'pointer',
          fontWeight: 600,
        }}
      >
        {exiting ? 'Exiting…' : 'Exit impersonation'}
      </button>
    </div>
  )
}
