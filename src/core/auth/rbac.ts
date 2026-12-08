export const WORKSPACE_ROLES = ['owner', 'admin', 'operator', 'analyst', 'billing-only'] as const
export type WorkspaceRole = typeof WORKSPACE_ROLES[number]

export const WORKSPACE_PERMISSIONS = [
  'workflow_edit',
  'workflow_run',
  'integration_connect',
  'billing_access',
  'invite_issue',
  'seat_manage',
  'admin_impersonation',
  'data_export',
  'data_write',
] as const
export type WorkspacePermission = typeof WORKSPACE_PERMISSIONS[number]

type WorkspacePrincipal = {
  role?: string | null
  isSuperuser?: boolean
}

const CUSTOMER_ROLE_PERMISSIONS: Record<WorkspaceRole, readonly WorkspacePermission[]> = {
  owner: ['workflow_edit', 'workflow_run', 'integration_connect', 'billing_access', 'invite_issue', 'seat_manage', 'data_export', 'data_write'],
  admin: ['workflow_edit', 'workflow_run', 'integration_connect', 'billing_access', 'invite_issue', 'seat_manage', 'data_export', 'data_write'],
  operator: ['workflow_edit', 'workflow_run', 'integration_connect', 'data_export', 'data_write'],
  analyst: ['data_export'],
  'billing-only': ['billing_access'],
}

// isSuperuser is a workspace-scoped flag, but admin powers must not flow to
// every seat in that workspace. Only owner/admin seats elevate.
const ELEVATED_SUPERUSER_ROLES = new Set<WorkspaceRole>(['owner', 'admin'])

export function isWorkspaceRole(value: unknown): value is WorkspaceRole {
  return typeof value === 'string' && (WORKSPACE_ROLES as readonly string[]).includes(value)
}

export function normalizeWorkspaceRole(value: unknown): WorkspaceRole {
  return isWorkspaceRole(value) ? value : 'owner'
}

export function workspacePermissionsForRole(role: WorkspaceRole): WorkspacePermission[] {
  return [...CUSTOMER_ROLE_PERMISSIONS[role]]
}

export function principalIsElevatedSuperuser(principal: WorkspacePrincipal): boolean {
  if (principal.isSuperuser !== true) return false
  return ELEVATED_SUPERUSER_ROLES.has(normalizeWorkspaceRole(principal.role))
}

export function workspacePermissionsFor(principal: WorkspacePrincipal): WorkspacePermission[] {
  const role = normalizeWorkspaceRole(principal.role)
  const permissions = new Set<WorkspacePermission>(workspacePermissionsForRole(role))
  if (principalIsElevatedSuperuser(principal)) {
    permissions.add('admin_impersonation')
  }
  return [...permissions]
}

export function hasWorkspacePermission(principal: WorkspacePrincipal, permission: WorkspacePermission): boolean {
  return workspacePermissionsFor(principal).includes(permission)
}

// ── Tool → permission map ─────────────────────────────────────────────────────
// Pre-tool-call RBAC gate. Maps a tool name to the workspace permission required
// to dispatch it from an authenticated client turn. Tools NOT in this map require
// no permission (the default-permissive baseline). The gate is skipped entirely
// when the agent runs from a non-user origin (scheduled workflows, dream cycle,
// internal CLI) — those run as the workspace, not a seated user.
//
// Starts conservative: gate the write-class tools customers can reach today
// through chat. Read tools, status checks, and the discipline primitives
// (ground_claim, request_clarification) are unmapped → permitted for all roles.
//
// To tighten: add tools here as they become reachable through chat. To loosen:
// remove a mapping. The registry is the single source of truth — runner.ts and
// agentRunner.ts both consult it via permissionRequiredForTool().
const TOOL_PERMISSION_MAP: Record<string, WorkspacePermission> = {
  // CRM mutations — customer data writes
  crm_save_contact: 'data_write',
  crm_save_lead: 'data_write',
  crm_update_deal: 'data_write',
  crm_move_stage: 'data_write',
  crm_merge_contacts: 'data_write',
  crm_save_note: 'data_write',
  crm_assign_owner: 'data_write',

  // Memory writes — brand voice / personas / offers persisted to workspace
  save_brand_voice: 'data_write',
  save_persona: 'data_write',
  save_offer: 'data_write',
  save_to_library: 'data_write',

  // External-system writes — already oracle-gated, but RBAC adds a second
  // layer so a billing-only seat cannot dispatch a write even if the oracle
  // gate is somehow bypassed.
  meta_ads_create_campaign: 'data_write',
  meta_ads_update_campaign: 'data_write',
  meta_ads_pause_campaign: 'data_write',
  google_gmail_send_message: 'data_write',
  gtm_create_tag: 'data_write',
  gtm_create_trigger: 'data_write',
  gtm_create_variable: 'data_write',
  gtm_publish: 'data_write',
  capi_send_event: 'data_write',

  // Integration connection — only roles with integration_connect can connect
  // a new ad platform / Google Workspace from chat.
  google_apps_connect: 'integration_connect',
  meta_ads_connect: 'integration_connect',

  // Workflow controls
  workflow_create: 'workflow_edit',
  workflow_update: 'workflow_edit',
  workflow_delete: 'workflow_edit',
  workflow_run: 'workflow_run',

  // Cloud ops — production infra mutations. RBAC layer is data_write; the
  // superuser layer below blocks customer workspaces entirely.
  cloud_run_set_traffic: 'data_write',
}

export function permissionRequiredForTool(toolName: string): WorkspacePermission | null {
  return TOOL_PERMISSION_MAP[toolName] ?? null
}

// ── Superuser-only tools ──────────────────────────────────────────────────────
// Tools that touch production infrastructure (Cloud Run revisions, Cloud SQL).
// Even an owner of a *customer* workspace cannot reach these — only an
// elevated superuser (NXFLO operator) passes. The runner checks this
// alongside the permission map and rejects with a clear error if missing.
export const SUPERUSER_ONLY_TOOLS: ReadonlySet<string> = new Set([
  'cloud_run_list_revisions',
  'cloud_run_set_traffic',
  'cloud_sql_query',
])

export function toolRequiresSuperuser(toolName: string): boolean {
  return SUPERUSER_ONLY_TOOLS.has(toolName)
}
