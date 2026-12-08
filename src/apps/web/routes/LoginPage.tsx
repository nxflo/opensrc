import { useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { WorkspaceLogin } from '../WorkspaceLogin.js'
import { useAuth } from '../contexts/AuthContext.js'

export function LoginPage() {
  const navigate = useNavigate()
  const { recheck } = useAuth()

  const handleSession = useCallback(() => {
    void recheck().then((session) => {
      navigate(session?.onboarded === false ? '/onboarding' : '/chat', { replace: true })
    })
  }, [navigate, recheck])

  return <WorkspaceLogin onSession={handleSession} />
}

