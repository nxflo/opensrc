import { useState, useEffect } from 'react'
import { Box, Text, Static } from 'ink'
import { MarkdownText } from './MarkdownText.js'
import type { ChatMessage, StatusLine } from './types.js'
import { SPINNER_FRAMES } from './types.js'

interface Props {
  client: string
  messages: ChatMessage[]
  streamingText: string
  status: StatusLine | null
  coordinator: boolean
  isWaiting: boolean
  lastTurnCost?: number | null
}

function Spinner() {
  const [frame, setFrame] = useState(0)

  useEffect(() => {
    const t = setInterval(() => setFrame(f => (f + 1) % SPINNER_FRAMES.length), 80)
    return () => clearInterval(t)
  }, [])

  return <Text color="gray">{SPINNER_FRAMES[frame]} thinking…</Text>
}

export function ChatView({ client, messages, streamingText, status, coordinator, isWaiting, lastTurnCost }: Props) {
  return (
    <Box flexDirection="column">
      {/* Header */}
      <Box marginBottom={1}>
        <Text color="cyan" bold>nxflo / {client}</Text>
        {coordinator && <Text color="gray"> [coordinator]</Text>}
        <Text color="gray">  ─────────────────────────────────</Text>
      </Box>

      {/* Completed messages */}
      <Static items={messages}>
        {(msg) => (
          <Box key={msg.id} flexDirection="column" marginBottom={1}>
            {msg.role === 'user' ? (
              <Box>
                <Text color="green">you: </Text>
                <Text>{msg.text}</Text>
              </Box>
            ) : (
              <Box flexDirection="column">
                <Text color="blue" bold>nxflo:</Text>
                <MarkdownText>{msg.text}</MarkdownText>
              </Box>
            )}
          </Box>
        )}
      </Static>

      {/* Waiting for first token */}
      {isWaiting && (
        <Box marginBottom={1}>
          <Spinner />
        </Box>
      )}

      {/* Live streaming response — plain text to avoid partial-markdown flicker */}
      {streamingText !== '' && (
        <Box flexDirection="column" marginBottom={1}>
          <Text color="blue" bold>nxflo:</Text>
          <Text wrap="wrap">{streamingText}</Text>
        </Box>
      )}

      {/* Tool / agent status */}
      {status && (
        <Box marginBottom={1}>
          <Text color="gray">
            {status.type === 'agent'
              ? `  ↳ worker: ${status.label}…`
              : `  ↳ ${status.label}…`}
          </Text>
        </Box>
      )}

      {/* Cost footer */}
      {lastTurnCost != null && lastTurnCost > 0 && (
        <Box>
          <Text dimColor>{`  $${lastTurnCost.toFixed(4)}`}</Text>
        </Box>
      )}
    </Box>
  )
}
