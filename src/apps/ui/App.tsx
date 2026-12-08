import { useState, useEffect, useCallback, useRef } from 'react'
import { Box, useApp, useInput } from 'ink'
import { ChatView } from './ChatView.js'
import { InputBar } from './InputBar.js'
import { DaemonClient } from './daemonClient.js'
import type { ChatMessage, StatusLine } from './types.js'
import { randomUUID } from 'crypto'

interface Props {
  client: string
  apiKey: string
  initialPrompt?: string
  resumeSessionId?: string
  coordinator: boolean
  model?: string
}

export function App({ client, apiKey, initialPrompt, resumeSessionId, coordinator, model }: Props) {
  const { exit } = useApp()
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [streamingText, setStreamingText] = useState('')
  const [status, setStatus] = useState<StatusLine | null>(null)
  const [isStreaming, setIsStreaming] = useState(false)
  const [isWaiting, setIsWaiting] = useState(false)
  const [inputHistory, setInputHistory] = useState<string[]>([])
  const [lastTurnCost, setLastTurnCost] = useState<number | null>(null)
  const sessionIdRef = useRef<string | undefined>(resumeSessionId)
  const daemonRef = useRef<DaemonClient | null>(null)

  // Ctrl+C to exit cleanly
  useInput((ch, key) => {
    if (key.ctrl && ch === 'c') {
      daemonRef.current?.disconnect()
      exit()
    }
  })

  useEffect(() => {
    const daemon = new DaemonClient()
    daemonRef.current = daemon

    daemon.connect()
      .then(() => {
        daemon.on('token', (text) => {
          setIsWaiting(false)
          setStreamingText(prev => prev + text)
        })

        daemon.on('tool_start', (name) => {
          setStatus({ type: 'tool', label: name })
        })

        daemon.on('tool_done', () => {
          setStatus(null)
        })

        daemon.on('agent_start', (description) => {
          setStatus({ type: 'agent', label: description })
        })

        daemon.on('agent_done', () => {
          setStatus(null)
        })

        daemon.on('session_created' as never, (sessionId: string) => {
          sessionIdRef.current = sessionId
        })

        daemon.on('done', (sessionId, fullText, costUsd) => {
          sessionIdRef.current = sessionId
          setMessages(prev => [...prev, {
            id: randomUUID(),
            role: 'assistant',
            text: fullText,
          }])
          setStreamingText('')
          setStatus(null)
          setIsStreaming(false)
          setIsWaiting(false)
          if (typeof costUsd === 'number') setLastTurnCost(costUsd)
        })

        daemon.on('error', (msg) => {
          setMessages(prev => [...prev, {
            id: randomUUID(),
            role: 'assistant',
            text: `[error] ${msg}`,
          }])
          setStreamingText('')
          setStatus(null)
          setIsStreaming(false)
          setIsWaiting(false)
        })

        daemon.on('disconnect', () => {
          exit()
        })

        // Fire initial prompt if provided
        if (initialPrompt) {
          sendMessage(daemon, initialPrompt)
        }
      })
      .catch((err: Error) => {
        // Can't connect — exit with message
        process.stderr.write(`Could not connect to daemon: ${err.message}\nRun: nxflo daemon start\n`)
        exit()
      })

    return () => { daemon.disconnect() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const sendMessage = useCallback((daemon: DaemonClient, text: string) => {
    setMessages(prev => [...prev, { id: randomUUID(), role: 'user', text }])
    setInputHistory(prev => [...prev, text])
    setIsStreaming(true)
    setIsWaiting(true)
    setStreamingText('')

    daemon.send({
      type: 'chat',
      client,
      sessionId: sessionIdRef.current,
      message: text,
      coordinator,
      ...(model ? { model } : {}),
    })
  }, [client, coordinator, model])

  const handleSubmit = useCallback((text: string) => {
    const daemon = daemonRef.current
    if (!daemon || isStreaming) return
    sendMessage(daemon, text)
  }, [isStreaming, sendMessage])

  return (
    <Box flexDirection="column" padding={1}>
      <ChatView
        client={client}
        messages={messages}
        streamingText={streamingText}
        status={status}
        coordinator={coordinator}
        isWaiting={isWaiting}
        lastTurnCost={lastTurnCost}
      />
      <InputBar disabled={isStreaming} history={inputHistory} onSubmit={handleSubmit} />
    </Box>
  )
}
