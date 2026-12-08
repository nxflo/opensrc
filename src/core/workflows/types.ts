// Visual workflow types — mirrors the React Flow shape so frontend and runner
// agree on the wire format. `data` is node-type-specific.

export type NodeKind =
  // Triggers
  | 'webhook_trigger'
  | 'schedule_trigger'
  | 'manual_trigger'
  // Tools (auto-generated from ToolRegistry; node `data.tool` carries the name)
  | 'tool'
  // Logic
  | 'filter'
  | 'branch'
  | 'loop'
  | 'agent_call'

export interface WorkflowNode {
  id: string
  type: NodeKind
  position: { x: number; y: number }
  data: Record<string, unknown>
}

export interface WorkflowEdge {
  id: string
  source: string
  target: string
  // Optional label used by `branch` to pick the true/false outgoing edge.
  sourceHandle?: string | null
  targetHandle?: string | null
}

export interface Workflow {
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

export type RunStatus = 'queued' | 'running' | 'success' | 'failed' | 'cancelled'
export type RunTrigger = 'manual' | 'webhook' | 'schedule'
export type WorkflowTraceStatus = 'running' | 'success' | 'stopped' | 'failed' | 'cancelled' | 'skipped'
export type WorkflowNodeRisk = 'read' | 'workspace_write' | 'external_write' | 'destructive' | 'blocked'

export interface WorkflowRunTraceStep {
  id: string
  nodeId: string
  nodeType: NodeKind
  label: string
  status: WorkflowTraceStatus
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

export interface WorkflowRun {
  id: string
  client: string
  workflowId: string
  status: RunStatus
  trigger: RunTrigger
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

// ---- Node catalog (shape served to the UI palette / inspector) -------------

export interface NodeCatalogEntry {
  kind: NodeKind
  /** Tool name when kind === 'tool', else undefined. */
  tool?: string
  category: 'trigger' | 'tool' | 'logic' | 'agent'
  label: string
  description: string
  /** JSONSchema (from Zod) for tool nodes. Built-in nodes ship a hand-written schema. */
  inputSchema: Record<string, unknown>
  /** Workflow execution risk class. The runner enforces this server-side. */
  risk: WorkflowNodeRisk
  /** Whether a manual run may proceed after an explicit UI confirmation. */
  manualConfirmationAllowed?: boolean
  /** Human-readable policy reason for disabled/locked nodes. */
  policyReason?: string
  /** Whether the node terminates a branch (no outgoing edges expected). */
  terminal?: boolean
}
