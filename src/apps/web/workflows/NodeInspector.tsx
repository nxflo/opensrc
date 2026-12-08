import { useMemo, useState, useEffect } from 'react'
import type { NodeCatalogEntry, WorkflowNode } from './api.js'

interface NodeInspectorProps {
  node: WorkflowNode | null
  catalog: NodeCatalogEntry[]
  onChange: (data: Record<string, unknown>) => void
  onDelete: () => void
}

interface SchemaProperty {
  type?: string
  description?: string
  enum?: string[]
}

function getSchemaProps(schema: Record<string, unknown> | undefined): {
  props: Record<string, SchemaProperty>
  required: string[]
} {
  if (!schema || typeof schema !== 'object') return { props: {}, required: [] }
  const props = (schema.properties as Record<string, SchemaProperty>) ?? {}
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : []
  return { props, required }
}

function outputReferenceFor(node: WorkflowNode): string {
  if (node.type === 'tool') return `{{$${node.id}.content}}`
  if (node.type === 'agent_call') return `{{$${node.id}.text}}`
  if (node.type === 'branch') return `{{$${node.id}.branch}}`
  if (node.type === 'filter') return `{{$${node.id}.passed}}`
  return `{{$${node.id}}}`
}

export function NodeInspector({ node, catalog, onChange, onDelete }: NodeInspectorProps) {
  const entry = useMemo(() => {
    if (!node) return null
    if (node.type === 'tool') {
      const toolName = (node.data as { tool?: string }).tool
      return catalog.find(c => c.kind === 'tool' && c.tool === toolName) ?? null
    }
    return catalog.find(c => c.kind === node.type) ?? null
  }, [node, catalog])

  if (!node) {
    return (
      <div className="workflow-node-inspector" style={{
        width: '320px',
        borderLeft: '1px solid var(--aw-line)',
        backgroundColor: 'var(--aw-bg-container)',
        padding: '16px',
        color: 'var(--aw-text-secondary)',
        fontSize: '12px',
        flexShrink: 0,
      }}>
        Select a node to edit its configuration.
      </div>
    )
  }

  return (
    <div className="workflow-node-inspector" style={{
      width: '320px',
      borderLeft: '1px solid var(--aw-line)',
      backgroundColor: 'var(--aw-bg-container)',
      overflowY: 'auto',
      flexShrink: 0,
      display: 'flex',
      flexDirection: 'column',
    }}>
      <div style={{ padding: '16px', borderBottom: '1px solid var(--aw-line)' }}>
        <div className="ed-eyebrow" style={{ fontSize: 10, marginBottom: 4 }}>
          {entry?.category ?? 'node'}
        </div>
        <div style={{ fontSize: '14px', color: 'var(--aw-text-strong)', fontWeight: 500, marginBottom: '6px' }}>
          {entry?.label ?? node.type}
        </div>
        {entry?.description && (
          <div style={{ fontSize: '11px', color: 'var(--aw-text-secondary)', lineHeight: 1.5 }}>
            {entry.description}
          </div>
        )}
        {entry?.risk && entry.risk !== 'read' && (
          <div style={{
            marginTop: 10,
            padding: '8px',
            border: '1px solid var(--aw-line)',
            borderLeft: `2px solid ${entry.risk === 'workspace_write' ? 'var(--aw-status-warning)' : 'var(--aw-status-error)'}`,
            background: 'var(--aw-bg-input)',
            color: entry.risk === 'workspace_write' ? 'var(--aw-status-warning)' : 'var(--aw-status-error)',
            fontSize: 10,
            lineHeight: 1.45,
          }}>
            {entry.risk === 'workspace_write' ? 'Manual confirmation required.' : 'Locked for workflows.'}
            {entry.policyReason ? ` ${entry.policyReason}` : ''}
          </div>
        )}
        <div style={{
          marginTop: 10,
          padding: '8px',
          border: '1px solid var(--aw-line)',
          background: 'var(--aw-bg-input)',
          fontSize: 10,
          color: 'var(--aw-text-secondary)',
          lineHeight: 1.5,
        }}>
          <div>Node ID: <code style={codeStyle}>{node.id}</code></div>
          <div>Use output: <code style={codeStyle}>{outputReferenceFor(node)}</code></div>
          <div>Trigger data: <code style={codeStyle}>{'{{$trigger.field}}'}</code></div>
        </div>
      </div>

      <div style={{ flex: 1, padding: '16px' }}>
        {node.type === 'tool' ? (
          <ToolNodeForm node={node} entry={entry} onChange={onChange} />
        ) : (
          <SimpleNodeForm node={node} entry={entry} onChange={onChange} />
        )}
      </div>

      <div style={{ padding: '16px', borderTop: '1px solid var(--aw-line)' }}>
        <button
          onClick={onDelete}
          className="ed-btn"
          style={{
            width: '100%',
            justifyContent: 'center',
            color: 'var(--aw-status-error)',
          }}
        >
          Delete node
        </button>
      </div>
    </div>
  )
}

function SimpleNodeForm({ node, entry, onChange }: {
  node: WorkflowNode
  entry: NodeCatalogEntry | null
  onChange: (data: Record<string, unknown>) => void
}) {
  const { props, required } = getSchemaProps(entry?.inputSchema)
  const data = node.data as Record<string, unknown>

  function update(key: string, value: unknown) {
    onChange({ ...data, [key]: value })
  }

  return (
    <div>
      {(node.type === 'branch' || node.type === 'filter') && (
        <div style={helperStyle}>
          Expressions can use trigger fields and safe helpers, for example <code style={codeStyle}>Boolean(trigger.email || trigger.phone)</code>. Branch nodes must connect from the true and false handles.
        </div>
      )}
      {node.type === 'schedule_trigger' && (
        <div style={helperStyle}>
          Use intervalMinutes for simple schedules, or a 5-field cron expression for exact timing. Keep drafts disabled until the schedule is tested.
        </div>
      )}
      {Object.entries(props).map(([key, prop]) => (
        <FormField
          key={key}
          name={key}
          prop={prop}
          required={required.includes(key)}
          value={data[key]}
          onChange={(v) => update(key, v)}
        />
      ))}
    </div>
  )
}

function ToolNodeForm({ node, entry, onChange }: {
  node: WorkflowNode
  entry: NodeCatalogEntry | null
  onChange: (data: Record<string, unknown>) => void
}) {
  // Tool nodes carry { tool, input } in their data. Render the tool's input schema.
  const { props, required } = getSchemaProps(entry?.inputSchema)
  const data = node.data as { tool?: string; input?: Record<string, unknown> }
  const input = data.input ?? {}

  function update(key: string, value: unknown) {
    onChange({ ...data, input: { ...input, [key]: value } })
  }

  if (Object.keys(props).length === 0) {
    return (
      <div style={{ fontSize: '11px', color: 'var(--aw-text-secondary)' }}>
        This tool takes no input parameters.
      </div>
    )
  }

  return (
    <div>
      <div style={helperStyle}>
        Tool inputs can mix plain text and references. Example: <code style={codeStyle}>{'{{$trigger.email}}'}</code>. Tool output is usually available as <code style={codeStyle}>{'{{$node_id.content}}'}</code>.
      </div>
      {Object.entries(props).map(([key, prop]) => (
        <FormField
          key={key}
          name={key}
          prop={prop}
          required={required.includes(key)}
          value={input[key]}
          onChange={(v) => update(key, v)}
        />
      ))}
    </div>
  )
}

function FormField({ name, prop, required, value, onChange }: {
  name: string
  prop: SchemaProperty
  required: boolean
  value: unknown
  onChange: (value: unknown) => void
}) {
  const [text, setText] = useState(() => valueToText(value))

  // Keep local text in sync when value changes externally (e.g. node switch).
  useEffect(() => {
    setText(valueToText(value))
  }, [value])

  function commit(raw: string) {
    setText(raw)
    if (prop.type === 'number') {
      const n = Number(raw)
      onChange(Number.isFinite(n) && raw.trim() !== '' ? n : undefined)
    } else if (prop.type === 'boolean') {
      onChange(raw === 'true')
    } else {
      onChange(raw)
    }
  }

  let control: React.ReactNode
  if (prop.enum) {
    control = (
      <select
        className="ed-input"
        value={text}
        onChange={(e) => commit(e.target.value)}
        style={fieldStyle}
      >
        <option value="">— select —</option>
        {prop.enum.map(opt => (
          <option key={opt} value={opt}>{opt}</option>
        ))}
      </select>
    )
  } else if (prop.type === 'boolean') {
    control = (
      <select
        className="ed-input"
        value={text}
        onChange={(e) => commit(e.target.value)}
        style={fieldStyle}
      >
        <option value="false">false</option>
        <option value="true">true</option>
      </select>
    )
  } else {
    control = (
      <textarea
        className="ed-input"
        value={text}
        onChange={(e) => commit(e.target.value)}
        rows={prop.description && prop.description.length > 50 ? 3 : 1}
        style={{ ...fieldStyle, height: 'auto', resize: 'vertical', minHeight: '28px', lineHeight: 1.5 }}
      />
    )
  }

  return (
    <div style={{ marginBottom: '12px' }}>
      <label className="ed-eyebrow" style={{ display: 'block', fontSize: '10px', marginBottom: '4px' }}>
        {name}{required && <span style={{ color: 'var(--aw-status-error)', marginLeft: '4px' }}>*</span>}
      </label>
      {control}
      {prop.description && (
        <div style={{ fontSize: '10px', color: 'var(--aw-text-secondary)', marginTop: '2px', lineHeight: 1.4 }}>
          {prop.description}
        </div>
      )}
    </div>
  )
}

const fieldStyle: React.CSSProperties = {
  width: '100%',
  padding: '6px 8px',
  fontSize: '12px',
}

const helperStyle: React.CSSProperties = {
  marginBottom: 12,
  padding: 10,
  border: '1px solid var(--aw-line)',
  borderLeft: '2px solid var(--aw-status-info)',
  background: 'var(--aw-bg-input)',
  color: 'var(--aw-text-secondary)',
  fontSize: 11,
  lineHeight: 1.5,
}

const codeStyle: React.CSSProperties = {
  color: 'var(--aw-text)',
  fontFamily: 'var(--aw-mono)',
  fontSize: '0.95em',
}

function valueToText(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}
