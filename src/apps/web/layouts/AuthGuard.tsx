import { Navigate, Outlet } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext.js'

export function AuthGuard() {
  const { session, isLoading } = useAuth()

  if (isLoading) {
    return (
      <div
        style={{
          height: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: 'transparent',
          color: '#e8e8ed',
          fontFamily: "'Space Grotesk', sans-serif",
        }}
      >
        <span
          style={{
            fontSize: '28px',
            animation: 'nxflo-loading-pulse 1.2s ease-in-out infinite',
          }}
          className="brand-wordmark"
        >
          nxflo
        </span>
      </div>
    )
  }

  if (!session) {
    return <Navigate to="/login" replace />
  }

  if (!session.onboarded) {
    return <Navigate to="/onboarding" replace />
  }

  return <Outlet />
}
