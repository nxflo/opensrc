type FlagValue = {
  env: string
  enabled: boolean
  defaultEnabled: boolean
  raw?: string
}

const TRUTHY = new Set(['1', 'true', 'yes', 'on', 'enabled'])
const FALSY = new Set(['0', 'false', 'no', 'off', 'disabled'])

function readFlag(env: string, defaultEnabled: boolean): FlagValue {
  const raw = process.env[env]?.trim()
  if (!raw) return { env, enabled: defaultEnabled, defaultEnabled }
  const normalized = raw.toLowerCase()
  if (TRUTHY.has(normalized)) return { env, enabled: true, defaultEnabled, raw }
  if (FALSY.has(normalized)) return { env, enabled: false, defaultEnabled, raw }
  return { env, enabled: defaultEnabled, defaultEnabled, raw }
}

export function isWorkflowPolicyEnforcementEnabled(): boolean {
  return readFlag('NXFLO_WORKFLOW_POLICY_ENFORCEMENT', true).enabled
}

export function isWorkflowWorkspaceWriteConfirmationRequired(): boolean {
  return readFlag('NXFLO_WORKFLOW_WORKSPACE_WRITE_CONFIRMATION', true).enabled
}

export function isOneTimeInviteLinksEnabled(): boolean {
  return readFlag('NXFLO_ONE_TIME_INVITES', true).enabled
}

export function isLegacyWorkspaceTokenExchangeEnabled(): boolean {
  return readFlag('NXFLO_LEGACY_WORKSPACE_TOKEN_EXCHANGE', true).enabled
}

// Kill switch for connector writes in routines. When OFF (default), routines
// are read-only as before (D-014..D-016). When ON, a routine may invoke its
// granted connectors' external_write tools on manual AND scheduled triggers,
// gated per-routine by an explicit connector grant + budget ceiling + audit.
// Destructive tools are NEVER reachable regardless of this flag. See D-031.
export function isRoutineExternalWritesEnabled(): boolean {
  return readFlag('NXFLO_ROUTINE_EXTERNAL_WRITES', false).enabled
}

// Cross-instance live-session coordination. When OFF (default), the daemon
// behaves exactly as before: live sessions live only in the local in-memory
// Map and `interrupt` aborts only the local AbortController. When ON (and
// Postgres is enabled), sessions register an ownership lease, take a
// single-flight turn lock, and an interrupt that lands on the wrong Cloud Run
// instance is routed via a durable cancel flag the owning instance polls.
// See the coordination module under src/core/coordination/.
export function isStatefulCoordinationEnabled(): boolean {
  return readFlag('NXFLO_STATEFUL_COORDINATION', false).enabled
}

// User feedback capture on assistant outputs (thumbs up/down in chat). When
// OFF (default), the /api/workspace/feedback route 404s and the SPA hides the
// buttons (gated via features.feedback on /api/workspace/status). Part of the
// close-the-feedback-loop epic; the telemetry pulse reads what this captures.
export function isFeedbackCaptureEnabled(): boolean {
  return readFlag('NXFLO_FEEDBACK_CAPTURE', false).enabled
}

// In-daemon telemetry reader ("pulse"). When ON, a 5-minute tick reads the
// error log, agent invocations, and user feedback, writes deduped alert +
// daily-synthesis rows to nxflo_telemetry_pulse, and emails an operator
// digest on newly inserted alerts. No LLM in the tick; reads + SQL only.
export function isTelemetryPulseEnabled(): boolean {
  return readFlag('NXFLO_TELEMETRY_PULSE', false).enabled
}

// Trajectory-aware routing: before dispatching a specialist, the chat harness
// checks recent invocation history for (workspace, agentType) and injects a
// reliability notice into the specialist prompt + the orchestrator tool_result
// when most recent runs failed. Advisory only — never blocks a dispatch; the
// lookup fails open in 500ms. See src/core/agents/trajectory.ts.
export function isTrajectoryRoutingEnabled(): boolean {
  return readFlag('NXFLO_TRAJECTORY_ROUTING', false).enabled
}

// Auto-postmortem queueing. When ON (and the pulse is on), an agent-failure
// streak also queues a postmortem TASK row (max one per workspace+agentType
// per day) with a ready-to-paste `09-postmortem` skill invocation, surfaced
// in the digest email. Deliberately NOT an unattended agent run — scheduled
// LLM spend stays off per D-016; the operator pastes the command into chat
// where the existing skill machinery (post-conditions included) executes it.
export function isAutoPostmortemEnabled(): boolean {
  return readFlag('NXFLO_AUTO_POSTMORTEM', false).enabled
}

// Multi-step natural-language workflow generation. When OFF (default), the
// plain-English builder (/api/workflows/from-prompt) produces a single
// read-only agent job — unchanged. When ON, the model may plan a short LINEAR
// pipeline of read-only steps (agent / tool / filter) that reference each
// other's outputs via {{$stepId.field}}. It stays read-only end to end: the
// model only ever sees the read-risk subset of the tool catalog, the builder
// DROPS any step naming a tool outside that set, and buildPolicyValidatedWorkflow
// remains the hard server-side gate (any write/destructive node → rejected).
// The planner falls back to single-agent generation if the plan can't be coerced.
// Enforcement gate for pixel-ingest client validation. When OFF (default),
// batches for unknown client slugs are logged (pixel_unknown_client) but
// accepted, so a managed site whose workspace isn't provisioned yet keeps
// flowing. Flip ON only once every data-client slug deployed in the field
// has a workspace record.
export function isPixelClientEnforcementEnabled(): boolean {
  return readFlag('NXFLO_PIXEL_CLIENT_ENFORCEMENT', false).enabled
}

export function isNlMultiNodeWorkflowsEnabled(): boolean {
  return readFlag('NXFLO_NL_MULTI_NODE_WORKFLOWS', false).enabled
}

// Lane A retrieval endpoint (POST /api/knowledge/retrieve). OFF by default: the route
// 404s until the flag is on AND NXFLO_KNOWLEDGE_API_KEYS carries at least one key.
export function isKnowledgeEndpointEnabled(): boolean {
  return readFlag('NXFLO_KNOWLEDGE_ENDPOINT', false).enabled
}

export function getFeatureFlagSnapshot(): Record<string, FlagValue> {
  return {
    workflowPolicyEnforcement: readFlag('NXFLO_WORKFLOW_POLICY_ENFORCEMENT', true),
    workflowWorkspaceWriteConfirmation: readFlag('NXFLO_WORKFLOW_WORKSPACE_WRITE_CONFIRMATION', true),
    oneTimeInviteLinks: readFlag('NXFLO_ONE_TIME_INVITES', true),
    legacyWorkspaceTokenExchange: readFlag('NXFLO_LEGACY_WORKSPACE_TOKEN_EXCHANGE', true),
    routineExternalWrites: readFlag('NXFLO_ROUTINE_EXTERNAL_WRITES', false),
    statefulCoordination: readFlag('NXFLO_STATEFUL_COORDINATION', false),
    feedbackCapture: readFlag('NXFLO_FEEDBACK_CAPTURE', false),
    telemetryPulse: readFlag('NXFLO_TELEMETRY_PULSE', false),
    trajectoryRouting: readFlag('NXFLO_TRAJECTORY_ROUTING', false),
    autoPostmortem: readFlag('NXFLO_AUTO_POSTMORTEM', false),
    nlMultiNodeWorkflows: readFlag('NXFLO_NL_MULTI_NODE_WORKFLOWS', false),
    pixelClientEnforcement: readFlag('NXFLO_PIXEL_CLIENT_ENFORCEMENT', false),
    knowledgeEndpoint: readFlag('NXFLO_KNOWLEDGE_ENDPOINT', false),
  }
}

export interface WorkflowPolicyFlagSnapshot {
  enforcementEnabled: boolean
  workspaceWriteConfirmationRequired: boolean
}

export function getWorkflowPolicyFlagSnapshot(): WorkflowPolicyFlagSnapshot {
  return {
    enforcementEnabled: isWorkflowPolicyEnforcementEnabled(),
    workspaceWriteConfirmationRequired: isWorkflowWorkspaceWriteConfirmationRequired(),
  }
}
