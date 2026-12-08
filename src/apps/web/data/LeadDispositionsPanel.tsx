import { type CSSProperties, useMemo, useState } from 'react'
import {
  dataApi,
  LEAD_DISPOSITION_STATUSES,
  type LeadDispositionRow,
  type LeadDispositionStatus,
} from './api.js'

interface LeadDispositionsPanelProps {
  rows: LeadDispositionRow[]
  loading: boolean
  syncing: boolean
  error: string | null
  refresh: () => void
  sync: () => void
  onUpdateRow: (row: LeadDispositionRow) => void
}

const STATUS_LABELS: Record<LeadDispositionStatus, string> = {
  new: 'NEW',
  contacted: 'CONTACTED',
  estimate_scheduled: 'ESTIMATE SET',
  estimate_sent: 'ESTIMATE SENT',
  won: 'WON',
  lost: 'LOST',
  spam: 'SPAM',
  open: 'OPEN',
}

const PIPELINE_STAGES: readonly LeadDispositionStatus[] = [
  'new',
  'open',
  'contacted',
  'estimate_scheduled',
  'estimate_sent',
  'won',
  'lost',
  'spam',
]

type ViewMode = 'board' | 'rows'

const S: Record<string, CSSProperties> = {
  panel: {
    display: 'flex',
    flex: 1,
    minHeight: 0,
  },
  main: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
  },
  board: {
    display: 'grid',
    gridAutoColumns: 'minmax(250px, 1fr)',
    gridAutoFlow: 'column',
    gap: 10,
    height: '100%',
    overflowX: 'auto',
    overflowY: 'hidden',
    padding: 12,
  },
  column: {
    minWidth: 250,
    border: '1px solid var(--aw-line)',
    background: 'var(--aw-bg-container)',
    borderRadius: 'var(--aw-radius-md)',
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
  },
  columnActive: {
    borderColor: 'var(--aw-orange)',
    boxShadow: '0 0 0 1px var(--aw-orange-glow)',
  },
  columnHeader: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
    padding: '10px 10px 8px',
    borderBottom: '1px solid var(--aw-line)',
    background: 'var(--aw-bg-header)',
  },
  columnTitle: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    minWidth: 0,
  },
  columnBody: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    overflowY: 'auto',
    padding: 8,
    minHeight: 0,
    flex: 1,
  },
  card: {
    border: '1px solid var(--aw-line)',
    borderRadius: 'var(--aw-radius-md)',
    background: 'var(--aw-bg-input)',
    padding: 10,
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    cursor: 'grab',
    minHeight: 116,
  },
  selectedCard: {
    borderColor: 'var(--aw-orange)',
    background: 'var(--aw-bg-row-select)',
  },
  cardTop: {
    display: 'flex',
    justifyContent: 'space-between',
    gap: 8,
    alignItems: 'flex-start',
  },
  cardMeta: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 6,
    alignItems: 'center',
    fontSize: 11,
    color: 'var(--aw-text-secondary)',
  },
  compactSelect: {
    width: '100%',
    background: 'var(--aw-bg-input)',
    color: 'var(--aw-text)',
    border: '1px solid var(--aw-line)',
    borderRadius: 3,
    padding: '5px 6px',
    fontFamily: 'var(--aw-mono)',
    fontSize: 11,
  },
}

function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '—'
  const timestamp = new Date(iso).getTime()
  if (!Number.isFinite(timestamp)) return '—'
  const diff = Date.now() - timestamp
  if (diff < 0) return 'in future'
  const s = Math.floor(diff / 1000)
  if (s < 60) return `${s}s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

function statusClass(status: LeadDispositionStatus): string {
  if (status === 'won') return 'ed-pill ed-pill-jade'
  if (status === 'lost' || status === 'spam') return 'ed-pill ed-pill-rust'
  if (status === 'estimate_scheduled' || status === 'estimate_sent') return 'ed-pill ed-pill-signal'
  if (status === 'contacted' || status === 'open') return 'ed-pill ed-pill-signal'
  return 'ed-pill ed-pill-mute'
}

function displayName(row: LeadDispositionRow): string {
  const nameFromParts = [row.firstName, row.lastName].filter(Boolean).join(' ').trim()
  return (row.contactName ?? nameFromParts) || row.email || row.phone || `Lead ${row.id}`
}

function money(row: LeadDispositionRow): string {
  if (row.dealValue == null || !Number.isFinite(row.dealValue)) return '—'
  const currency = /^[a-z]{3}$/i.test(row.currency ?? '') ? row.currency!.toUpperCase() : 'USD'
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency,
      maximumFractionDigits: 0,
    }).format(row.dealValue)
  } catch {
    return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(row.dealValue)
  }
}

function stageValue(rows: LeadDispositionRow[]): string {
  const total = rows.reduce((sum, row) => (
    row.dealValue != null && Number.isFinite(row.dealValue) ? sum + row.dealValue : sum
  ), 0)
  if (total <= 0) return '—'
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: 'USD',
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(total)
}

function groupRowsByStatus(rows: LeadDispositionRow[]): Record<LeadDispositionStatus, LeadDispositionRow[]> {
  const groups = LEAD_DISPOSITION_STATUSES.reduce((acc, status) => {
    acc[status] = []
    return acc
  }, {} as Record<LeadDispositionStatus, LeadDispositionRow[]>)
  for (const row of rows) {
    groups[row.disposition].push(row)
  }
  return groups
}

function contactLine(row: LeadDispositionRow): string {
  return row.email ?? row.phone ?? 'No contact'
}

function marketLine(row: LeadDispositionRow): string {
  return [row.city, row.state].filter(Boolean).join(', ') || row.zip || 'No market'
}

export function LeadDispositionsPanel({
  rows,
  loading,
  syncing,
  error,
  refresh,
  sync,
  onUpdateRow,
}: LeadDispositionsPanelProps) {
  const [filter, setFilter] = useState('')
  const [viewMode, setViewMode] = useState<ViewMode>('board')
  const [selectedId, setSelectedId] = useState<number | null>(null)
  const [savingId, setSavingId] = useState<number | null>(null)
  const [draggingId, setDraggingId] = useState<number | null>(null)
  const [dragOverStatus, setDragOverStatus] = useState<LeadDispositionStatus | null>(null)
  const [updateError, setUpdateError] = useState<string | null>(null)

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return rows
    return rows.filter(row =>
      displayName(row).toLowerCase().includes(q) ||
      (row.email ?? '').toLowerCase().includes(q) ||
      (row.phone ?? '').toLowerCase().includes(q) ||
      (row.city ?? '').toLowerCase().includes(q) ||
      (row.zip ?? '').toLowerCase().includes(q) ||
      (row.company ?? '').toLowerCase().includes(q) ||
      (row.service ?? '').toLowerCase().includes(q) ||
      (row.stageName ?? '').toLowerCase().includes(q) ||
      row.disposition.toLowerCase().includes(q) ||
      row.source.toLowerCase().includes(q),
    )
  }, [rows, filter])

  const selected = useMemo(
    () => rows.find(row => row.id === selectedId) ?? null,
    [rows, selectedId],
  )

  const stageGroups = useMemo(() => groupRowsByStatus(filtered), [filtered])

  const setDisposition = async (row: LeadDispositionRow, disposition: LeadDispositionStatus) => {
    if (row.disposition === disposition) return
    setSavingId(row.id)
    setUpdateError(null)
    try {
      const { row: updated } = await dataApi.updateLeadDisposition(row.id, { disposition })
      onUpdateRow(updated)
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : 'Could not update disposition')
    } finally {
      setSavingId(null)
    }
  }

  const dropOnStatus = (status: LeadDispositionStatus) => {
    const row = rows.find(item => item.id === draggingId)
    setDraggingId(null)
    setDragOverStatus(null)
    if (row) void setDisposition(row, status)
  }

  return (
    <div style={S.panel}>
      <div style={S.main}>
        <div className="ed-filter-bar">
          <input
            className="ed-input"
            placeholder="Search CRM"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <span className="ed-meta">
            <span className="ed-num">{filtered.length}</span> of <span className="ed-num">{rows.length}</span> shown
          </span>
          <button
            className={`ed-btn ${viewMode === 'board' ? 'ed-btn-signal' : 'ed-btn-ghost'}`}
            onClick={() => setViewMode('board')}
          >
            Board
          </button>
          <button
            className={`ed-btn ${viewMode === 'rows' ? 'ed-btn-signal' : 'ed-btn-ghost'}`}
            onClick={() => setViewMode('rows')}
          >
            Rows
          </button>
          <span style={{ flex: 1 }} />
          <button className="ed-btn ed-btn-ghost" onClick={refresh} disabled={loading || syncing}>
            {loading ? '…' : 'Refresh'}
          </button>
          <button className="ed-btn ed-btn-signal" onClick={sync} disabled={syncing}>
            {syncing ? 'Syncing…' : 'Sync Pipedrive'}
          </button>
        </div>

        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
          {(error || updateError) && (
            <div style={{ padding: '20px 22px', color: 'var(--aw-status-error)', fontSize: 12 }}>
              {error ?? updateError}
            </div>
          )}
          {!error && filtered.length === 0 && !loading && (
            <div className="ed-empty">
              <div className="ed-eyebrow" style={{ color: 'var(--aw-text-secondary)' }}>No leads</div>
              <div className="title">{rows.length === 0 ? 'No website form leads have landed yet.' : 'Nothing matches that filter.'}</div>
              <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)', maxWidth: 420 }}>
                Website forms and Pipedrive lead/deal webhooks populate this table automatically. Use sync to backfill existing Pipedrive records.
              </div>
            </div>
          )}
          {filtered.length > 0 && viewMode === 'board' && (
            <PipelineBoard
              groups={stageGroups}
              selectedId={selectedId}
              savingId={savingId}
              dragOverStatus={dragOverStatus}
              onSelect={(id) => setSelectedId(prev => prev === id ? null : id)}
              onDragStart={setDraggingId}
              onDragEnd={() => {
                setDraggingId(null)
                setDragOverStatus(null)
              }}
              onDragOver={setDragOverStatus}
              onDrop={dropOnStatus}
              onSetDisposition={setDisposition}
            />
          )}
          {filtered.length > 0 && viewMode === 'rows' && (
            <LeadRowsTable
              rows={filtered}
              selectedId={selectedId}
              savingId={savingId}
              onSelect={(id) => setSelectedId(prev => prev === id ? null : id)}
              onSetDisposition={setDisposition}
            />
          )}
        </div>
      </div>

      {selected && <LeadDetailPanel row={selected} />}
    </div>
  )
}

interface PipelineBoardProps {
  groups: Record<LeadDispositionStatus, LeadDispositionRow[]>
  selectedId: number | null
  savingId: number | null
  dragOverStatus: LeadDispositionStatus | null
  onSelect: (id: number) => void
  onDragStart: (id: number) => void
  onDragEnd: () => void
  onDragOver: (status: LeadDispositionStatus | null) => void
  onDrop: (status: LeadDispositionStatus) => void
  onSetDisposition: (row: LeadDispositionRow, status: LeadDispositionStatus) => void
}

function PipelineBoard(props: PipelineBoardProps) {
  return (
    <div style={S.board}>
      {PIPELINE_STAGES.map(status => (
        <PipelineColumn key={status} status={status} rows={props.groups[status]} {...props} />
      ))}
    </div>
  )
}

function PipelineColumn({
  status,
  rows,
  selectedId,
  savingId,
  dragOverStatus,
  onSelect,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onSetDisposition,
}: PipelineBoardProps & { status: LeadDispositionStatus; rows: LeadDispositionRow[] }) {
  const active = dragOverStatus === status
  return (
    <section
      style={{ ...S.column, ...(active ? S.columnActive : {}) }}
      onDragOver={(event) => {
        event.preventDefault()
        onDragOver(status)
      }}
      onDragLeave={() => onDragOver(null)}
      onDrop={(event) => {
        event.preventDefault()
        onDrop(status)
      }}
    >
      <div style={S.columnHeader}>
        <div style={S.columnTitle}>
          <span className={statusClass(status)}>{STATUS_LABELS[status]}</span>
          <span className="ed-meta">{stageValue(rows)}</span>
        </div>
        <span className="ed-num">{rows.length}</span>
      </div>
      <div style={S.columnBody}>
        {rows.length === 0 && (
          <div style={{ color: 'var(--aw-text-disabled)', fontSize: 12, padding: '8px 4px' }}>Empty</div>
        )}
        {rows.map(row => (
          <PipelineCard
            key={row.id}
            row={row}
            selected={selectedId === row.id}
            saving={savingId === row.id}
            onSelect={onSelect}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onSetDisposition={onSetDisposition}
          />
        ))}
      </div>
    </section>
  )
}

interface PipelineCardProps {
  row: LeadDispositionRow
  selected: boolean
  saving: boolean
  onSelect: (id: number) => void
  onDragStart: (id: number) => void
  onDragEnd: () => void
  onSetDisposition: (row: LeadDispositionRow, status: LeadDispositionStatus) => void
}

function PipelineCard({
  row,
  selected,
  saving,
  onSelect,
  onDragStart,
  onDragEnd,
  onSetDisposition,
}: PipelineCardProps) {
  return (
    <article
      draggable={!saving}
      style={{ ...S.card, ...(selected ? S.selectedCard : {}), opacity: saving ? 0.6 : 1 }}
      onClick={() => onSelect(row.id)}
      onDragStart={(event) => {
        event.dataTransfer.setData('text/plain', String(row.id))
        event.dataTransfer.effectAllowed = 'move'
        onDragStart(row.id)
      }}
      onDragEnd={onDragEnd}
    >
      <div style={S.cardTop}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--aw-text-strong)', overflowWrap: 'anywhere' }}>
            {displayName(row)}
          </div>
          <div style={{ marginTop: 3, color: 'var(--aw-text-secondary)', fontSize: 11 }}>
            {[row.service, row.projectType].filter(Boolean).join(' · ') || row.source}
          </div>
        </div>
        <span className="ed-num">{money(row)}</span>
      </div>
      <div style={S.cardMeta}>
        <span>{contactLine(row)}</span>
        <span>·</span>
        <span>{marketLine(row)}</span>
      </div>
      <div style={S.cardMeta}>
        <span>{row.stageName ?? row.stageId ?? row.source}</span>
        <span>·</span>
        <span>{timeAgo(row.submittedAt ?? row.createdAt)}</span>
      </div>
      <select
        value={row.disposition}
        disabled={saving}
        onClick={event => event.stopPropagation()}
        onChange={event => onSetDisposition(row, event.target.value as LeadDispositionStatus)}
        style={S.compactSelect}
      >
        {PIPELINE_STAGES.map(status => (
          <option key={status} value={status}>{STATUS_LABELS[status]}</option>
        ))}
      </select>
    </article>
  )
}

interface LeadRowsTableProps {
  rows: LeadDispositionRow[]
  selectedId: number | null
  savingId: number | null
  onSelect: (id: number) => void
  onSetDisposition: (row: LeadDispositionRow, status: LeadDispositionStatus) => void
}

function LeadRowsTable({ rows, selectedId, savingId, onSelect, onSetDisposition }: LeadRowsTableProps) {
  return (
    <div style={{ height: '100%', overflowY: 'auto' }}>
      <table className="ed-table">
        <thead>
          <tr>
            <th style={{ width: 64 }}>ID</th>
            <th>Lead</th>
            <th>Contact</th>
            <th>Market</th>
            <th>Source</th>
            <th>Stage</th>
            <th style={{ width: 160 }}>Disposition</th>
            <th style={{ textAlign: 'right' }}>Value</th>
            <th style={{ textAlign: 'right' }}>When</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(row => (
            <tr
              key={row.id}
              className={selectedId === row.id ? 'is-selected' : undefined}
              onClick={() => onSelect(row.id)}
            >
              <td className="id">{String(row.id).padStart(5, '0')}</td>
              <td>
                <div style={{ fontWeight: 500 }}>{displayName(row)}</div>
                {(row.service || row.projectType) && (
                  <div style={{ fontSize: 11, color: 'var(--aw-text-secondary)', marginTop: 3 }}>
                    {[row.service, row.projectType].filter(Boolean).join(' · ')}
                  </div>
                )}
              </td>
              <td>
                <div style={{ fontSize: 12 }}>{row.email ?? row.phone ?? '—'}</div>
                {row.email && row.phone && (
                  <div style={{ fontSize: 11, color: 'var(--aw-text-secondary)', marginTop: 3 }}>{row.phone}</div>
                )}
              </td>
              <td>
                <div style={{ fontSize: 12 }}>{[row.city, row.state].filter(Boolean).join(', ') || '—'}</div>
                {row.zip && <div className="id" style={{ marginTop: 3 }}>{row.zip}</div>}
              </td>
              <td><span className="ed-tag">{row.source}</span></td>
              <td>
                <div style={{ fontSize: 12 }}>{row.stageName ?? row.stageId ?? '—'}</div>
                {row.pipelineId && <div className="id" style={{ marginTop: 3 }}>pipeline {row.pipelineId}</div>}
              </td>
              <td onClick={event => event.stopPropagation()}>
                <select
                  value={row.disposition}
                  disabled={savingId === row.id}
                  onChange={event => onSetDisposition(row, event.target.value as LeadDispositionStatus)}
                  style={S.compactSelect}
                >
                  {PIPELINE_STAGES.map(status => (
                    <option key={status} value={status}>{STATUS_LABELS[status]}</option>
                  ))}
                </select>
              </td>
              <td className="num">{money(row)}</td>
              <td className="time" style={{ textAlign: 'right' }}>{timeAgo(row.submittedAt ?? row.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function LeadDetailPanel({ row }: { row: LeadDispositionRow }) {
  return (
    <aside className="ed-detail">
      <div className="ed-detail-head">
        <div className="ed-eyebrow">LEAD · {String(row.id).padStart(5, '0')}</div>
        <div className="ed-display-2">{displayName(row)}</div>
        <div className="ed-meta">{new Date(row.submittedAt ?? row.createdAt).toLocaleString()}</div>
      </div>
      <div className="ed-detail-body">
        <dl className="ed-kv">
          <dt>Disposition</dt>
          <dd><span className={statusClass(row.disposition)}>{STATUS_LABELS[row.disposition]}</span></dd>
          <dt>Email</dt>
          <dd>{row.email ?? '—'}</dd>
          <dt>Phone</dt>
          <dd>{row.phone ?? '—'}</dd>
          <dt>Address</dt>
          <dd>{[row.address, row.city, row.state, row.zip].filter(Boolean).join(', ') || '—'}</dd>
          <dt>Source</dt>
          <dd>{row.source}</dd>
          <dt>Pipedrive</dt>
          <dd>{[row.stageName ?? row.stageId, row.pipelineId ? `pipeline ${row.pipelineId}` : null].filter(Boolean).join(' · ') || '—'}</dd>
          <dt>Value</dt>
          <dd>{money(row)}</dd>
          <dt>Landing page</dt>
          <dd>{row.landingPage ?? row.referer ?? '—'}</dd>
        </dl>

        {row.message && (
          <div>
            <div className="ed-eyebrow" style={{ marginBottom: 10 }}>Form message</div>
            <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)', lineHeight: 1.55 }}>
              {row.message}
            </div>
          </div>
        )}

        {row.notes && (
          <div>
            <div className="ed-eyebrow" style={{ marginBottom: 10 }}>Notes</div>
            <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)', lineHeight: 1.55 }}>
              {row.notes}
            </div>
          </div>
        )}

        {row.utm && Object.keys(row.utm).length > 0 && (
          <div>
            <div className="ed-eyebrow" style={{ marginBottom: 10 }}>Attribution</div>
            <pre style={{
              fontFamily: 'var(--aw-mono)',
              fontSize: 11,
              background: 'var(--aw-bg-input)',
              border: '1px solid var(--aw-line)',
              padding: 12,
              color: 'var(--aw-text-secondary)',
              overflow: 'auto',
              margin: 0,
              maxHeight: 180,
            }}>
              {JSON.stringify(row.utm, null, 2)}
            </pre>
          </div>
        )}
      </div>
    </aside>
  )
}
