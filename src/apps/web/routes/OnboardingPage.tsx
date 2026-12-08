import { Navigate, useNavigate } from 'react-router-dom'
import { OnboardingWizard } from '../OnboardingWizard.js'
import { useAuth } from '../contexts/AuthContext.js'

export function OnboardingPage() {
  const navigate = useNavigate()
  const { session, isLoading, recheck } = useAuth()

  if (isLoading) return <div className="no-client">Loading...</div>
  if (!session) return <Navigate to="/login" replace />
  if (session.onboarded) return <Navigate to="/chat" replace />

  return (
    <OnboardingWizard
      displayName={session.displayName ?? ''}
      onComplete={async () => {
        await recheck()
        navigate('/chat', { replace: true })
      }}
    />
  )
}

