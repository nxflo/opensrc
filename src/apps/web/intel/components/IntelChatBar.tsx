import { useEffect, useRef, useState } from 'react'

interface IntelChatBarProps {
  marketId: string
  verticalId: string
  // Snapshot of what's visible on the map right now. Frontend hands the
  // backend whatever it knows; the model reads the JSON as text.
  getContext: () => {
    selectedDealer?: { id: number; name: string; lat: number; lng: number } | null
    pins?: Array<{ id: number; category: string; label: string; lat: number; lng: number }>
    summary?: string
  }
}

interface Turn {
  id: string
  role: 'user' | 'assistant' | 'system'
  text: string
  pending?: boolean
}

function randomId() { return Math.random().toString(36).slice(2, 10) }

// The left border of a turn, by who is speaking.
const TURN_ACCENT: Record<Turn['role'], string> = {
  user: 'var(--aw-mineral, #5b8def)',
  system: 'var(--aw-status-error)',
  assistant: 'var(--aw-orange)',
}

export function IntelChatBar({ marketId, verticalId, getContext }: IntelChatBarProps) {
  const [expanded, setExpanded] = useState(false)
  const [question, setQuestion] = useState('')
  const [turns, setTurns] = useState<Turn[]>([])
  const [sending, setSending] = useState(false)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)

  useEffect(() => {
    if (!expanded) return
    inputRef.current?.focus()
  }, [expanded])

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
  }, [turns])

  async function send() {
    const q = question.trim()
    if (!q || sending) return
    setQuestion('')
    setExpanded(true)
    const userTurn: Turn = { id: randomId(), role: 'user', text: q }
    const pending: Turn = { id: randomId(), role: 'assistant', text: 'thinking…', pending: true }
    setTurns(prev => [...prev, userTurn, pending])
    setSending(true)
    try {
      const res = await fetch('/api/intel/chat', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-NXFLO-CSRF': '1',
        },
        body: JSON.stringify({
          question: q,
          market: marketId,
          vertical: verticalId,
          context: getContext(),
        }),
      })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        setTurns(prev => prev.map(t => t.id === pending.id
          ? { ...t, role: 'system', text: `error ${res.status}: ${body.slice(0, 200)}`, pending: false }
          : t,
        ))
      } else {
        const json = await res.json() as { data?: { text?: string }; error?: string }
        const text = json.data?.text ?? json.error ?? '(no response)'
        setTurns(prev => prev.map(t => t.id === pending.id ? { ...t, text, pending: false } : t))
      }
    } catch (err) {
      setTurns(prev => prev.map(t => t.id === pending.id
        ? { ...t, role: 'system', text: err instanceof Error ? err.message : 'request failed', pending: false }
        : t,
      ))
    } finally {
      setSending(false)
    }
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void send()
    }
  }

  return (
    // Flex sibling (not absolute) so the map shrinks when the chat
    // expands. Collapsed = 32px slim strip permanently at the bottom of
    // the map column; expanded = 1/3 of viewport. The map's parent flex
    // column re-distributes space, and IntelMap calls invalidateSize()
    // on window resize so tiles repaint cleanly.
    <div style={{
      flexShrink: 0,
      background: 'var(--aw-bg-container)',
      borderTop: '1px solid var(--aw-line-strong)',
      fontFamily: 'var(--aw-font)',
      color: 'var(--aw-text)',
      display: 'flex',
      flexDirection: 'column',
      height: expanded ? '33vh' : '32px',
      transition: 'height 0.18s ease',
      overflow: 'hidden',
      boxShadow: expanded ? '0 -8px 24px rgba(0,0,0,0.32)' : 'none',
    }}>
      {/* Drag/click handle row */}
      <div
        style={{
          height: 32,
          padding: '0 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          borderBottom: expanded ? '1px solid var(--aw-line)' : 'none',
          background: 'var(--aw-bg-header)',
          cursor: 'pointer',
          flexShrink: 0,
        }}
        onClick={() => setExpanded(v => !v)}
      >
        <span style={{
          fontSize: 11,
          fontWeight: 700,
          letterSpacing: '0.04em',
          textTransform: 'uppercase',
          color: 'var(--aw-orange)',
        }}>
          ⌃ intel chat
        </span>
        <span style={{ fontFamily: 'var(--aw-mono)', fontSize: 11, color: 'var(--aw-text-secondary)' }}>
          {expanded ? 'collapse' : 'expand · web search enabled'}
        </span>
      </div>

      {/* Conversation scroll area */}
      {expanded && (
        <div
          ref={scrollRef}
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
            background: 'var(--aw-bg-body)',
          }}
        >
          {turns.length === 0 && (
            <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)', lineHeight: 1.55 }}>
              Ask anything about what's on the map. The analyst can read the workspace's pins, dealers, and census, and search the web for competitor or local context.
              <div style={{ marginTop: 10, fontFamily: 'var(--aw-mono)', fontSize: 11, color: 'var(--aw-text-disabled)' }}>
                e.g. "what's the median income within 10 min of dealer #14?" · "recent press about ABC Auto in this market"
              </div>
            </div>
          )}
          {turns.map(t => (
            <div key={t.id} style={{
              maxWidth: 720,
              padding: '8px 12px',
              borderLeft: `3px solid ${TURN_ACCENT[t.role]}`,
              background: t.role === 'user' ? 'var(--aw-bg-input)' : 'transparent',
              borderRadius: 2,
              fontSize: 13,
              lineHeight: 1.5,
              whiteSpace: 'pre-wrap',
              color: t.pending ? 'var(--aw-text-secondary)' : 'var(--aw-text)',
              fontStyle: t.pending ? 'italic' : 'normal',
            }}>
              <div style={{
                fontFamily: 'var(--aw-mono)',
                fontSize: 10,
                textTransform: 'uppercase',
                letterSpacing: '0.04em',
                color: 'var(--aw-text-secondary)',
                marginBottom: 4,
              }}>
                {t.role}
              </div>
              {t.text}
            </div>
          ))}
        </div>
      )}

      {/* Input row */}
      {expanded && (
        <div style={{
          padding: 10,
          borderTop: '1px solid var(--aw-line)',
          display: 'flex',
          gap: 8,
          alignItems: 'flex-end',
          background: 'var(--aw-bg-container)',
          flexShrink: 0,
        }}>
          <textarea
            ref={inputRef}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Ask the analyst about what's on the map…"
            rows={2}
            style={{
              flex: 1,
              background: 'var(--aw-bg-input)',
              border: '1px solid var(--aw-line)',
              borderRadius: 2,
              color: 'var(--aw-text)',
              fontFamily: 'var(--aw-font)',
              fontSize: 13,
              padding: '8px 10px',
              outline: 'none',
              resize: 'none',
            }}
          />
          <button
            type="button"
            onClick={() => void send()}
            disabled={!question.trim() || sending}
            style={{
              background: sending ? 'var(--aw-bg-input)' : 'var(--aw-orange)',
              border: '1px solid var(--aw-orange)',
              color: '#ffffff',
              fontFamily: 'var(--aw-font)',
              fontSize: 12,
              fontWeight: 600,
              padding: '0 14px',
              height: 32,
              borderRadius: 2,
              cursor: !question.trim() || sending ? 'default' : 'pointer',
              opacity: !question.trim() || sending ? 0.5 : 1,
            }}
          >
            {sending ? 'asking…' : 'ask'}
          </button>
        </div>
      )}
    </div>
  )
}
