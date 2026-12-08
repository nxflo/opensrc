import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { useAuth } from './contexts/AuthContext.js'

// ── Types ──────────────────────────────────────────────────────────────

type CampaignLive = {
  id: string
  name: string
  status: string
  effectiveStatus: string
  dailyBudget: number | null
  lifetimeBudget: number | null
  budgetRemaining: number | null
  objective: string
  startTime: string | null
  stopTime: string | null
  updatedTime: string | null
}

type TodayInsights = {
  spend: string
  impressions: string
  reach: string
  clicks: string
  ctr: string
  cpc: string
  cpm: string
  frequency: string
  actions: unknown[]
}

type CAPIEvent = {
  id: number
  eventName: string
  actionSource: string
  customData: Record<string, unknown>
  fbTraceId: string | null
  success: boolean
  error: string | null
  createdAt: string
}

type CAPIStats = {
  total: number
  byEvent: Record<string, number>
  successRate: number | null
}

type RealtimeUpdate = {
  adAccount: { id: string; name: string; currency: string; status: number }
  snapshot: {
    campaigns: CampaignLive[]
    todayInsights: TodayInsights
    fetchedAt: string
  }
  capiEvents: {
    available: boolean
    recent: CAPIEvent[]
    todayStats: CAPIStats
  }
  warnings?: string[]
}

type StreamState = 'connecting' | 'live' | 'error'
type NoticeTone = 'success' | 'error' | 'info'

interface WriteNotice {
  tone: NoticeTone
  message: string
}

interface CreateCampaignForm {
  name: string
  objective: string
  dailyBudgetDollars: string
  specialAdCategories: string
}

interface EditCampaignForm {
  name: string
  dailyBudgetDollars: string
}

interface CampaignWriteResponse {
  ok: boolean
  result?: {
    id?: string
    replayed?: boolean
    campaign?: Record<string, unknown>
    raw?: Record<string, unknown>
  }
  error?: string
}

const CSRF_HEADER = 'X-NXFLO-CSRF'
const CSRF_VALUE = '1'
const META_OBJECTIVES = [
  'OUTCOME_LEADS',
  'OUTCOME_SALES',
  'OUTCOME_TRAFFIC',
  'OUTCOME_ENGAGEMENT',
  'OUTCOME_AWARENESS',
  'OUTCOME_APP_PROMOTION',
]

const EMPTY_CREATE_FORM: CreateCampaignForm = {
  name: '',
  objective: 'OUTCOME_LEADS',
  dailyBudgetDollars: '',
  specialAdCategories: '',
}

// ── Formatters ─────────────────────────────────────────────────────────

function fmtCurrency(value: string | number, currency = 'USD'): string {
  const n = typeof value === 'string' ? parseFloat(value) : value
  if (!Number.isFinite(n)) return '--'
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency, maximumFractionDigits: 2 }).format(n)
  } catch {
    return `$${n.toFixed(2)}`
  }
}

function fmtCount(value: string | number): string {
  const n = typeof value === 'string' ? parseInt(value, 10) : value
  if (!Number.isFinite(n)) return '--'
  return n.toLocaleString()
}

function fmtPercent(value: string | number): string {
  const n = typeof value === 'string' ? parseFloat(value) : value
  if (!Number.isFinite(n)) return '--'
  return `${n.toFixed(2)}%`
}

function fmtFixed(value: string | number, digits = 2): string {
  const n = typeof value === 'string' ? parseFloat(value) : value
  if (!Number.isFinite(n)) return '--'
  return n.toFixed(digits)
}

function fmtTime(iso: string): string {
  try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) } catch { return iso }
}

function statusColor(status: string): string {
  switch (status) {
    case 'ACTIVE': return 'var(--green)'
    case 'PAUSED': return 'var(--yellow)'
    default: return 'var(--text-dim)'
  }
}

function budgetInputValue(value: number | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  return value.toFixed(2)
}

function parseDollarBudget(value: string): number | undefined {
  const normalized = value.trim()
  if (!normalized) return undefined
  const parsed = Number.parseFloat(normalized)
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('Budget must be a positive dollar amount.')
  return Math.round(parsed * 100)
}

function parseSpecialAdCategories(value: string): string[] | undefined {
  const categories = value
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
  return categories.length > 0 ? categories : undefined
}

function newIdempotencyKey(): string {
  const random = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)
  return `meta-campaign-${Date.now()}-${random}`
}

async function writeJson(path: string, body: Record<string, unknown>): Promise<CampaignWriteResponse> {
  const res = await fetch(path, {
    method: path.endsWith('/pause') || path.endsWith('/campaigns') ? 'POST' : 'PATCH',
    credentials: 'include',
    headers: {
      [CSRF_HEADER]: CSRF_VALUE,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const payload = await res.json().catch(() => ({})) as CampaignWriteResponse
  if (res.ok) return payload
  throw new Error(payload.error ?? `Meta campaign write failed (${res.status}).`)
}

function noticeColor(tone: NoticeTone): string {
  if (tone === 'success') return 'var(--green)'
  if (tone === 'error') return 'var(--red)'
  return 'var(--text-sub)'
}

function streamTone(state: StreamState): {
  border: string
  background: string
  color: string
  label: string
} {
  if (state === 'live') {
    return {
      border: 'rgba(159,199,173,0.35)',
      background: 'rgba(159,199,173,0.12)',
      color: 'var(--green)',
      label: 'Live',
    }
  }
  if (state === 'connecting') {
    return {
      border: 'rgba(216,203,158,0.35)',
      background: 'rgba(216,203,158,0.12)',
      color: 'var(--yellow)',
      label: 'Connecting',
    }
  }
  return {
    border: 'rgba(217,156,165,0.35)',
    background: 'rgba(217,156,165,0.12)',
    color: 'var(--red)',
    label: 'Disconnected',
  }
}

// ── Styles ─────────────────────────────────────────────────────────────

const card: React.CSSProperties = {
  border: '1px solid var(--border)',
  borderRadius: 10,
  padding: 14,
  background: 'var(--bg2)',
  backdropFilter: 'blur(var(--blur-md))',
}

// Dense-data wrapper — calmer than glass so tables/feeds scan
const dataCard: React.CSSProperties = {
  border: '1px solid var(--border)',
  borderRadius: 10,
  padding: 14,
  background: 'var(--aw-bg-data)',
  backdropFilter: 'blur(var(--blur-md))',
}

const metricCard: React.CSSProperties = {
  border: '1px solid var(--border)',
  borderRadius: 8,
  padding: 10,
}

const dimLabel: React.CSSProperties = {
  fontSize: 10,
  color: 'var(--text-dim)',
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
}

const metricValue: React.CSSProperties = {
  marginTop: 4,
  fontSize: 18,
  color: 'var(--text)',
  fontWeight: 600,
}

const inputBase: React.CSSProperties = {
  width: '100%',
  height: 32,
  background: 'rgba(0,0,0,0.26)',
  border: '1px solid var(--border)',
  borderRadius: 4,
  color: 'var(--text)',
  fontSize: 12,
  padding: '0 9px',
  outline: 'none',
}

const formGrid: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
  gap: 10,
  alignItems: 'end',
}

const formLabel: React.CSSProperties = {
  display: 'grid',
  gap: 5,
  fontSize: 11,
  color: 'var(--text-sub)',
}

// ── Component ──────────────────────────────────────────────────────────

export function MetaRealtimeDashboard() {
  const navigate = useNavigate()
  const { session, isLoading } = useAuth()
  const [state, setState] = useState<StreamState>('connecting')
  const [data, setData] = useState<RealtimeUpdate | null>(null)
  const [lastUpdate, setLastUpdate] = useState<string | null>(null)
  const [createForm, setCreateForm] = useState<CreateCampaignForm>(EMPTY_CREATE_FORM)
  const [createApproved, setCreateApproved] = useState(false)
  const [editCampaignId, setEditCampaignId] = useState<string | null>(null)
  const [editForm, setEditForm] = useState<EditCampaignForm>({ name: '', dailyBudgetDollars: '' })
  const [editApproved, setEditApproved] = useState(false)
  const [writeBusy, setWriteBusy] = useState<string | null>(null)
  const [writeNotice, setWriteNotice] = useState<WriteNotice | null>(null)
  const esRef = useRef<EventSource | null>(null)
  const hasDataRef = useRef(false)

  const connect = useCallback(() => {
    if (esRef.current) {
      esRef.current.close()
      esRef.current = null
    }

    setState('connecting')
    hasDataRef.current = false
    const es = new EventSource('/api/integrations/meta/realtime/stream?interval=60000')
    esRef.current = es

    es.addEventListener('update', (e) => {
      try {
        const update = JSON.parse(e.data) as RealtimeUpdate
        hasDataRef.current = true
        setData(update)
        setLastUpdate(new Date().toISOString())
        setState('live')
      } catch { /* ignore parse errors */ }
    })

    es.addEventListener('update_error', (e) => {
      try {
        const err = JSON.parse((e as MessageEvent).data) as { message: string }
        console.warn('Meta realtime update warning:', err.message)
      } catch { /* non-JSON error event */ }
    })

    es.onerror = () => {
      setState(hasDataRef.current ? 'connecting' : 'error')
    }
  }, [])

  useEffect(() => {
    if (!session) return
    connect()
    return () => {
      esRef.current?.close()
      esRef.current = null
    }
  }, [session, connect])

  if (isLoading) return <div className="no-client">Loading...</div>
  if (!session) return <Navigate to="/login" replace />

  const currency = data?.adAccount?.currency ?? 'USD'
  const insights = data?.snapshot?.todayInsights
  const campaigns = data?.snapshot?.campaigns ?? []
  const capiEvents = data?.capiEvents?.recent ?? []
  const capiStats = data?.capiEvents?.todayStats
  const selectedCampaign = campaigns.find(campaign => campaign.id === editCampaignId) ?? null
  const currentStreamTone = streamTone(state)

  function setCreateField<K extends keyof CreateCampaignForm>(key: K, value: CreateCampaignForm[K]) {
    setCreateForm(prev => ({ ...prev, [key]: value }))
  }

  function setEditField<K extends keyof EditCampaignForm>(key: K, value: EditCampaignForm[K]) {
    setEditForm(prev => ({ ...prev, [key]: value }))
  }

  function startEdit(campaign: CampaignLive) {
    setEditCampaignId(campaign.id)
    setEditForm({
      name: campaign.name,
      dailyBudgetDollars: budgetInputValue(campaign.dailyBudget),
    })
    setEditApproved(false)
    setWriteNotice(null)
  }

  async function submitCreate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!data?.adAccount) return
    try {
      setWriteBusy('create')
      const dailyBudgetCents = parseDollarBudget(createForm.dailyBudgetDollars)
      const payload: Record<string, unknown> = {
        confirm: true,
        adAccountId: data.adAccount.id,
        name: createForm.name.trim(),
        objective: createForm.objective,
        idempotencyKey: newIdempotencyKey(),
        specialAdCategories: parseSpecialAdCategories(createForm.specialAdCategories),
        dailyBudgetCents,
      }
      const response = await writeJson('/api/integrations/meta/campaigns', payload)
      const id = response.result?.id ?? 'new campaign'
      setWriteNotice({ tone: 'success', message: `Created paused Meta campaign ${id}.` })
      setCreateForm(EMPTY_CREATE_FORM)
      setCreateApproved(false)
      connect()
    } catch (err) {
      setWriteNotice({ tone: 'error', message: err instanceof Error ? err.message : 'Meta campaign create failed.' })
    } finally {
      setWriteBusy(null)
    }
  }

  async function submitEdit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedCampaign) return
    try {
      setWriteBusy(`edit:${selectedCampaign.id}`)
      const dailyBudgetCents = parseDollarBudget(editForm.dailyBudgetDollars)
      const payload: Record<string, unknown> = {
        confirm: true,
        name: editForm.name.trim(),
        dailyBudgetCents,
      }
      await writeJson(`/api/integrations/meta/campaigns/${encodeURIComponent(selectedCampaign.id)}`, payload)
      setWriteNotice({ tone: 'success', message: `Updated ${selectedCampaign.name}.` })
      setEditCampaignId(null)
      setEditApproved(false)
      connect()
    } catch (err) {
      setWriteNotice({ tone: 'error', message: err instanceof Error ? err.message : 'Meta campaign update failed.' })
    } finally {
      setWriteBusy(null)
    }
  }

  async function pauseCampaign(campaign: CampaignLive) {
    if (campaign.effectiveStatus === 'PAUSED') return
    const approved = window.confirm(`Pause "${campaign.name}" in Meta Ads?`)
    if (!approved) return
    try {
      setWriteBusy(`pause:${campaign.id}`)
      await writeJson(`/api/integrations/meta/campaigns/${encodeURIComponent(campaign.id)}/pause`, { confirm: true })
      setWriteNotice({ tone: 'success', message: `Paused ${campaign.name}.` })
      connect()
    } catch (err) {
      setWriteNotice({ tone: 'error', message: err instanceof Error ? err.message : 'Meta campaign pause failed.' })
    } finally {
      setWriteBusy(null)
    }
  }

  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: 24, backgroundColor: 'transparent', minHeight: '100vh' }}>
      <div style={{ width: 'min(100%, 1200px)', margin: '0 auto', display: 'grid', gap: 16 }}>

        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ ...dimLabel, marginBottom: 6 }}>REAL-TIME</div>
            <h1 style={{ fontSize: 24, color: 'var(--text)', fontWeight: 700, letterSpacing: '-0.02em' }}>
              Meta Ads Live
            </h1>
            {data?.adAccount && (
              <div style={{ fontSize: 12, color: 'var(--text-sub)', marginTop: 4 }}>
                {data.adAccount.name} ({data.adAccount.id})
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <div style={{
              display: 'flex', alignItems: 'center', gap: 6,
              padding: '4px 10px', borderRadius: 999,
              border: `1px solid ${currentStreamTone.border}`,
              background: currentStreamTone.background,
            }}>
              <div style={{
                width: 6, height: 6, borderRadius: '50%',
                background: currentStreamTone.color,
                animation: state === 'live' ? 'pulse 2s infinite' : undefined,
              }} />
              <span style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.05em', color: currentStreamTone.color }}>
                {currentStreamTone.label}
              </span>
            </div>
            {state === 'error' && (
              <button className="btn btn-subtle" onClick={connect}>Reconnect</button>
            )}
            <button className="btn btn-subtle" onClick={() => navigate('/analytics')}>Back to Dashboard</button>
          </div>
        </div>

        {/* Today's Metrics */}
        {insights && (
          <section style={card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h2 style={{ fontSize: 13, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Today's Performance</h2>
              {lastUpdate && <span style={{ fontSize: 10, color: 'var(--text-dim)' }}>Updated {fmtTime(lastUpdate)}</span>}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8 }}>
              <div style={metricCard}>
                <div style={dimLabel}>Spend</div>
                <div style={metricValue}>{fmtCurrency(insights.spend, currency)}</div>
              </div>
              <div style={metricCard}>
                <div style={dimLabel}>Impressions</div>
                <div style={metricValue}>{fmtCount(insights.impressions)}</div>
              </div>
              <div style={metricCard}>
                <div style={dimLabel}>Reach</div>
                <div style={metricValue}>{fmtCount(insights.reach)}</div>
              </div>
              <div style={metricCard}>
                <div style={dimLabel}>Clicks</div>
                <div style={metricValue}>{fmtCount(insights.clicks)}</div>
              </div>
              <div style={metricCard}>
                <div style={dimLabel}>CTR</div>
                <div style={metricValue}>{fmtPercent(insights.ctr)}</div>
              </div>
              <div style={metricCard}>
                <div style={dimLabel}>CPC</div>
                <div style={metricValue}>{fmtCurrency(insights.cpc, currency)}</div>
              </div>
              <div style={metricCard}>
                <div style={dimLabel}>CPM</div>
                <div style={metricValue}>{fmtCurrency(insights.cpm, currency)}</div>
              </div>
              <div style={metricCard}>
                <div style={dimLabel}>Frequency</div>
                <div style={metricValue}>{fmtFixed(insights.frequency, 2)}</div>
              </div>
            </div>
          </section>
        )}

        {/* Manual campaign controls */}
        {data?.adAccount && (
          <section style={card}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', marginBottom: 14 }}>
              <div>
                <div style={dimLabel}>Campaign Control</div>
                <h2 style={{ marginTop: 4, fontSize: 15, color: 'var(--text)', fontWeight: 650 }}>Meta Campaign Actions</h2>
              </div>
              <span style={{
                border: '1px solid rgba(216,203,158,0.28)',
                color: 'var(--yellow)',
                borderRadius: 999,
                padding: '3px 9px',
                fontSize: 10,
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                whiteSpace: 'nowrap',
              }}>
                Manual approval
              </span>
            </div>

            {writeNotice && (
              <div style={{
                marginBottom: 12,
                padding: '8px 10px',
                border: `1px solid ${noticeColor(writeNotice.tone)}44`,
                color: noticeColor(writeNotice.tone),
                background: `${noticeColor(writeNotice.tone)}14`,
                borderRadius: 6,
                fontSize: 12,
              }}>
                {writeNotice.message}
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 18 }}>
              <form
                aria-label="Meta campaign create form"
                onSubmit={submitCreate}
                style={{ display: 'grid', gap: 10, borderTop: '1px solid var(--border)', paddingTop: 12 }}
              >
                <div style={{ ...dimLabel, color: 'var(--text-sub)' }}>Create Paused Campaign</div>
                <div style={formGrid}>
                  <label style={formLabel}>
                    Name
                    <input
                      style={inputBase}
                      value={createForm.name}
                      onChange={event => setCreateField('name', event.currentTarget.value)}
                      required
                      maxLength={240}
                    />
                  </label>
                  <label style={formLabel}>
                    Objective
                    <select
                      style={inputBase}
                      value={createForm.objective}
                      onChange={event => setCreateField('objective', event.currentTarget.value)}
                    >
                      {META_OBJECTIVES.map(objective => <option key={objective} value={objective}>{objective}</option>)}
                    </select>
                  </label>
                  <label style={formLabel}>
                    Daily Budget
                    <input
                      style={inputBase}
                      value={createForm.dailyBudgetDollars}
                      onChange={event => setCreateField('dailyBudgetDollars', event.currentTarget.value)}
                      inputMode="decimal"
                      placeholder="0.00"
                    />
                  </label>
                  <label style={formLabel}>
                    Special Categories
                    <input
                      style={inputBase}
                      value={createForm.specialAdCategories}
                      onChange={event => setCreateField('specialAdCategories', event.currentTarget.value)}
                      placeholder="HOUSING, CREDIT"
                    />
                  </label>
                </div>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', color: 'var(--text-sub)', fontSize: 12 }}>
                  <input
                    type="checkbox"
                    checked={createApproved}
                    onChange={event => setCreateApproved(event.currentTarget.checked)}
                  />
                  Approve Meta campaign create
                </label>
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <button
                    className="btn"
                    type="submit"
                    disabled={!createApproved || writeBusy !== null}
                  >
                    {writeBusy === 'create' ? 'Creating...' : 'Create Paused'}
                  </button>
                </div>
              </form>

              <form
                aria-label="Meta campaign edit form"
                onSubmit={submitEdit}
                style={{ display: 'grid', gap: 10, borderTop: '1px solid var(--border)', paddingTop: 12 }}
              >
                <div style={{ ...dimLabel, color: 'var(--text-sub)' }}>Edit Selected Campaign</div>
                {!selectedCampaign && (
                  <div style={{ color: 'var(--text-dim)', fontSize: 12, minHeight: 92, display: 'flex', alignItems: 'center' }}>
                    No campaign selected.
                  </div>
                )}
                {selectedCampaign && (
                  <>
                    <div style={formGrid}>
                      <label style={formLabel}>
                        Name
                        <input
                          style={inputBase}
                          value={editForm.name}
                          onChange={event => setEditField('name', event.currentTarget.value)}
                          required
                          maxLength={240}
                        />
                      </label>
                      <label style={formLabel}>
                        Daily Budget
                        <input
                          style={inputBase}
                          value={editForm.dailyBudgetDollars}
                          onChange={event => setEditField('dailyBudgetDollars', event.currentTarget.value)}
                          inputMode="decimal"
                          placeholder="0.00"
                        />
                      </label>
                    </div>
                    <label style={{ display: 'flex', gap: 8, alignItems: 'center', color: 'var(--text-sub)', fontSize: 12 }}>
                      <input
                        type="checkbox"
                        checked={editApproved}
                        onChange={event => setEditApproved(event.currentTarget.checked)}
                      />
                      Approve Meta campaign update
                    </label>
                    <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                      <button className="btn btn-subtle" type="button" onClick={() => setEditCampaignId(null)}>Cancel</button>
                      <button
                        className="btn"
                        type="submit"
                        disabled={!editApproved || writeBusy !== null}
                      >
                        {writeBusy === `edit:${selectedCampaign.id}` ? 'Saving...' : 'Save Changes'}
                      </button>
                    </div>
                  </>
                )}
              </form>
            </div>
          </section>
        )}

        {/* Campaign Live Status */}
        <section style={dataCard}>
          <h2 style={{ fontSize: 13, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 12 }}>
            Campaign Status ({campaigns.length})
          </h2>
          {campaigns.length === 0 && (
            <div style={{ fontSize: 12, color: 'var(--text-sub)', padding: 8 }}>
              {state === 'connecting' ? 'Loading campaigns...' : 'No active or paused campaigns.'}
            </div>
          )}
          {campaigns.length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)' }}>
                    {['Campaign', 'Status', 'Objective', 'Daily Budget', 'Budget Remaining', 'Actions'].map(h => (
                      <th key={h} style={{ ...dimLabel, padding: '6px 8px', textAlign: 'left', fontWeight: 400 }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {campaigns.map(c => (
                    <tr key={c.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                      <td style={{ padding: '8px 8px', color: 'var(--text)' }}>{c.name}</td>
                      <td style={{ padding: '8px 8px' }}>
                        <span style={{
                          color: statusColor(c.effectiveStatus),
                          fontSize: 10, textTransform: 'uppercase', letterSpacing: '0.04em',
                          padding: '2px 6px', borderRadius: 999,
                          border: `1px solid ${statusColor(c.effectiveStatus)}33`,
                          background: `${statusColor(c.effectiveStatus)}18`,
                        }}>
                          {c.effectiveStatus}
                        </span>
                      </td>
                      <td style={{ padding: '8px 8px', color: 'var(--text-sub)' }}>{c.objective}</td>
                      <td style={{ padding: '8px 8px', color: 'var(--text)' }}>
                        {c.dailyBudget != null ? fmtCurrency(c.dailyBudget, currency) : '--'}
                      </td>
                      <td style={{ padding: '8px 8px', color: c.budgetRemaining != null && c.budgetRemaining < 10 ? 'var(--red)' : 'var(--text)' }}>
                        {c.budgetRemaining != null ? fmtCurrency(c.budgetRemaining, currency) : '--'}
                      </td>
                      <td style={{ padding: '8px 8px' }}>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button className="btn btn-subtle" type="button" onClick={() => startEdit(c)}>
                            Edit
                          </button>
                          <button
                            className="btn btn-subtle"
                            type="button"
                            onClick={() => void pauseCampaign(c)}
                            disabled={c.effectiveStatus === 'PAUSED' || writeBusy !== null}
                          >
                            {writeBusy === `pause:${c.id}` ? 'Pausing...' : 'Pause'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* CAPI Events + Stats side by side */}
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)', gap: 14 }}>
          {/* Recent CAPI Events */}
          <section style={dataCard}>
            <h2 style={{ fontSize: 13, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 12 }}>
              Conversion Events (Today)
            </h2>
            {capiEvents.length === 0 && (
              <div style={{ fontSize: 12, color: 'var(--text-sub)', padding: 8 }}>No CAPI events today.</div>
            )}
            {capiEvents.length > 0 && (
              <div style={{ display: 'grid', gap: 6 }}>
                {capiEvents.map(evt => (
                  <div key={evt.id} style={{
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                    padding: '6px 8px', borderRadius: 6,
                    border: '1px solid var(--border)',
                    background: 'var(--aw-bg-row-hover)',
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{
                        width: 6, height: 6, borderRadius: '50%',
                        background: evt.success ? 'var(--green)' : 'var(--red)',
                      }} />
                      <span style={{ color: 'var(--text)', fontSize: 12 }}>{evt.eventName}</span>
                      {evt.customData?.value != null && (
                        <span style={{ color: 'var(--text-sub)', fontSize: 11 }}>
                          {fmtCurrency(evt.customData.value as number, (evt.customData.currency as string) ?? currency)}
                        </span>
                      )}
                    </div>
                    <span style={{ fontSize: 10, color: 'var(--text-dim)' }}>{fmtTime(evt.createdAt)}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* CAPI Stats */}
          <section style={card}>
            <h2 style={{ fontSize: 13, color: 'var(--text)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 12 }}>
              Event Summary
            </h2>
            {capiStats && (
              <div style={{ display: 'grid', gap: 10 }}>
                <div style={metricCard}>
                  <div style={dimLabel}>Total Events</div>
                  <div style={metricValue}>{capiStats.total}</div>
                </div>
                <div style={metricCard}>
                  <div style={dimLabel}>Success Rate</div>
                  <div style={{ ...metricValue, color: typeof capiStats.successRate === 'number' && capiStats.successRate >= 0.95 ? 'var(--green)' : 'var(--yellow)' }}>
                    {typeof capiStats.successRate === 'number' ? `${(capiStats.successRate * 100).toFixed(1)}%` : '--'}
                  </div>
                </div>
                {Object.entries(capiStats.byEvent).map(([name, count]) => (
                  <div key={name} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 0', borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
                    <span style={{ fontSize: 11, color: 'var(--text-sub)' }}>{name}</span>
                    <span style={{ fontSize: 13, color: 'var(--text)', fontWeight: 600 }}>{count}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* No data state */}
        {!data && state !== 'connecting' && (
          <section style={{ ...card, textAlign: 'center', padding: 32 }}>
            <div style={{ fontSize: 14, color: 'var(--text-sub)', marginBottom: 12 }}>
              Could not connect to real-time Meta data.
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-dim)', marginBottom: 16 }}>
              Make sure Meta Ads is connected in your workspace integrations.
            </div>
            <button className="btn" onClick={() => navigate('/integrations')}>Go to Integrations</button>
          </section>
        )}
      </div>
    </div>
  )
}
