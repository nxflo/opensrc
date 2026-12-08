import { useEffect, useState } from 'react'
import type { DaemonEvent } from '../types.js'
import { useWebSocketContext } from '../contexts/WebSocketContext.js'

interface LeadToast {
  id: string
  title: string
  body: string
  createdAt: number
}

const TOAST_TTL_MS = 10_000

function toastId(event: Extract<DaemonEvent, { type: 'crm_lead_created' }>): string {
  return `${event.lead.sourceId}:${Date.now()}`
}

function bodyFor(event: Extract<DaemonEvent, { type: 'crm_lead_created' }>): string {
  const parts = [event.lead.email, event.lead.phone, event.lead.source]
    .filter((value): value is string => Boolean(value))
  return parts.join(' | ')
}

function notifyBrowser(title: string, body: string): void {
  if (typeof window === 'undefined') return
  if (!('Notification' in window)) return
  if (window.Notification.permission !== 'granted') return
  if (document.visibilityState !== 'hidden') return
  try {
    new window.Notification(title, { body, tag: 'nxflo-crm-lead' })
  } catch {
    // Browser notifications are best effort; the in-app toast still appears.
  }
}

function withoutToast(toasts: LeadToast[], id: string): LeadToast[] {
  return toasts.filter(item => item.id !== id)
}

export function RealtimeNotifications() {
  const { onEvent } = useWebSocketContext()
  const [toasts, setToasts] = useState<LeadToast[]>([])

  useEffect(() => {
    return onEvent(event => {
      if (event.type !== 'crm_lead_created') return

      const title = 'New CRM lead'
      const body = bodyFor(event) || event.message
      const toast: LeadToast = {
        id: toastId(event),
        title,
        body: event.message ? `${event.message}${body ? ` | ${body}` : ''}` : body,
        createdAt: Date.now(),
      }

      setToasts(prev => [toast, ...prev].slice(0, 4))
      notifyBrowser(title, toast.body)

      window.setTimeout(() => {
        setToasts(prev => withoutToast(prev, toast.id))
      }, TOAST_TTL_MS)
    })
  }, [onEvent])

  if (toasts.length === 0) return null

  return (
    <div
      aria-live="polite"
      aria-label="Realtime notifications"
      style={{
        position: 'fixed',
        right: 16,
        bottom: 34,
        zIndex: 1200,
        display: 'grid',
        gap: 8,
        width: 'min(360px, calc(100vw - 32px))',
        pointerEvents: 'none',
      }}
    >
      {toasts.map(toast => (
        <div
          key={toast.id}
          style={{
            border: '1px solid rgba(52, 211, 153, 0.36)',
            background: 'rgba(5, 5, 7, 0.9)',
            backdropFilter: 'blur(14px)',
            boxShadow: '0 16px 48px rgba(0, 0, 0, 0.36)',
            color: 'var(--text-primary)',
            padding: '12px 14px',
            borderRadius: 8,
            pointerEvents: 'auto',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'start', justifyContent: 'space-between', gap: 10 }}>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  color: 'var(--status-green)',
                  fontSize: 11,
                  fontWeight: 700,
                  letterSpacing: '0.08em',
                  textTransform: 'uppercase',
                  marginBottom: 4,
                }}
              >
                {toast.title}
              </div>
              <div style={{ color: 'var(--text-secondary)', fontSize: 13, lineHeight: 1.45 }}>
                {toast.body}
              </div>
            </div>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => setToasts(prev => withoutToast(prev, toast.id))}
              style={{
                border: 0,
                background: 'transparent',
                color: 'var(--text-dimmed)',
                cursor: 'pointer',
                fontSize: 18,
                lineHeight: 1,
                padding: 0,
              }}
            >
              x
            </button>
          </div>
          <a
            href="/data"
            style={{
              display: 'inline-block',
              color: 'var(--accent-blue)',
              fontSize: 12,
              marginTop: 8,
              textDecoration: 'none',
            }}
          >
            Open CRM
          </a>
        </div>
      ))}
    </div>
  )
}
