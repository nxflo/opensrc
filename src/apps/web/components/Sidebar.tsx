import React, { useEffect, useMemo, useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext.js'
import { useWebSocketContext } from '../contexts/WebSocketContext.js'
import { useSession } from '../contexts/SessionContext.js'
import type { SessionMeta } from '../types.js'
import { BrandName, isNxfloName } from './BrandName.js'

interface WorkspaceOption {
  client: string
  displayName: string
}

interface SidebarProps {
  collapsed: boolean;
  onToggleCollapse: () => void;
  sessions?: SessionMeta[]
  activeSessionId?: string | null
  workspaceName?: string | null
  connected?: boolean
  onCreateSession?: () => void
  onLoadSession?: (id: string) => void
  onNavigate?: () => void
}

export function Sidebar({
  collapsed,
  onToggleCollapse,
  sessions: propSessions,
  activeSessionId: propActiveSessionId,
  workspaceName: propWorkspaceName,
  connected: propConnected,
  onCreateSession: propOnCreateSession,
  onLoadSession: propOnLoadSession,
  onNavigate,
}: SidebarProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { session, logout } = useAuth()
  const { connected: socketConnected } = useWebSocketContext()
  const sessionContext = useSession()

  const sessions = propSessions ?? sessionContext.sessions
  const activeSessionId = typeof propActiveSessionId === 'undefined' ? sessionContext.activeSessionId : propActiveSessionId
  const workspaceName = propWorkspaceName ?? session?.displayName
  const connected = typeof propConnected === 'undefined' ? socketConnected : propConnected
  const onCreateSession = propOnCreateSession ?? sessionContext.createSession
  const onLoadSession = propOnLoadSession ?? sessionContext.loadSession
  const onDeleteSession = sessionContext.deleteSession
  // `deletingSessionId` is genuinely needed — disables the row + dims it
  // while the DELETE is in-flight. Hover state was redundant: it just
  // controlled delete-button visibility, which CSS `:hover` does for free.
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null)

  async function handleDeleteSession(e: React.MouseEvent, sessionId: string, label: string) {
    e.stopPropagation()
    if (deletingSessionId) return
    if (!window.confirm(`Delete this chat?\n\n"${label.slice(0, 80)}"\n\nThis cannot be undone.`)) return
    setDeletingSessionId(sessionId)
    try {
      await onDeleteSession(sessionId)
    } finally {
      setDeletingSessionId(null)
    }
  }

  function goTo(path: string) {
    navigate(path)
    onNavigate?.()
  }

  const [workspaces, setWorkspaces] = useState<WorkspaceOption[] | null>(null)
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [switching, setSwitching] = useState(false)

  useEffect(() => {
    if (!session) return
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch('/api/workspace/available', {
          credentials: 'include',
          headers: { 'X-NXFLO-CSRF': '1' },
        })
        if (!res.ok) return
        const data = await res.json() as { available: WorkspaceOption[] }
        if (!cancelled) setWorkspaces(data.available ?? [])
      } catch { /* silent */ }
    })()
    return () => { cancelled = true }
  }, [session])

  async function switchWorkspace(client: string) {
    if (switching) return
    setSwitching(true)
    setSwitcherOpen(false)
    try {
      const res = await fetch('/api/workspace/switch', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-NXFLO-CSRF': '1' },
        body: JSON.stringify({ client }),
      })
      if (!res.ok) {
        setSwitching(false)
        return
      }
      window.location.href = '/chat'
    } catch {
      setSwitching(false)
    }
  }

  // Memoized — only re-allocates when super-user flag flips. Pre-fix this
  // was a fresh array every render, contributing to GC churn during chat
  // streaming when the parent re-rendered ~30-60×/sec.
  const navItems = useMemo(() => {
    const permissions = new Set(session?.permissions ?? [])
    const canData = permissions.has('data_export')
    const canWorkflow = permissions.has('workflow_edit') || permissions.has('workflow_run')
    const canIntegrations = permissions.has('integration_connect')
    return [
      { label: "CHAT", path: "/chat", icon: "chat_bubble" },
      ...(canData ? [{ label: "DATA", path: "/data", icon: "table_view" }] : []),
      ...(canWorkflow ? [{ label: "WORKFLOWS", path: "/workflows", icon: "schema" }] : []),
      ...(canData ? [{ label: "LIBRARY", path: "/library", icon: "folder" }] : []),
      ...(canIntegrations ? [{ label: "INTEGRATIONS", path: "/integrations", icon: "extension" }] : []),
      { label: "ANALYTICS", path: "/analytics", icon: "analytics" },
      { label: "SETTINGS", path: "/settings", icon: "settings" },
      // Super-user only: appended iff session.isSuperuser. The Intel surface
      // is gated server-side too — typing the URL as a regular seat 401s.
      ...(session?.isSuperuser ? [{ label: "INTEL", path: "/intel/auto/sioux-falls", icon: "explore" }] : []),
      // AdminPanel also guards directly so a regular seat typing /admin gets bounced server-side.
      ...(session?.isSuperuser ? [{ label: "ADMIN", path: "/admin", icon: "shield_person" }] : []),
    ]
  }, [session?.isSuperuser, session?.permissions])

  const activeNavPath = useMemo(() => navItems.reduce<string | null>((best, item) => {
    const matches = location.pathname === item.path || location.pathname.startsWith(`${item.path}/`)
    if (!matches) return best
    return !best || item.path.length > best.length ? item.path : best
  }, null), [navItems, location.pathname])

  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        borderRight: "1px solid var(--aw-line)",
        transition: "width 0.16s ease",
        width: collapsed ? "44px" : "220px",
        minWidth: collapsed ? "44px" : "220px",
        backgroundColor: "var(--aw-bg-container)",
        overflow: "hidden",
        flexShrink: 0,
        fontFamily: "var(--aw-font)",
      }}
    >
      {/* Header — compact title bar, like VS Code's "Explorer" header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: collapsed ? "center" : "space-between",
          padding: collapsed ? "8px 0" : "8px 14px",
          borderBottom: "1px solid var(--aw-line)",
          minHeight: "38px",
          cursor: "pointer",
          gap: 8,
        }}
        onClick={() => goTo('/chat')}
      >
        {collapsed ? (
          <span className="brand-wordmark" aria-label="nxflo" style={{ fontSize: 18, lineHeight: 1, color: "var(--aw-text-strong)" }}>n</span>
        ) : (
          <>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span className="brand-wordmark" style={{
                fontSize: 14,
                color: "var(--aw-text)",
              }}>
                nxflo
              </span>
            </span>
            <span style={{
              fontFamily: "var(--aw-mono)",
              fontSize: 10,
              color: "var(--aw-text-secondary)",
            }}>
              workspace
            </span>
          </>
        )}
      </div>

      {/* New Session Button — VS Code "primary" style (filled blue) */}
      {!collapsed && (
        <div style={{ padding: "10px 12px 8px" }}>
          <button
            onClick={() => {
              onCreateSession()
              goTo('/chat')
            }}
            style={{
              width: "100%",
              height: "26px",
              backgroundColor: "var(--aw-orange)",
              border: "1px solid var(--aw-orange)",
              borderRadius: "2px",
              color: "#ffffff",
              fontFamily: "var(--aw-font)",
              fontSize: "12px",
              fontWeight: 500,
              cursor: "pointer",
            }}
          >
            + new session
          </button>
        </div>
      )}

      {/* Session List — VS Code "Open Editors" style: dense rows, 22px each */}
      {!collapsed && (
        <>
          <div style={{
            padding: "8px 14px 4px",
            fontFamily: "var(--aw-font)",
            fontSize: 11,
            fontWeight: 700,
            letterSpacing: "0.04em",
            textTransform: "uppercase",
            color: "var(--aw-text-secondary)",
          }}>
            sessions
          </div>
          <div style={{ flex: 1, overflowY: "auto", overflowX: "hidden" }}>
            {/* Hover background + delete-button visibility are handled by
                CSS `:hover` (see editorial.css `.session-row`). Pre-fix we
                used a `hoveredSessionId` state + onMouseEnter style mutations
                that triggered a full Sidebar re-render on every mouse-move
                across a session row. */}
            {sessions.map((session) => {
              const active = activeSessionId === session.id
              const deleting = deletingSessionId === session.id
              const label = session.lastPrompt ?? `session ${session.id.slice(0, 8)}`
              return (
                <div
                  key={session.id}
                  className={`session-row${active ? " is-active" : ""}`}
                  style={{ opacity: deleting ? 0.4 : 1 }}
                  onClick={() => {
                    onLoadSession(session.id)
                    goTo('/chat')
                  }}
                >
                  <div className="session-row-body">
                    <p className="session-row-label">{label}</p>
                    <span className="session-row-meta">
                      {new Date(session.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="session-row-delete"
                    onClick={(e) => void handleDeleteSession(e, session.id, label)}
                    disabled={deleting}
                    title="Delete chat"
                    aria-label={`Delete session ${label}`}
                  >
                    <span className="material-symbols-outlined" style={{ fontSize: 14 }}>
                      close
                    </span>
                  </button>
                </div>
              )
            })}
          </div>
        </>
      )}

      {/* Divider */}
      <div style={{ height: "1px", backgroundColor: "var(--aw-line)" }} />

      {/* Navigation — VS Code activity bar density (22px high rows) */}
      <div style={{ paddingTop: 4, paddingBottom: 4 }}>
        {navItems.map((item) => {
          const isActive = activeNavPath === item.path;
          return (
            <button
              key={item.path}
              onClick={() => goTo(item.path)}
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                paddingLeft: collapsed ? 0 : 11,
                paddingRight: collapsed ? 0 : 14,
                paddingTop: 0,
                paddingBottom: 0,
                height: 26,
                transition: "background-color 0.08s",
                border: "none",
                backgroundColor: isActive ? "var(--aw-bg-row-select)" : "transparent",
                borderLeft: isActive ? "3px solid var(--aw-orange)" : "3px solid transparent",
                color: isActive ? "var(--aw-text-strong)" : "var(--aw-text)",
                cursor: "pointer",
                justifyContent: collapsed ? "center" : "flex-start",
                fontFamily: "var(--aw-font)",
              }}
              onMouseEnter={(e) => {
                if (!isActive) {
                  e.currentTarget.style.backgroundColor = "var(--aw-bg-row-hover)";
                }
              }}
              onMouseLeave={(e) => {
                if (!isActive) {
                  e.currentTarget.style.backgroundColor = "transparent";
                }
              }}
              title={collapsed ? item.label : undefined}
              // The icon ligature is text ("settings"), so without this the accessible name
              // reads "settings SETTINGS" and collides with any button whose label contains it.
              aria-label={item.label}
            >
              <span className="material-symbols-outlined" aria-hidden="true" style={{ fontSize: 16 }}>
                {item.icon}
              </span>
              {!collapsed && (
                <span style={{
                  marginLeft: 10,
                  fontSize: 13,
                  fontWeight: isActive ? 500 : 400,
                  letterSpacing: 0,
                  textTransform: "none",
                }}>
                  {item.label.toLowerCase()}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Bottom */}
      <div
        style={{ padding: "16px", borderTop: "1px solid rgba(255, 255, 255, 0.06)" }}
      >
            {!collapsed && (
              <div style={{ position: 'relative', marginBottom: '8px' }}>
                <button
                  onClick={() => setSwitcherOpen(v => !v)}
                  disabled={!workspaces || workspaces.length < 2 || switching}
                  style={{
                    background: 'transparent',
                    border: '1px solid rgba(255,255,255,0.08)',
                    color: 'rgba(255,255,255,0.55)',
                    cursor: workspaces && workspaces.length > 1 && !switching ? 'pointer' : 'default',
                    padding: '6px 10px',
                    width: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: '10px',
                    letterSpacing: 0,
                    textTransform: 'none',
                  }}
                >
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {switching ? 'switching…' : <BrandName value={workspaceName} />}
                  </span>
                  {workspaces && workspaces.length > 1 && (
                    <span className="material-symbols-outlined" style={{ fontSize: '14px', marginLeft: '6px', opacity: 0.6 }}>
                      {switcherOpen ? 'expand_less' : 'expand_more'}
                    </span>
                  )}
                </button>
                {switcherOpen && workspaces && (
                  <div style={{
                    position: 'absolute',
                    bottom: '100%',
                    left: 0,
                    right: 0,
                    marginBottom: '4px',
                    background: 'rgba(10,10,15,0.92)',
                    backdropFilter: 'blur(12px)',
                    border: '1px solid rgba(255,255,255,0.10)',
                    zIndex: 10,
                    maxHeight: '240px',
                    overflowY: 'auto',
                  }}>
                    {workspaces.map(w => {
                      const displayLabel = w.displayName?.trim() || w.client
                      const isCurrent = displayLabel.toLowerCase() === (workspaceName ?? '').trim().toLowerCase()
                      return (
                        <button
                          key={w.client}
                          onClick={() => !isCurrent && switchWorkspace(w.client)}
                          disabled={isCurrent}
                          style={{
                            display: 'block',
                            width: '100%',
                            textAlign: 'left',
                            background: isCurrent ? 'rgba(255,255,255,0.06)' : 'transparent',
                            color: isCurrent ? '#d9dde5' : '#e8e8ed',
                            border: 'none',
                            borderBottom: '1px solid rgba(255,255,255,0.04)',
                            padding: '8px 10px',
                            cursor: isCurrent ? 'default' : 'pointer',
                            fontSize: '12px',
                          }}
                        >
                          <span style={{ display: 'block', fontWeight: 500 }}>
                            <BrandName value={displayLabel} />
                          </span>
                          <span style={{ display: 'block', fontSize: '10px', color: 'rgba(255,255,255,0.35)', fontFamily: "'Space Grotesk', sans-serif", letterSpacing: '0.04em' }}>
                            {isNxfloName(w.client) ? <BrandName value={w.client} /> : w.client}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )}
            <span
              className="material-symbols-outlined"
              style={{
                fontSize: "12px",
                color: connected ? "#34d399" : "rgba(255, 255, 255, 0.35)",
                marginRight: "6px",
                transform: "translateY(1px)",
              }}
            >
              {connected ? "wifi" : "wifi_off"}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '8px' }}>
          <button
            onClick={onToggleCollapse}
            style={{
              background: "none",
              border: "none",
              color: "rgba(255, 255, 255, 0.3)",
              cursor: "pointer",
              padding: "4px"
            }}
          >
            <span className="material-symbols-outlined" style={{ fontSize: "20px" }}>
              {collapsed ? "chevron_right" : "chevron_left"}
            </span>
          </button>
          {!collapsed && (
            <button
              onClick={() => logout()}
              style={{
                background: "none",
                border: "none",
                color: "rgba(255, 255, 255, 0.2)",
                cursor: "pointer",
                padding: "4px",
                marginLeft: "auto",
              }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: "18px" }}>logout</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
