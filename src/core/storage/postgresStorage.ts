// Bun on CI (fresh Linux checkout) drops chained named re-exports through the
// ./postgres/index.js barrel under certain module load orders — both `export *`
// and `export { x } from './postgres/index.js'` fail with "Export named X not
// found", crashing the whole `bun test` run (green locally on macOS, same bun).
// The deterministic fix is to re-export each VALUE straight from its source
// module (one hop, real definitions) rather than through the index barrel.
// Types are compile-time only (erased before runtime), so the `export *` below
// is sufficient for them and is unaffected by the runtime bug.
// Prod is unaffected — the app is statically bundled via `bun build`.
export * from './postgres/index.js'

export {
  isPostgresStorageEnabled, getPostgresPoolStats, checkPostgresHealth,
  withDbClient, withDbSession, normalizeClientKey, getClientsFromDb,
} from './postgres/connection.js'
export {
  upsertMemoryFileInDb, deleteMemoryFileInDb, loadMemoryFileFromDb, listMemoryFilesFromDb,
} from './postgres/memory.js'
export {
  createSessionInDb, appendSessionEntryInDb, listSessionsFromDb, findSessionClientInDb,
  sessionBelongsToClientInDb, deleteSessionFromDb, loadSessionMessagesFromDb,
  loadSessionCostEntriesFromDb, loadSessionCostFromDb,
} from './postgres/sessions.js'
export {
  loadTokenFromDb, saveTokenInDb, deleteTokenFromDb, listIntegrationPlatformsFromDb,
} from './postgres/tokens.js'
export {
  updateMemoryEmbedding, searchMemoryByVector, countUnembeddedMemoryFiles, getUnembeddedMemoryFiles,
  countAllUnembeddedMemoryFiles, getAllUnembeddedMemoryFiles,
} from './postgres/vectors.js'
export {
  logCAPIEvent, getRecentCAPIEvents, getCAPIEventStats,
} from './postgres/capiEvents.js'
export {
  listLandingPageMetrics, logLandingPageView, normalizeLandingPageIdentity,
} from './postgres/landingPages.js'
export {
  normalizeLandingPageVerificationPaths, verifyLandingPageCrmMetrics,
} from './postgres/landingPageVerification.js'
export {
  saveWorkspaceInDb, loadWorkspaceFromDb, listWorkspacesFromDb, findWorkspaceByEmailInDb,
} from './postgres/workspaces.js'
export {
  saveAuthSessionInDb, loadAuthSessionFromDb, listAuthSessionsByFamilyFromDb, listAuthSessionsByClientFromDb,
} from './postgres/authSessions.js'
export {
  saveWorkspaceInviteInDb, consumeWorkspaceInviteFromDb, loadWorkspaceInviteFromDb,
} from './postgres/workspaceInvites.js'
export {
  saveWorkspaceUserInDb, listWorkspaceUsersInDb, findWorkspaceUserByIdInDb, findWorkspaceUsersByEmailInDb,
  patchWorkspaceUserInDb, createWorkspaceSeatInviteInDb, loadWorkspaceSeatInviteInDb, consumeWorkspaceSeatInviteInDb,
} from './postgres/workspaceSeats.js'
export {
  listAuditEvents, logAuditEvent, logAuditEventAsync, sanitizeAuditPayload,
} from './postgres/auditLog.js'
export {
  claimWorkflowNodeAttempt, completeWorkflowNodeAttempt,
} from './postgres/workflowNodeAttempts.js'
export {
  claimMetaAdsWriteRequest, completeMetaAdsWriteRequest, failMetaAdsWriteRequest,
} from './postgres/metaAdsWriteRequests.js'
export {
  monthlyWorkflowCostForClient, recordWorkflowCostEntry,
} from './postgres/workflowCosts.js'
export {
  saveContentInDb, listContentFromDb, getContentFromDb, updateContentMetadataInDb, deleteContentFromDb,
} from './postgres/content.js'
export {
  listContentCalendarFromDb, updateContentCalendarEntry,
} from './postgres/contentCalendar.js'
export {
  saveWebhookInDb, loadWebhooksFromDb, deleteWebhookFromDb,
} from './postgres/webhooks.js'
export {
  logErrorAsync, getRecentErrors,
} from './postgres/errorLog.js'
export {
  LEAD_DISPOSITION_STATUSES, inferDisposition, leadDispositionFromFormPayload, leadDispositionFromPipedrive,
  leadDispositionFromUnknownWebhook, listLeadDispositions, sanitizeLeadDispositionInput,
  sanitizeUnknownWebhookLeadPayload, updateLeadDisposition, upsertLeadDisposition, upsertSanitizedLeadDisposition,
} from './postgres/leadDispositions.js'
export {
  backfillCrmFromLeadDispositions, createCrmActivity, createCrmContact, createCrmDeal,
  getCrmDeal, listCrmActivities, listCrmContacts, listCrmDeals, listCrmOwners, listCrmPipeline,
  mergeCrmContacts, updateCrmContact, updateCrmDeal, upsertCrmFromLeadDisposition,
} from './postgres/crm.js'
export {
  resolveLeadCrmSourceId, verifyLeadCrmMirror,
} from './postgres/crmVerification.js'
