import React, { useEffect, useMemo, useRef, useState } from 'react'

export interface BriefSummary {
  briefId: string
  client: string
  customerId: string
  campaignCount: number
  adGroupCount: number
  keywordCount: number
  adCount: number
  fileName: string
}

interface ProgressEntry {
  id: number
  kind: string
  label: string
  detail?: string
  tone: 'info' | 'success' | 'error'
}

interface BriefApplyPanelProps {
  brief: BriefSummary
  onClose: () => void
}

const MAX_ENTRIES = 500
const HOLD_MS = 3000

export function BriefApplyPanel({ brief, onClose }: BriefApplyPanelProps) {
  const [mode, setMode] = useState<'dry_run' | 'live'>('dry_run')
  const [runCount, setRunCount] = useState(0)
  const [entries, setEntries] = useState<ProgressEntry[]>([])
  const [status, setStatus] = useState<'idle' | 'streaming' | 'complete' | 'error'>('idle')
  const [finalStatus, setFinalStatus] = useState<string | null>(null)
  const [holdProgress, setHoldProgress] = useState(0)
  const abortRef = useRef<AbortController | null>(null)
  const counterRef = useRef(0)
  const holdTimerRef = useRef<number | null>(null)
  const holdStartRef = useRef<number>(0)

  useEffect(() => () => {
    abortRef.current?.abort()
    if (holdTimerRef.current !== null) cancelAnimationFrame(holdTimerRef.current)
  }, [])

  const startRun = (nextMode: 'dry_run' | 'live') => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    counterRef.current = 0
    setMode(nextMode)
    setEntries([])
    setStatus('streaming')
    setFinalStatus(null)
    setRunCount(c => c + 1)

    const qs = nextMode === 'live' ? 'dryRun=0&confirm=1' : 'dryRun=1'
    const url = `/api/integrations/google-ads/briefs/${encodeURIComponent(brief.briefId)}/apply?${qs}`

    const append = (kind: string, label: string, tone: ProgressEntry['tone'], detail?: string) => {
      counterRef.current += 1
      setEntries(prev => {
        const next = [{ id: counterRef.current, kind, label, detail, tone }, ...prev]
        return next.length > MAX_ENTRIES ? next.slice(0, MAX_ENTRIES) : next
      })
    }

    ;(async () => {
      let completed = false
      try {
        const res = await fetch(url, {
          method: 'POST',
          credentials: 'include',
          headers: { 'X-NXFLO-CSRF': '1' },
          signal: controller.signal,
        })
        if (!res.ok || !res.body) {
          const errText = await res.text().catch(() => '')
          append('http_error', `HTTP ${res.status}${errText ? ' — ' + errText : ''}`, 'error')
          setStatus('error')
          return
        }
        const reader = res.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let newlineIdx: number
          while ((newlineIdx = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, newlineIdx).trim()
            buffer = buffer.slice(newlineIdx + 1)
            if (!line) continue
            try {
              const data = JSON.parse(line) as Record<string, unknown>
              const kind = String(data.kind ?? 'unknown')
              const { label, detail, tone } = describeEvent(kind, data)
              append(kind, label, tone, detail)
              if (kind === 'brief_complete') {
                setStatus('complete')
                setFinalStatus(String(data.status ?? 'complete'))
                completed = true
              }
            } catch {
              append('parse_error', `Unparsable: ${line.slice(0, 80)}`, 'error')
            }
          }
        }
        if (!completed) {
          setStatus('error')
          append('stream_end', 'Stream ended before completion', 'error')
        }
      } catch (err) {
        if ((err as Error).name === 'AbortError') return
        setStatus('error')
        append('stream_error', err instanceof Error ? err.message : 'Stream failed', 'error')
      }
    })()
  }

  const cancelHold = () => {
    if (holdTimerRef.current !== null) {
      cancelAnimationFrame(holdTimerRef.current)
      holdTimerRef.current = null
    }
    setHoldProgress(0)
  }

  const beginHold = () => {
    holdStartRef.current = performance.now()
    const tick = () => {
      const elapsed = performance.now() - holdStartRef.current
      const pct = Math.min(1, elapsed / HOLD_MS)
      setHoldProgress(pct)
      if (pct >= 1) {
        cancelHold()
        startRun('live')
      } else {
        holdTimerRef.current = requestAnimationFrame(tick)
      }
    }
    holdTimerRef.current = requestAnimationFrame(tick)
  }

  const canApplyLive = useMemo(
    () => mode === 'dry_run' && status === 'complete' && finalStatus === 'dry_run_ok',
    [mode, status, finalStatus],
  )

  return (
    <div style={overlay} onClick={onClose}>
      <div style={panel} onClick={e => e.stopPropagation()}>
        <div style={headerRow}>
          <div>
            <p style={overline}>GOOGLE ADS BRIEF</p>
            <h2 style={title}>{brief.briefId}</h2>
            <p style={meta}>
              Customer <code style={code}>{brief.customerId}</code> · {brief.campaignCount} campaigns · {brief.adGroupCount} ad groups · {brief.keywordCount} keywords · {brief.adCount} ads
            </p>
          </div>
          <button onClick={onClose} style={closeBtn}>CLOSE</button>
        </div>

        <div style={controlRow}>
          <button
            onClick={() => startRun('dry_run')}
            disabled={status === 'streaming'}
            style={status === 'streaming' ? buttonDisabled : buttonPrimary}
          >
            {runCount === 0 ? 'Run dry-run' : 'Run dry-run again'}
          </button>
          {canApplyLive && (
            <button
              onMouseDown={beginHold}
              onMouseUp={cancelHold}
              onMouseLeave={cancelHold}
              onTouchStart={beginHold}
              onTouchEnd={cancelHold}
              style={{
                ...buttonDanger,
                background: `linear-gradient(to right, #b91c1c ${holdProgress * 100}%, #0a0a0f ${holdProgress * 100}%)`,
              }}
            >
              {holdProgress > 0 ? `Hold to apply… ${Math.ceil((1 - holdProgress) * 3)}s` : 'Hold 3s to apply live (PAUSED)'}
            </button>
          )}
          {mode === 'live' && status === 'streaming' && (
            <span style={liveIndicator}>● LIVE APPLY IN PROGRESS</span>
          )}
        </div>

        <div style={statusRow}>
          <span style={statusLabel(status)}>
            {status === 'idle' && 'Idle'}
            {status === 'streaming' && (mode === 'dry_run' ? 'Validating…' : 'Creating resources…')}
            {status === 'complete' && `Complete — ${finalStatus ?? ''}`}
            {status === 'error' && 'Error — stream dropped'}
          </span>
          <span style={{ ...meta, marginLeft: 'auto' }}>{entries.length} events</span>
        </div>

        <div style={feedWrap}>
          {entries.length === 0 && status === 'idle' && (
            <div style={emptyFeed}>Run a dry-run to validate this brief against the Google Ads API without creating any resources.</div>
          )}
          {entries.map(entry => (
            <div key={entry.id} style={{ ...feedRow, borderLeft: `2px solid ${toneColor(entry.tone)}` }}>
              <span style={feedKind}>{entry.kind}</span>
              <span style={feedLabel}>{entry.label}</span>
              {entry.detail && <span style={feedDetail}>{entry.detail}</span>}
            </div>
          ))}
        </div>

        <p style={safetyNote}>
          Every resource is created with <strong>status=PAUSED</strong>. Nothing goes live until you enable it in the Google Ads UI.
        </p>
      </div>
    </div>
  )
}

function describeEvent(kind: string, data: Record<string, unknown>): { label: string; detail?: string; tone: ProgressEntry['tone'] } {
  switch (kind) {
    case 'brief_start':
      return { label: data.dryRun ? 'Brief start — dry-run mode' : 'Brief start — LIVE', tone: 'info' }
    case 'budget_created':
      return { label: `Budget created: ${data.name}`, detail: String(data.resourceName ?? ''), tone: 'success' }
    case 'campaign_created':
      return { label: `Campaign created: ${data.name}`, detail: String(data.resourceName ?? ''), tone: 'success' }
    case 'ad_group_created':
      return { label: `Ad group: ${data.campaign} › ${data.name}`, detail: String(data.resourceName ?? ''), tone: 'success' }
    case 'keywords_created':
      return { label: `Keywords: ${data.adGroup} × ${data.count}`, tone: 'success' }
    case 'ad_created':
      return { label: `RSA created: ${data.adGroup}`, detail: String(data.resourceName ?? ''), tone: 'success' }
    case 'campaign_negatives_added':
      return { label: `Campaign negatives: ${data.campaign} × ${data.count}`, tone: 'success' }
    case 'locations_added':
      return { label: `Locations attached: ${data.campaign} × ${data.count}`, tone: 'success' }
    case 'campaign_enabled':
      return { label: `Campaign ENABLED: ${data.campaign}`, tone: 'success' }
    case 'dry_run_ok':
      return { label: `Dry-run OK: ${data.step}`, detail: `${data.operations ?? 0} ops`, tone: 'info' }
    case 'error':
      return { label: `Error at ${data.step}`, detail: String(data.error ?? ''), tone: 'error' }
    case 'brief_complete':
      return { label: `Brief complete — ${data.status}`, tone: data.status === 'success' || data.status === 'dry_run_ok' ? 'success' : 'error' }
    default:
      return { label: kind, tone: 'info' }
  }
}

function toneColor(tone: ProgressEntry['tone']): string {
  if (tone === 'success') return '#34d399'
  if (tone === 'error') return '#ef4444'
  return '#d9dde5'
}

const overlay: React.CSSProperties = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.72)', zIndex: 80, display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '4vh 20px', overflowY: 'auto' }
const panel: React.CSSProperties = { width: '100%', maxWidth: 860, background: '#050507', border: '1px solid rgba(255,255,255,0.08)', color: '#e8e8ed', padding: 20 }
const headerRow: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, marginBottom: 16, borderBottom: '1px solid rgba(255,255,255,0.06)', paddingBottom: 12 }
const overline: React.CSSProperties = { fontFamily: "'Space Grotesk', sans-serif", fontSize: 10, color: 'rgba(255,255,255,0.35)', textTransform: 'uppercase', letterSpacing: '0.08em', margin: 0 }
const title: React.CSSProperties = { fontSize: 20, color: '#e8e8ed', margin: '4px 0 4px 0', fontWeight: 600, letterSpacing: '-0.02em' }
const meta: React.CSSProperties = { margin: 0, fontSize: 12, color: 'rgba(255,255,255,0.55)' }
const code: React.CSSProperties = { fontFamily: "'Space Grotesk', monospace", background: '#0a0a0f', padding: '1px 5px', border: '1px solid rgba(255,255,255,0.08)' }
const closeBtn: React.CSSProperties = { background: 'transparent', color: '#e8e8ed', border: '1px solid rgba(255,255,255,0.2)', padding: '6px 12px', fontFamily: "'Space Grotesk', sans-serif", fontSize: 10, letterSpacing: '0.08em', textTransform: 'uppercase', cursor: 'pointer' }
const controlRow: React.CSSProperties = { display: 'flex', gap: 10, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' }
const buttonPrimary: React.CSSProperties = { background: 'rgba(255,255,255,0.14)', color: '#fff', border: 'none', padding: '8px 14px', fontFamily: "'Space Grotesk', sans-serif", fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase', cursor: 'pointer' }
const buttonDisabled: React.CSSProperties = { ...buttonPrimary, background: '#1f2230', color: 'rgba(255,255,255,0.4)', cursor: 'not-allowed' }
const buttonDanger: React.CSSProperties = { color: '#fff', border: '1px solid #b91c1c', padding: '8px 14px', fontFamily: "'Space Grotesk', sans-serif", fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase', cursor: 'pointer', userSelect: 'none' as const }
const liveIndicator: React.CSSProperties = { color: '#ef4444', fontFamily: "'Space Grotesk', sans-serif", fontSize: 10, letterSpacing: '0.08em' }
const statusRow: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', background: '#0a0a0f', border: '1px solid rgba(255,255,255,0.06)', marginBottom: 10 }
function statusLabelColor(s: string): string {
  if (s === 'error') return '#ef4444'
  if (s === 'complete') return '#34d399'
  return '#e8e8ed'
}
const statusLabel = (s: string): React.CSSProperties => ({ fontSize: 11, color: statusLabelColor(s), fontFamily: "'Space Grotesk', sans-serif", letterSpacing: '0.05em', textTransform: 'uppercase' })
const feedWrap: React.CSSProperties = { maxHeight: '50vh', overflowY: 'auto', border: '1px solid rgba(255,255,255,0.06)', background: '#0a0a0f' }
const emptyFeed: React.CSSProperties = { padding: 16, color: 'rgba(255,255,255,0.4)', fontSize: 12 }
const feedRow: React.CSSProperties = { display: 'flex', gap: 10, padding: '6px 10px', borderBottom: '1px solid rgba(255,255,255,0.04)', fontSize: 12, alignItems: 'baseline', flexWrap: 'wrap' }
const feedKind: React.CSSProperties = { fontFamily: "'Space Grotesk', monospace", fontSize: 10, color: 'rgba(255,255,255,0.4)', textTransform: 'uppercase', letterSpacing: '0.05em', flex: '0 0 160px' }
const feedLabel: React.CSSProperties = { color: '#e8e8ed', flex: '1 1 auto' }
const feedDetail: React.CSSProperties = { color: 'rgba(255,255,255,0.45)', fontSize: 11, flex: '0 0 auto', fontFamily: "'Space Grotesk', monospace" }
const safetyNote: React.CSSProperties = { marginTop: 12, padding: 10, background: '#0a0a0f', border: '1px solid rgba(255,255,255,0.06)', fontSize: 11, color: 'rgba(255,255,255,0.65)' }
