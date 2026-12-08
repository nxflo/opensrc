import { createContext, type PropsWithChildren, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import type { WorkspaceStatus } from '../types.js'

const CSRF_HEADER = 'X-NXFLO-CSRF'
const CSRF_VALUE = '1'

export interface AuthContextValue {
  session: WorkspaceStatus | null
  isLoading: boolean
  logout: () => void
  recheck: () => Promise<WorkspaceStatus | null>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: PropsWithChildren) {
  const [session, setSession] = useState<WorkspaceStatus | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const navigate = useNavigate()
  const refreshInFlight = useRef<Promise<boolean> | null>(null)

  const refreshSession = useCallback(async (): Promise<boolean> => {
    if (refreshInFlight.current) return refreshInFlight.current

    const refresh = (async () => {
      try {
        const res = await fetch('/api/auth/refresh', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            [CSRF_HEADER]: CSRF_VALUE,
          },
          body: '{}',
          credentials: 'include',
          signal: AbortSignal.timeout(8_000),
        })
        return res.ok
      } catch {
        return false
      } finally {
        refreshInFlight.current = null
      }
    })()

    refreshInFlight.current = refresh
    return refresh
  }, [])

  const recheck = useCallback(async (): Promise<WorkspaceStatus | null> => {
    setIsLoading(true)
    try {
      const res = await fetch('/api/workspace/status', {
        headers: { [CSRF_HEADER]: CSRF_VALUE },
        credentials: 'include',
        signal: AbortSignal.timeout(10_000),
      })

      if (res.ok) {
        const data = await res.json() as WorkspaceStatus
        setSession(data)
        return data
      }

      if (res.status === 401) {
        const refreshed = await refreshSession()
        if (!refreshed) {
          setSession(null)
          return null
        }

        const retry = await fetch('/api/workspace/status', {
          headers: { [CSRF_HEADER]: CSRF_VALUE },
          credentials: 'include',
          signal: AbortSignal.timeout(10_000),
        })

        if (!retry.ok) {
          setSession(null)
          return null
        }

        const data = await retry.json() as WorkspaceStatus
        setSession(data)
        return data
      }

      if (res.status !== 401) {
        setSession(null)
        return null
      }
      return null
    } catch {
      setSession(null)
      return null
    } finally {
      setIsLoading(false)
    }
  }, [refreshSession])

  const logout = useCallback(() => {
    void (async () => {
      try {
        await fetch('/api/auth/revoke', {
          method: 'POST',
          headers: { [CSRF_HEADER]: CSRF_VALUE },
          credentials: 'include',
          signal: AbortSignal.timeout(8_000),
        })
      } catch {
        // Ignore revoke errors and continue clearing local auth state.
      } finally {
        setSession(null)
        setIsLoading(false)
        navigate('/login', { replace: true })
      }
    })()
  }, [navigate])

  useEffect(() => {
    void recheck()
  }, [recheck])

  useEffect(() => {
    if (!session) return

    const id = window.setInterval(() => {
      void refreshSession()
    }, 10 * 60 * 1000)

    return () => {
      window.clearInterval(id)
    }
  }, [session, refreshSession])

  const value = useMemo<AuthContextValue>(() => ({
    session,
    isLoading,
    logout,
    recheck,
  }), [session, isLoading, logout, recheck])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const value = useContext(AuthContext)
  if (!value) {
    throw new Error('useAuth must be used inside an AuthProvider')
  }
  return value
}
