// Connection, pool, health, and shared utilities
export {
  isPostgresStorageEnabled,
  getPostgresPoolStats,
  checkPostgresHealth,
  withDbClient,
  withDbSession,
  normalizeClientKey,
  getClientsFromDb,
} from './connection.js'
export type {
  PostgresPoolStats,
  PostgresHealthResult,
  DbMemoryFile,
  DbSessionMeta,
  DbCostTotals,
} from './connection.js'

// Memory
export {
  upsertMemoryFileInDb,
  deleteMemoryFileInDb,
  loadMemoryFileFromDb,
  listMemoryFilesFromDb,
} from './memory.js'

// Sessions
export {
  createSessionInDb,
  appendSessionEntryInDb,
  listSessionsFromDb,
  findSessionClientInDb,
  sessionBelongsToClientInDb,
  deleteSessionFromDb,
  loadSessionMessagesFromDb,
  loadSessionCostEntriesFromDb,
  loadSessionCostFromDb,
} from './sessions.js'

// Integration tokens
export {
  loadTokenFromDb,
  saveTokenInDb,
  deleteTokenFromDb,
  listIntegrationPlatformsFromDb,
} from './tokens.js'

// Vector search
export {
  updateMemoryEmbedding,
  searchMemoryByVector,
  countUnembeddedMemoryFiles,
  getUnembeddedMemoryFiles,
} from './vectors.js'

// CAPI event log
export {
  logCAPIEvent,
  getRecentCAPIEvents,
  getCAPIEventStats,
} from './capiEvents.js'
export type { CAPIEventRow, LogCAPIEventParams } from './capiEvents.js'

// Landing page analytics (first-party pageviews joined to CRM/CAPI)
export {
  listLandingPageMetrics,
  logLandingPageView,
  normalizeLandingPageIdentity,
} from './landingPages.js'
export {
  normalizeLandingPageVerificationPaths,
  verifyLandingPageCrmMetrics,
} from './landingPageVerification.js'
export type {
  LandingPageMetric,
  LandingPageMetricsResult,
  LandingPageViewInput,
} from './landingPages.js'
export type {
  LandingPageCrmVerificationOptions,
  LandingPageCrmVerificationResult,
  LandingPageCrmVerificationRow,
} from './landingPageVerification.js'

// Workspaces
export {
  saveWorkspaceInDb,
  loadWorkspaceFromDb,
  listWorkspacesFromDb,
  findWorkspaceByEmailInDb,
} from './workspaces.js'
export type { DbWorkspaceRecord } from './workspaces.js'

// Auth sessions (access/refresh token state)
export {
  saveAuthSessionInDb,
  loadAuthSessionFromDb,
  listAuthSessionsByFamilyFromDb,
  listAuthSessionsByClientFromDb,
} from './authSessions.js'
export type { DbAuthSessionRecord } from './authSessions.js'

// Workspace invites (one-time login bootstrap links)
export {
  saveWorkspaceInviteInDb,
  consumeWorkspaceInviteFromDb,
  loadWorkspaceInviteFromDb,
} from './workspaceInvites.js'
export type { DbWorkspaceInviteRecord } from './workspaceInvites.js'

// Workspace seats and seat invites
export {
  saveWorkspaceUserInDb,
  listWorkspaceUsersInDb,
  findWorkspaceUserByIdInDb,
  findWorkspaceUsersByEmailInDb,
  patchWorkspaceUserInDb,
  createWorkspaceSeatInviteInDb,
  loadWorkspaceSeatInviteInDb,
  consumeWorkspaceSeatInviteInDb,
} from './workspaceSeats.js'
export type {
  DbWorkspaceSeatInviteConsumeResult,
  DbWorkspaceSeatInviteRecord,
  DbWorkspaceSeatStatus,
  DbWorkspaceUserRecord,
} from './workspaceSeats.js'

// Audit log
export {
  listAuditEvents,
  logAuditEvent,
  logAuditEventAsync,
  sanitizeAuditPayload,
} from './auditLog.js'
export type { AuditLogInput, AuditLogRow, ListAuditEventsOptions } from './auditLog.js'

// Workflow node idempotency attempts
export {
  claimWorkflowNodeAttempt,
  completeWorkflowNodeAttempt,
} from './workflowNodeAttempts.js'
export type {
  WorkflowNodeAttemptClaim,
  WorkflowNodeAttemptInput,
  WorkflowNodeAttemptRecord,
  WorkflowNodeAttemptStatus,
} from './workflowNodeAttempts.js'

// Meta Ads write idempotency
export {
  claimMetaAdsWriteRequest,
  completeMetaAdsWriteRequest,
  failMetaAdsWriteRequest,
} from './metaAdsWriteRequests.js'
export type {
  MetaAdsWriteRequestClaim,
  MetaAdsWriteRequestClaimInput,
  MetaAdsWriteRequestStatus,
} from './metaAdsWriteRequests.js'

// Workflow cost ledger
export {
  monthlyWorkflowCostForClient,
  recordWorkflowCostEntry,
} from './workflowCosts.js'
export type { WorkflowCostEntryInput } from './workflowCosts.js'

// Content library
export {
  saveContentInDb,
  listContentFromDb,
  getContentFromDb,
  updateContentMetadataInDb,
  deleteContentFromDb,
} from './content.js'
export type { ContentListItem, ContentFullItem } from './content.js'

// Content calendar (planned social posts)
export {
  listContentCalendarFromDb,
  updateContentCalendarEntry,
} from './contentCalendar.js'
export type {
  ContentCalendarEntry,
  ContentCalendarStatus,
  ContentCalendarUpdate,
} from './contentCalendar.js'

// Webhooks
export {
  saveWebhookInDb,
  loadWebhooksFromDb,
  deleteWebhookFromDb,
} from './webhooks.js'

// Error log (fire-and-forget diagnostics)
export {
  logErrorAsync,
  getRecentErrors,
} from './errorLog.js'
export type { ErrorLogInput, ErrorLogRow } from './errorLog.js'

// Lead disposition table (website/Pipedrive intake)
export {
  LEAD_DISPOSITION_STATUSES,
  inferDisposition,
  leadDispositionFromFormPayload,
  leadDispositionFromPipedrive,
  leadDispositionFromUnknownWebhook,
  listLeadDispositions,
  sanitizeLeadDispositionInput,
  sanitizeUnknownWebhookLeadPayload,
  updateLeadDisposition,
  upsertLeadDisposition,
  upsertSanitizedLeadDisposition,
} from './leadDispositions.js'
export type {
  LeadDispositionInput,
  LeadDispositionRow,
  LeadDispositionStatus,
  SanitizedLeadDispositionInput,
} from './leadDispositions.js'

// CRM foundation (first-party Postgres customer relationship model)
export {
  backfillCrmFromLeadDispositions,
  createCrmActivity,
  createCrmContact,
  createCrmDeal,
  listCrmActivities,
  listCrmContacts,
  listCrmDeals,
  listCrmOwners,
  listCrmPipeline,
  mergeCrmContacts,
  updateCrmContact,
  updateCrmDeal,
  upsertCrmFromLeadDisposition,
} from './crm.js'
export {
  resolveLeadCrmSourceId,
  verifyLeadCrmMirror,
} from './crmVerification.js'
export type {
  CrmActivityRow,
  CrmActivityCreateInput,
  CrmBackfillResult,
  CrmCompanyRow,
  CrmContactCreateInput,
  CrmContactMergeResult,
  CrmContactUpdateInput,
  CrmContactRow,
  CrmDealCreateInput,
  CrmDealRow,
  CrmDealStatus,
  CrmDealUpdateInput,
  CrmDealWithRelations,
  CrmLeadUpsertResult,
  CrmOwnerRow,
  CrmPipelineBoard,
  CrmPipelineRow,
  CrmStageRow,
  CrmStageWithDeals,
} from './crm.js'
export type {
  LeadCrmVerificationDeal,
  LeadCrmVerificationExternalLink,
  LeadCrmVerificationInput,
  LeadCrmVerificationLead,
  LeadCrmVerificationResult,
} from './crmVerification.js'
