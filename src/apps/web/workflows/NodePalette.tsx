import { useMemo, useState } from 'react'
import type { NodeCatalogEntry } from './api.js'

interface NodePaletteProps {
  catalog: NodeCatalogEntry[]
  policyEnforced: boolean
  onAdd: (entry: NodeCatalogEntry) => void
}

const CATEGORY_LABELS: Record<NodeCatalogEntry['category'], string> = {
  trigger: 'Triggers',
  logic: 'Logic',
  agent: 'Agents',
  tool: 'Tools',
}

const CATEGORY_ORDER: NodeCatalogEntry['category'][] = ['trigger', 'logic', 'agent', 'tool']

const LOCKED_RISKS = new Set<NodeCatalogEntry['risk']>(['external_write', 'destructive', 'blocked'])

interface NodePaletteItemProps {
  entry: NodeCatalogEntry
  policyEnforced: boolean
  onAdd: (entry: NodeCatalogEntry) => void
}

function isLocked(entry: NodeCatalogEntry, policyEnforced: boolean): boolean {
  if (!policyEnforced) return false
  return LOCKED_RISKS.has(entry.risk)
}

function riskLabel(entry: NodeCatalogEntry, policyEnforced: boolean): string | null {
  if (!policyEnforced) return null
  if (entry.risk === 'read') return null
  return entry.risk === 'workspace_write' ? 'confirm' : 'locked'
}

function NodePaletteItem({ entry, policyEnforced, onAdd }: NodePaletteItemProps) {
  const locked = isLocked(entry, policyEnforced)
  const badge = riskLabel(entry, policyEnforced)
  const description = locked ? (entry.policyReason ?? entry.description) : entry.description

  return (
    <button
      key={entry.kind + (entry.tool ?? '')}
      onClick={() => {
        if (locked) return
        onAdd(entry)
      }}
      disabled={locked}
      style={{
        display: 'block',
        width: '100%',
        background: 'transparent',
        border: 'none',
        borderBottom: '1px solid var(--aw-line)',
        color: locked ? 'var(--aw-text-disabled)' : 'var(--aw-text)',
        padding: '8px 12px',
        textAlign: 'left',
        cursor: locked ? 'not-allowed' : 'pointer',
        fontSize: '12px',
        opacity: locked ? 0.72 : 1,
      }}
      onMouseEnter={(e) => {
        if (!locked) e.currentTarget.style.backgroundColor = 'var(--aw-bg-row-hover)'
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.backgroundColor = 'transparent'
      }}
      title={entry.policyReason ?? entry.description}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: '2px' }}>
        <span style={{ fontWeight: 500, flex: 1 }}>{entry.label}</span>
        {badge && (
          <span
            className={entry.risk === 'workspace_write' ? 'ed-tag' : 'ed-tag ed-tag-rust'}
            style={entry.risk === 'workspace_write' ? { color: 'var(--aw-status-warning)', borderColor: 'var(--aw-status-warning)' } : undefined}
          >
            {badge}
          </span>
        )}
      </div>
      <div style={{
        fontSize: '10px',
        color: 'var(--aw-text-secondary)',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      }}>
        {description}
      </div>
    </button>
  )
}

export function NodePalette({ catalog, policyEnforced, onAdd }: NodePaletteProps) {
  const [filter, setFilter] = useState('')

  const grouped = useMemo(() => {
    const lower = filter.trim().toLowerCase()
    const filtered = lower
      ? catalog.filter(n =>
          n.label.toLowerCase().includes(lower) ||
          n.description.toLowerCase().includes(lower) ||
          (n.tool ?? '').toLowerCase().includes(lower)
        )
      : catalog
    const map = new Map<NodeCatalogEntry['category'], NodeCatalogEntry[]>()
    for (const cat of CATEGORY_ORDER) map.set(cat, [])
    for (const entry of filtered) map.get(entry.category)?.push(entry)
    return map
  }, [catalog, filter])

  return (
    <div className="workflow-node-palette" style={{
      width: '260px',
      borderRight: '1px solid var(--aw-line)',
      backgroundColor: 'var(--aw-bg-container)',
      overflowY: 'auto',
      flexShrink: 0,
      display: 'flex',
      flexDirection: 'column',
    }}>
      <div style={{ padding: '12px', borderBottom: '1px solid var(--aw-line)' }}>
        <input
          className="ed-input"
          type="text"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Search nodes…"
          style={{ width: '100%', minWidth: 0 }}
        />
      </div>

      <div style={{ flex: 1, overflowY: 'auto' }}>
        {CATEGORY_ORDER.map(cat => {
          const items = grouped.get(cat) ?? []
          if (items.length === 0) return null
          return (
            <div key={cat}>
              <div className="ed-eyebrow" style={{ padding: '12px 12px 6px', fontSize: 10 }}>
                {CATEGORY_LABELS[cat]}
              </div>
              {items.map(entry => (
                <NodePaletteItem key={entry.kind + (entry.tool ?? '')} entry={entry} policyEnforced={policyEnforced} onAdd={onAdd} />
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}
