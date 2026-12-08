import { Outlet, useLocation } from 'react-router-dom'
import { useState } from 'react'
import { Sidebar } from '../components/Sidebar.js'
import { ImpersonationBanner } from '../components/ImpersonationBanner.js'
import { useAuth } from '../contexts/AuthContext.js'
import { useWebSocketContext } from '../contexts/WebSocketContext.js'

export function AppShell() {
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: 'transparent', position: 'relative' }}>
      <div
        aria-hidden
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 0,
          pointerEvents: 'none',
          background: '#050507',
        }}
      />
      <div style={{ display: 'flex', flex: 1, minHeight: 0, position: 'relative', zIndex: 1 }}>
        {/* Mobile backdrop */}
        {mobileOpen && (
          <div
            onClick={() => setMobileOpen(false)}
            style={{
              position: 'fixed',
              inset: 0,
              backgroundColor: 'rgba(0,0,0,0.5)',
              zIndex: 40,
            }}
          />
        )}

        {/* Sidebar — mobile drawer */}
        <div
          style={{
            position: 'fixed',
            left: mobileOpen ? 0 : '-240px',
            top: 0,
            bottom: 22, // clears the status bar
            zIndex: 50,
            transition: 'left 0.2s ease',
          }}
          className="sidebar-mobile-drawer"
        >
          <Sidebar
            collapsed={false}
            onToggleCollapse={() => setMobileOpen(false)}
            onNavigate={() => setMobileOpen(false)}
          />
        </div>

        {/* Desktop sidebar */}
        <div className="sidebar-desktop">
          <Sidebar
            collapsed={collapsed}
            onToggleCollapse={() => setCollapsed(!collapsed)}
          />
        </div>

        {/* Main content column */}
        <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column', minWidth: 0, background: 'var(--aw-bg-body)' }}>
          <ImpersonationBanner />
          <div className="mobile-topbar">
            <button
              aria-label="Open navigation"
              onClick={() => setMobileOpen(true)}
              style={{
                background: 'none',
                border: 'none',
                color: 'var(--aw-text-secondary)',
                cursor: 'pointer',
                padding: '8px',
              }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: '22px' }}>menu</span>
            </button>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
              <span className="brand-wordmark" style={{ fontSize: 15, color: 'var(--aw-text-strong)' }}>nxflo</span>
            </span>
            <div style={{ width: '38px' }} />
          </div>
          <Outlet />
        </div>
      </div>

      {/* Status bar is its own component so it can subscribe to WS / auth /
          location without re-rendering AppShell — and therefore the entire
          Outlet — on every tick. Critical for responsiveness. */}
      <StatusBar />
    </div>
  )
}

// Isolated so AppShell stays free of hooks that change frequently.
function StatusBar() {
  const { session } = useAuth()
  const { connected } = useWebSocketContext()
  const location = useLocation()

  const section = (() => {
    const p = location.pathname
    if (p === '/' || p.startsWith('/chat')) return 'chat'
    if (p.startsWith('/data')) return 'data'
    if (p.startsWith('/workflows')) return 'workflows'
    if (p.startsWith('/integrations')) return 'integrations'
    if (p.startsWith('/analytics/content')) return 'calendar'
    if (p.startsWith('/analytics')) return 'analytics'
    if (p.startsWith('/memory')) return 'memory'
    if (p.startsWith('/library')) return 'library'
    if (p.startsWith('/intel')) return 'intel'
    if (p.startsWith('/settings')) return 'settings'
    if (p.startsWith('/admin')) return 'admin'
    return p.replace(/^\//, '') || '/'
  })()

  return (
    <footer className="ed-statusbar">
      <div className="item">
        <span className="dot" style={{ background: connected ? 'var(--status-green)' : 'var(--error-red)', boxShadow: connected ? '0 0 6px rgba(52,211,153,0.55)' : undefined }} />
        <span>{connected ? 'online' : 'reconnecting'}</span>
      </div>
      <div className="item">{section}</div>
      {session?.client && <div className="item">{session.client}</div>}
      <div className="item spacer" />
      <div className="item">UTF-8</div>
      <div className="item">LF</div>
      <div className="item">{window.location.host}</div>
    </footer>
  )
}
