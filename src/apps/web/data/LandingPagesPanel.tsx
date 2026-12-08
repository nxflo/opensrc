import { useMemo, useState } from 'react'
import type { LandingPageMetric, LandingPageMetricsPayload } from './api.js'

interface LandingPagesPanelProps {
  payload: LandingPageMetricsPayload | null
  loading: boolean
  error: string | null
  days: number
  setDays: (days: number) => void
  refresh: () => void
}

const DAY_OPTIONS = [7, 30, 90] as const

function formatPercent(value: number | null): string {
  if (value == null) return '—'
  return `${(value * 100).toFixed(1)}%`
}

function formatCurrency(value: number): string {
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(value)
}

function formatWhen(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString()
}

function metricLabel(metric: LandingPageMetric): string {
  return metric.pageTitle ?? metric.pageUrl ?? metric.pagePath
}

export function LandingPagesPanel({
  payload,
  loading,
  error,
  days,
  setDays,
  refresh,
}: LandingPagesPanelProps) {
  const [filter, setFilter] = useState('')
  const rows = payload?.rows ?? []

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return rows
    return rows.filter(row =>
      metricLabel(row).toLowerCase().includes(q) ||
      row.pagePath.toLowerCase().includes(q),
    )
  }, [filter, rows])

  const totals = payload?.totals

  return (
    <div style={{ display: 'flex', flex: 1, minHeight: 0, flexDirection: 'column' }}>
      <div className="ed-filter-bar">
        <input
          className="ed-input"
          placeholder="Search landing pages…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <span className="ed-meta">
          <span className="ed-num">{filtered.length}</span> of <span className="ed-num">{rows.length}</span> pages
        </span>
        <span style={{ flex: 1 }} />
        <div style={{ display: 'flex', gap: 6 }}>
          {DAY_OPTIONS.map(option => (
            <button
              key={option}
              className={`ed-btn ${days === option ? 'ed-btn-signal' : 'ed-btn-ghost'}`}
              onClick={() => setDays(option)}
            >
              {option}d
            </button>
          ))}
        </div>
        <button className="ed-btn ed-btn-ghost" onClick={refresh} disabled={loading}>
          {loading ? '…' : 'Refresh'}
        </button>
      </div>

      <div className="ed-stats-strip" style={{ margin: '12px 16px 0' }}>
        <div className="ed-card-stat">
          <div className="ed-stat-label">Views</div>
          <div className="ed-stat-num signal">{totals?.views ?? 0}</div>
        </div>
        <div className="ed-card-stat">
          <div className="ed-stat-label">Leads</div>
          <div className="ed-stat-num signal">{totals?.leads ?? 0}</div>
        </div>
        <div className="ed-card-stat">
          <div className="ed-stat-label">Conversion</div>
          <div className="ed-stat-num">{formatPercent(totals?.conversionRate ?? null)}</div>
        </div>
        <div className="ed-card-stat">
          <div className="ed-stat-label">Pipeline</div>
          <div className="ed-stat-num">{formatCurrency(totals?.pipelineValue ?? 0)}</div>
        </div>
      </div>

      <div style={{ flex: 1, overflowY: 'auto', marginTop: 12 }}>
        {error && (
          <div style={{ padding: '20px 22px', color: 'var(--aw-status-error)', fontSize: 12 }}>
            {error}
          </div>
        )}
        {!error && filtered.length === 0 && !loading && (
          <div className="ed-empty">
            <div className="ed-eyebrow" style={{ color: 'var(--aw-text-secondary)' }}>No landing page traffic</div>
            <div className="title">{rows.length === 0 ? 'No pageviews captured yet.' : 'Nothing matches that filter.'}</div>
            <div style={{ fontSize: 12, color: 'var(--aw-text-secondary)', maxWidth: 420 }}>
              Add the NXFLO pageview snippet to each landing page so views, leads, and CAPI delivery can reconcile here.
            </div>
          </div>
        )}
        {filtered.length > 0 && (
          <table className="ed-table">
            <thead>
              <tr>
                <th>Landing page</th>
                <th style={{ textAlign: 'right' }}>Views</th>
                <th style={{ textAlign: 'right' }}>Unique</th>
                <th style={{ textAlign: 'right' }}>Leads</th>
                <th style={{ textAlign: 'right' }}>CVR</th>
                <th style={{ textAlign: 'right' }}>Open</th>
                <th style={{ textAlign: 'right' }}>Won</th>
                <th style={{ textAlign: 'right' }}>Pipeline</th>
                <th style={{ textAlign: 'right' }}>CAPI</th>
                <th style={{ textAlign: 'right' }}>Last activity</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(row => (
                <tr key={row.key}>
                  <td>
                    <div style={{ fontWeight: 500 }}>{metricLabel(row)}</div>
                    <div className="id" style={{ marginTop: 3 }}>{row.pagePath}</div>
                  </td>
                  <td className="num">{row.views}</td>
                  <td className="num">{row.uniqueVisitors}</td>
                  <td className="num">{row.leads}</td>
                  <td className="num">{formatPercent(row.conversionRate)}</td>
                  <td className="num">{row.openLeads}</td>
                  <td className="num">{row.wonLeads}</td>
                  <td className="num">{formatCurrency(row.pipelineValue)}</td>
                  <td className="num">
                    <span className={row.capiEvents === row.capiSuccesses ? 'ed-pill ed-pill-jade' : 'ed-pill ed-pill-rust'}>
                      {row.capiSuccesses}/{row.capiEvents}
                    </span>
                  </td>
                  <td className="time" style={{ textAlign: 'right' }}>
                    {formatWhen(row.lastLeadAt ?? row.lastViewAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  )
}
