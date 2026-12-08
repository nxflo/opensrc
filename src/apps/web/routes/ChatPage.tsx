import { useNavigate } from 'react-router-dom'
import { Chat } from '../components/ChatSurface.js'
import { useAuth } from '../contexts/AuthContext.js'
import { useSession } from '../contexts/SessionContext.js'

export function ChatPage() {
  const navigate = useNavigate()
  const { session: wsStatus } = useAuth()
  const {
    messages,
    streamingText,
    isStreaming,
    isWaiting,
    lastCost,
    activity,
    activeSessionId,
    sendMessage,
    createSession,
    interrupt,
  } = useSession()

  const statusLabel = activity.find(item => item.status === 'start')?.label ?? null

  if (!wsStatus) return null

  return (
    <Chat
      displayName={wsStatus.displayName ?? ''}
      billingStatus={wsStatus.billing?.status}
      billingEnabled={Boolean(wsStatus.billing?.configured?.enabled)}
      messages={messages}
      streamingText={streamingText}
      statusLabel={statusLabel}
      isStreaming={isStreaming}
      isWaiting={isWaiting}
      lastCost={lastCost}
      canInterrupt={Boolean(activeSessionId)}
      activity={activity}
      onNewChat={createSession}
      onSend={(payload) => sendMessage(payload.wireText, payload.displayText)}
      onInterrupt={interrupt}
      onOpenDashboard={() => navigate('/analytics')}
    />
  )
}
