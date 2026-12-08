export type MessageRole = 'user' | 'assistant'

export interface ChatMessage {
  id: string
  role: MessageRole
  text: string
}

export interface StatusLine {
  type: 'tool' | 'agent'
  label: string
}

// Subset of DaemonMessage relevant to the web client
export type DaemonEvent =
  | { type: 'pong' }
  | { type: 'token'; text: string }
  | { type: 'tool_start'; name: string }
  | { type: 'tool_done'; name: string }
  | { type: 'agent_start'; description: string }
  | { type: 'agent_done'; description: string }
  | { type: 'done'; sessionId: string; fullText: string; costUsd?: number }
  | { type: 'error'; message: string }
  | { type: 'session_created'; sessionId: string }
  | { type: 'sessions_list'; sessions: SessionMeta[] }
  | { type: 'session_history'; sessionId: string; messages: Array<{ role: 'user' | 'assistant'; text: string }> }
  | { type: 'team_task_status'; taskId: string; taskName: string; status: string; agentType: string; message?: string }
  | {
      type: 'crm_lead_created'
      lead: {
        id: number
        client: string
        source: string
        sourceId: string
        name?: string
        email?: string
        phone?: string
        company?: string
        landingPage?: string
        createdAt: string
      }
      message: string
    }

export interface SessionMeta {
  id: string
  client: string
  createdAt: string
  lastPrompt?: string
}

export interface WorkspaceStatus {
  onboarded: boolean
  client: string
  displayName: string
  email?: string
  role?: WorkspaceRole
  effectiveRole?: WorkspaceRole
  user?: {
    id: string
    email: string
    displayName?: string
    role: WorkspaceRole
    status: 'active' | 'invited' | 'disabled'
  }
  permissions?: WorkspacePermission[]
  /** Optional capability map from the daemon. Absent field (older daemon) or
   *  false ⇒ the SPA hides the corresponding UI — never crash on missing. */
  features?: { feedback?: boolean }
  /** True when this workspace row has is_superuser=true — unlocks /admin UI. */
  isSuperuser?: boolean
  billing?: WorkspaceBillingStatus
  /** Present when a super-user is acting as another workspace. Drives the
   *  banner + "exit impersonation" control. */
  impersonating?: {
    originalClient: string
    originalDisplayName: string
  }
}

export type WorkspaceRole = 'owner' | 'admin' | 'operator' | 'analyst' | 'billing-only'
export type WorkspacePermission =
  | 'workflow_edit'
  | 'workflow_run'
  | 'integration_connect'
  | 'billing_access'
  | 'invite_issue'
  | 'seat_manage'
  | 'admin_impersonation'
  | 'data_export'
  | 'data_write'

export interface WorkspaceSeat {
  id: string
  email: string
  displayName?: string
  role: WorkspaceRole
  status: 'active' | 'invited' | 'disabled'
  createdAt: string
  updatedAt: string
}

export interface WorkspaceBillingConfigStatus {
  enabled: boolean
  hasSecretKey: boolean
  hasDefaultPrice: boolean
  hasWebhookSecret: boolean
  defaultPriceId?: string
}

export interface WorkspaceBillingStatus {
  configured: WorkspaceBillingConfigStatus
  customerId?: string
  subscriptionId?: string
  priceId?: string
  status: string
  currentPeriodEnd?: string
  cancelAtPeriodEnd: boolean
  updatedAt?: string
}

export interface WorkspaceAdminRecord {
  tokenPreview: string
  client: string
  displayName: string
  role?: WorkspaceRole
  createdAt: string
  active: boolean
  costUsd: number
  billingStatus?: string
  billingCustomerId?: string
  billingSubscriptionId?: string
}

export interface GoogleCalendarAuditSummary {
  at: string
  action: string
  actor?: string
  source?: string
  email?: string
  detail?: string
}

export interface GoogleCalendarAdminRecord {
  client: string
  displayName: string
  active: boolean
  connected: boolean
  hasRefreshToken: boolean
  email?: string
  connectedAt?: string
  updatedAt?: string
  connectLink: string
  lastAudit?: GoogleCalendarAuditSummary
}
