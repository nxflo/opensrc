// Thin fetch wrappers for /api/workflows. Mirrors patterns used elsewhere in
// the SPA: credentials: 'include' + X-NXFLO-CSRF header.

const HEADERS = { 'Content-Type': 'application/json', 'X-NXFLO-CSRF': '1' } as const

export interface WorkflowSummary {
  id: string
  client: string
  name: string
  description?: string | null
  nodes: WorkflowNode[]
  edges: WorkflowEdge[]
  enabled: boolean
  nextRunAt?: string | null
  lastRunAt?: string | null
  lastValidatedPolicyVersion?: string | null
  lastPolicyValidatedAt?: string | null
  lastPolicyFailures?: string[]
  createdAt: string
  updatedAt: string
}

export interface WorkflowNode {
  id: string
  type: string
  position: { x: number; y: number }
  data: Record<string, unknown>
}

export interface WorkflowEdge {
  id: string
  source: string
  target: string
  sourceHandle?: string | null
  targetHandle?: string | null
}

export interface WorkflowRun {
  id: string
  client: string
  workflowId: string
  status: 'queued' | 'running' | 'success' | 'failed' | 'cancelled'
  trigger: 'manual' | 'webhook' | 'schedule'
  triggerData: Record<string, unknown>
  nodeOutputs: Record<string, unknown>
  trace?: WorkflowRunTraceStep[]
  error?: string | null
  idempotencyKey?: string | null
  policyVersion?: string | null
  policyFailures?: string[]
  startedAt: string
  completedAt?: string | null
}

export type WorkflowRunTrigger = WorkflowRun['trigger']
export type WorkflowRunStatus = WorkflowRun['status']

export interface WorkflowResultTraceStep {
  nodeId: string
  nodeType: string
  label: string
  status: string
  durationMs?: number | null
  error?: string | null
}

export interface WorkflowResult {
  id: string
  workflowId: string
  workflowName: string
  status: WorkflowRunStatus
  trigger: WorkflowRunTrigger
  startedAt: string
  completedAt?: string | null
  error?: string | null
  traceSummary: WorkflowResultTraceStep[]
  agentOutput: unknown
}

export interface WorkflowPolicyFlags {
  enforcementEnabled: boolean
  workspaceWriteConfirmationRequired: boolean
  version: string
}

export interface WorkflowRunTraceStep {
  id: string
  nodeId: string
  nodeType: string
  label: string
  status: 'running' | 'success' | 'stopped' | 'failed' | 'cancelled' | 'skipped'
  startedAt: string
  completedAt?: string | null
  durationMs?: number | null
  idempotencyKey?: string
  attemptCount?: number
  reusedIdempotencyResult?: boolean
  input?: unknown
  output?: unknown
  error?: string | null
  handle?: string | null
  nextNodeIds?: string[]
}

export interface NodeCatalogEntry {
  kind: string
  tool?: string
  category: 'trigger' | 'tool' | 'logic' | 'agent'
  label: string
  description: string
  inputSchema: Record<string, unknown>
  risk: 'read' | 'workspace_write' | 'external_write' | 'destructive' | 'blocked'
  manualConfirmationAllowed?: boolean
  policyReason?: string
}

export interface ConnectorWriteTool {
  name: string
  label: string
  risk: 'workspace_write' | 'external_write'
}

export interface ConnectorInfo {
  platform: string
  label: string
  connected: boolean
  writeTools: ConnectorWriteTool[]
}

export interface ScheduledAgentCreateInput {
  name: string
  description?: string
  prompt: string
  agentType?: string
  toolMode?: 'read_only' | 'none' | 'workspace_write' | 'external_write'
  connectors?: string[]
  budgetCeilingUsd?: number
  cron?: string
  intervalMinutes?: number
  enabled?: boolean
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    credentials: 'include',
    headers: { ...HEADERS, ...(init?.headers ?? {}) },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`${res.status}: ${text || res.statusText}`)
  }
  return res.json() as Promise<T>
}

export const workflowApi = {
  list: () => request<{ workflows: WorkflowSummary[] }>('/api/workflows'),
  get: (id: string) => request<{ workflow: WorkflowSummary }>(`/api/workflows/${id}`),
  catalog: () => request<{ nodes: NodeCatalogEntry[]; policy?: WorkflowPolicyFlags }>('/api/workflows/nodes'),
  connectors: () => request<{ connectors: ConnectorInfo[]; externalWritesEnabled: boolean }>('/api/workspace/connectors'),
  create: (input: { name: string; description?: string; nodes: WorkflowNode[]; edges: WorkflowEdge[]; enabled?: boolean }) =>
    request<{ workflow: WorkflowSummary }>('/api/workflows', {
      method: 'POST', body: JSON.stringify(input),
    }),
  createScheduledAgent: (input: ScheduledAgentCreateInput) =>
    request<{ workflow: WorkflowSummary }>('/api/workflows/scheduled-agent', {
      method: 'POST', body: JSON.stringify(input),
    }),
  createFromPrompt: (prompt: string) =>
    request<{ workflow: WorkflowSummary; summary: string }>('/api/workflows/from-prompt', {
      method: 'POST', body: JSON.stringify({ prompt }),
    }),
  update: (id: string, input: Partial<{ name: string; description: string | null; nodes: WorkflowNode[]; edges: WorkflowEdge[]; enabled: boolean }>) =>
    request<{ workflow: WorkflowSummary }>(`/api/workflows/${id}`, {
      method: 'PUT', body: JSON.stringify(input),
    }),
  remove: (id: string) =>
    request<{ ok: boolean }>(`/api/workflows/${id}`, { method: 'DELETE' }),
  run: (id: string, body?: { trigger?: WorkflowRunTrigger; triggerData?: Record<string, unknown>; idempotencyKey?: string | null } | Record<string, unknown>) =>
    request<{ run: WorkflowRun }>(`/api/workflows/${id}/run`, {
      method: 'POST', body: JSON.stringify(body ?? {}),
    }),
  runs: (id: string, limit = 50) =>
    request<{ runs: WorkflowRun[] }>(`/api/workflows/${id}/runs?limit=${limit}`),
  results: (opts: { limit?: number; status?: WorkflowRunStatus | null } = {}) => {
    const params = new URLSearchParams()
    params.set('limit', String(opts.limit ?? 50))
    if (opts.status) params.set('status', opts.status)
    return request<{ results: WorkflowResult[] }>(`/api/workflows/results?${params.toString()}`)
  },
  cancelRun: (workflowId: string, runId: string) =>
    request<{ ok: boolean; runId: string; cancelled: boolean }>(`/api/workflows/${workflowId}/runs/${runId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
}
