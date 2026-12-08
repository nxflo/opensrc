import { toolRegistry } from '../tools/index.js'
import {
  isRoutineExternalWritesEnabled,
  isWorkflowPolicyEnforcementEnabled,
  isWorkflowWorkspaceWriteConfirmationRequired,
} from '../../shared/config/featureFlags.js'
import type { RunTrigger, Workflow, WorkflowNode, WorkflowNodeRisk } from './types.js'

// v2 (2026-05-29): routines may carry an explicit connector grant that allows
// external_write agent nodes on manual + scheduled triggers, gated by the
// NXFLO_ROUTINE_EXTERNAL_WRITES flag. Destructive stays blocked. See D-031.
export const CURRENT_WORKFLOW_POLICY_VERSION = '2026-05-29.workflow-safety.v2'

export interface WorkflowNodePolicy {
  risk: WorkflowNodeRisk
  manualConfirmationAllowed: boolean
  allowed: boolean
  reason?: string
}

export interface WorkflowPolicyOptions {
  trigger: RunTrigger
  allowWorkspaceWrites?: boolean
  // Set when the run context permits connector writes (flag on + manual/schedule
  // trigger). external_write agent nodes are still additionally required to
  // carry a non-empty connector grant. Never enables destructive nodes.
  allowExternalWrites?: boolean
}

export interface WorkflowPolicyValidation {
  policyVersion: string
  failures: string[]
}

export const DEFAULT_WORKFLOW_AGENT_BUDGET_USD = 0.25
export const MIN_WORKFLOW_AGENT_BUDGET_USD = 0.01
export const MAX_WORKFLOW_AGENT_BUDGET_USD = 25

const READ_SAFE_AGENT_TOOL_MODES = new Set(['none', 'read_only'])

// A routine authorizes connector writes by listing the connector platforms the
// agent may write to. An empty/absent grant means read-only no matter the mode.
export function agentNodeConnectors(node: WorkflowNode): string[] {
  const raw = (node.data as { connectors?: unknown }).connectors
  if (!Array.isArray(raw)) return []
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
}

const TOOL_RISK_OVERRIDES: Record<string, WorkflowNodeRisk> = {
  agent: 'blocked',
  skill: 'blocked',
  adcp_status: 'read',
  adcp_list_sellers: 'read',
  adcp_get_products: 'read',
  adcp_build_media_plan: 'read',
  google_gmail_send_message: 'external_write',
  google_drive_create_file: 'workspace_write',
  google_sheets_write_values: 'workspace_write',
  google_calendar_create_event: 'external_write',
  google_calendar_disconnect: 'destructive',
  google_cloud_schedule_sync: 'external_write',
  save_brand_voice: 'workspace_write',
  save_persona: 'workspace_write',
  save_offer: 'workspace_write',
  save_competitor: 'workspace_write',
  save_ad_performance: 'workspace_write',
  save_campaign: 'workspace_write',
  deploy_tracking: 'workspace_write',
  webhook_send: 'external_write',
  webhook_fire: 'external_write',
  webhook_create: 'workspace_write',
  webhook_delete: 'destructive',
  wordpress_connect: 'workspace_write',
  wordpress_disconnect: 'destructive',
  wordpress_update_page: 'external_write',
  wordpress_purge_cache: 'external_write',
  capi_configure: 'workspace_write',
  capi_send_event: 'external_write',
  capi_test: 'external_write',
  capi_disconnect: 'destructive',
  ga4_configure: 'workspace_write',
  ga4_send_event: 'external_write',
  ga4_test: 'external_write',
  ga4_disconnect: 'destructive',
  gtm_create_tag: 'external_write',
  gtm_create_trigger: 'external_write',
  gtm_create_variable: 'external_write',
  gtm_create_ga4_tag: 'external_write',
  gtm_create_meta_pixel_tag: 'external_write',
  gtm_create_google_ads_conversion_tag: 'external_write',
  gtm_delete_tag: 'destructive',
  gtm_publish: 'external_write',
  meta_ads_create_campaign: 'external_write',
  meta_ads_update_campaign: 'external_write',
  meta_ads_pause_campaign: 'external_write',
}

export function workflowRiskLabel(risk: WorkflowNodeRisk): string {
  return risk.replace(/_/g, ' ')
}

export function getWorkflowToolRisk(toolName: string | undefined): WorkflowNodeRisk {
  if (!toolName) return 'blocked'
  const override = TOOL_RISK_OVERRIDES[toolName]
  if (override) return override
  const tool = toolRegistry.get(toolName)
  if (!tool) return 'blocked'
  try {
    return tool.isReadOnly({}) ? 'read' : 'workspace_write'
  } catch {
    return 'workspace_write'
  }
}

export function getWorkflowNodeRisk(node: WorkflowNode): WorkflowNodeRisk {
  if (node.type === 'tool') {
    const tool = (node.data as { tool?: unknown }).tool
    return getWorkflowToolRisk(typeof tool === 'string' ? tool : undefined)
  }
  if (node.type === 'agent_call') {
    const toolMode = (node.data as { toolMode?: unknown }).toolMode
    if (typeof toolMode !== 'string') return 'blocked'
    if (READ_SAFE_AGENT_TOOL_MODES.has(toolMode)) return 'read'
    if (toolMode === 'workspace_write') return 'workspace_write'
    if (toolMode === 'external_write') return 'external_write'
    return 'blocked'
  }
  return 'read'
}

export function workflowAgentBudgetCeilingUsd(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return null
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return null
  if (parsed < MIN_WORKFLOW_AGENT_BUDGET_USD || parsed > MAX_WORKFLOW_AGENT_BUDGET_USD) return null
  return Math.round(parsed * 100) / 100
}

function workflowAgentBudgetPolicyReason(node: WorkflowNode, trigger: RunTrigger): string | undefined {
  if (node.type !== 'agent_call') return undefined
  if (trigger === 'manual') return undefined
  const budget = workflowAgentBudgetCeilingUsd((node.data as { budgetCeilingUsd?: unknown }).budgetCeilingUsd)
  if (budget !== null) return undefined
  return `Scheduled and webhook agent nodes require budgetCeilingUsd between $${MIN_WORKFLOW_AGENT_BUDGET_USD.toFixed(2)} and $${MAX_WORKFLOW_AGENT_BUDGET_USD.toFixed(2)}.`
}

export function policyReasonForRisk(risk: WorkflowNodeRisk): string | undefined {
  if (risk === 'read') return undefined
  if (risk === 'workspace_write') {
    return 'Workspace-write nodes only run from a manual test after explicit confirmation.'
  }
  if (risk === 'external_write') {
    return 'External-write requires this routine to authorize specific connectors (Permissions tab) and the routine-writes feature to be enabled.'
  }
  if (risk === 'destructive') {
    return 'Destructive nodes are blocked in workflows.'
  }
  return 'This node is blocked in workflows.'
}

export function evaluateWorkflowNodePolicy(node: WorkflowNode, opts: WorkflowPolicyOptions): WorkflowNodePolicy {
  const risk = getWorkflowNodeRisk(node)
  const manualConfirmationAllowed = risk === 'workspace_write'
  if (!isWorkflowPolicyEnforcementEnabled()) return { risk, manualConfirmationAllowed, allowed: true }
  const budgetReason = workflowAgentBudgetPolicyReason(node, opts.trigger)
  if (budgetReason) {
    return {
      risk,
      manualConfirmationAllowed: false,
      allowed: false,
      reason: budgetReason,
    }
  }
  if (risk === 'read') return { risk, manualConfirmationAllowed: false, allowed: true }

  // External writes from a routine: allowed only when the flag is on, the run
  // context permits external writes (manual/schedule), AND the agent node
  // carries an explicit connector grant. The runner scopes the agent's tools to
  // exactly those connectors. Destructive never reaches this branch.
  if (risk === 'external_write') {
    const granted =
      isRoutineExternalWritesEnabled() &&
      opts.allowExternalWrites === true &&
      node.type === 'agent_call' &&
      agentNodeConnectors(node).length > 0
    return {
      risk,
      manualConfirmationAllowed: false,
      allowed: granted,
      reason: granted ? undefined : policyReasonForRisk(risk),
    }
  }

  if (risk !== 'workspace_write') {
    return {
      risk,
      manualConfirmationAllowed: false,
      allowed: false,
      reason: policyReasonForRisk(risk),
    }
  }

  const confirmationRequired = isWorkflowWorkspaceWriteConfirmationRequired()
  const allowed = opts.trigger === 'manual' && (!confirmationRequired || opts.allowWorkspaceWrites === true)
  return {
    risk,
    manualConfirmationAllowed,
    allowed,
    reason: allowed ? undefined : policyReasonForRisk(risk),
  }
}

export function validateWorkflowRunPolicy(workflow: Workflow, opts: WorkflowPolicyOptions): string[] {
  const failures: string[] = []
  for (const node of workflow.nodes) {
    const policy = evaluateWorkflowNodePolicy(node, opts)
    if (policy.allowed) continue
    const label = node.type === 'tool'
      ? String((node.data as { tool?: unknown }).tool ?? node.id)
      : node.type
    failures.push(`${label}: ${policy.reason ?? `Risk ${workflowRiskLabel(policy.risk)} is not allowed.`}`)
  }
  return failures
}

function configuredWorkflowTriggers(workflow: Workflow): RunTrigger[] {
  const triggers = new Set<RunTrigger>()
  for (const node of workflow.nodes) {
    if (node.type === 'schedule_trigger') triggers.add('schedule')
    else if (node.type === 'webhook_trigger') triggers.add('webhook')
    else if (node.type === 'manual_trigger') triggers.add('manual')
  }
  return [...triggers]
}

export function validateWorkflowForConfiguredTriggers(workflow: Workflow): WorkflowPolicyValidation {
  const failures: string[] = []
  for (const trigger of configuredWorkflowTriggers(workflow)) {
    const triggerFailures = validateWorkflowRunPolicy(workflow, {
      trigger,
      allowWorkspaceWrites: trigger === 'manual',
      allowExternalWrites: (trigger === 'manual' || trigger === 'schedule') && isRoutineExternalWritesEnabled(),
    })
    for (const failure of triggerFailures) {
      failures.push(`${trigger}: ${failure}`)
    }
  }
  return {
    policyVersion: CURRENT_WORKFLOW_POLICY_VERSION,
    failures,
  }
}
