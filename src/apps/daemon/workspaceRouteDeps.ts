import type { WorkspaceRecord } from '../../core/auth/workspaces.js'
import type { DaemonRouteStepDeps } from './routeSteps.js'

type WorkspaceRouteDeps = Pick<
  DaemonRouteStepDeps,
  'workspaceUtility' | 'workspaceFiles' | 'workspaceSwitcher' | 'workspaceData'
>
type WorkspaceAuthSource = 'bearer' | 'cookie'
type WorkspaceAuthContext = {
  workspace: WorkspaceRecord
  accessToken: string
  source: WorkspaceAuthSource
  impersonation?: {
    originalClient: string
    originalDisplayName: string
  }
}

export interface WorkspaceRouteDepsInput {
  sendJson: WorkspaceRouteDeps['workspaceUtility']['sendJson']
  logEvent: WorkspaceRouteDeps['workspaceData']['logEvent']
  unauthorized: WorkspaceRouteDeps['workspaceUtility']['unauthorized']
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: WorkspaceRouteDeps['workspaceUtility']['requireCookieCsrfIfNeeded']
  createCrmActivity: WorkspaceRouteDeps['workspaceData']['createCrmActivity']
  createCrmContact: WorkspaceRouteDeps['workspaceData']['createCrmContact']
  createCrmDeal: WorkspaceRouteDeps['workspaceData']['createCrmDeal']
  mergeCrmContacts: WorkspaceRouteDeps['workspaceData']['mergeCrmContacts']
  updateCrmContact: WorkspaceRouteDeps['workspaceData']['updateCrmContact']
  isOnboarded: WorkspaceRouteDeps['workspaceUtility']['isOnboarded']
  getBudgetStatus: WorkspaceRouteDeps['workspaceUtility']['getBudgetStatus']
  issueWorkspaceWsTicket: WorkspaceRouteDeps['workspaceUtility']['issueWorkspaceWsTicket']
  workspaceWsTicketTtlMs: number
  normalizeWorkspaceRole: WorkspaceRouteDeps['workspaceUtility']['normalizeWorkspaceRole']
  workspacePermissionsFor: WorkspaceRouteDeps['workspaceUtility']['workspacePermissionsFor']
  getWorkspaceBillingStatus: WorkspaceRouteDeps['workspaceUtility']['getWorkspaceBillingStatus']
  getTool: WorkspaceRouteDeps['workspaceUtility']['getTool']
  requiresServerToolApproval: WorkspaceRouteDeps['workspaceUtility']['requiresServerToolApproval']
  createToolApproval: WorkspaceRouteDeps['workspaceUtility']['createToolApproval']
  saveMemoryFile: WorkspaceRouteDeps['workspaceUtility']['saveMemoryFile']
  memoryCategory: WorkspaceRouteDeps['workspaceUtility']['memoryCategory']
  hashPassword: WorkspaceRouteDeps['workspaceUtility']['hashPassword']
  saveWorkspace: WorkspaceRouteDeps['workspaceUtility']['saveWorkspace']
  syncWorkspaceCredentialSeat: WorkspaceRouteDeps['workspaceUtility']['syncWorkspaceCredentialSeat']
  listWorkspaceSeats: WorkspaceRouteDeps['workspaceUtility']['listWorkspaceSeats']
  issueWorkspaceSeatInvite: WorkspaceRouteDeps['workspaceUtility']['issueWorkspaceSeatInvite']
  updateWorkspaceSeat: WorkspaceRouteDeps['workspaceUtility']['updateWorkspaceSeat']
  synthesizeVoice: WorkspaceRouteDeps['workspaceUtility']['synthesizeVoice']
  publicUrl: WorkspaceRouteDeps['workspaceUtility']['publicUrl']
  upsertFeedback: WorkspaceRouteDeps['workspaceUtility']['upsertFeedback']
  listWorkspaces: WorkspaceRouteDeps['workspaceSwitcher']['listWorkspaces']
  getWorkspaceByClient: WorkspaceRouteDeps['workspaceSwitcher']['getWorkspaceByClient']
  issueWorkspaceSession: WorkspaceRouteDeps['workspaceSwitcher']['issueWorkspaceSession']
  buildSessionAuthHttpResponse: WorkspaceRouteDeps['workspaceSwitcher']['buildSessionAuthHttpResponse']
  findActiveSeatForWorkspace: WorkspaceRouteDeps['workspaceSwitcher']['findActiveSeatForWorkspace']
  withHeaders: WorkspaceRouteDeps['workspaceFiles']['withHeaders']
  fileStore: WorkspaceRouteDeps['workspaceFiles']['store']
  isElevatedSuperuser: WorkspaceRouteDeps['workspaceFiles']['isElevatedSuperuser']
  logFilesAudit: WorkspaceRouteDeps['workspaceFiles']['logAudit']
  deleteContentFromDb: WorkspaceRouteDeps['workspaceData']['deleteContentFromDb']
  deleteSession: WorkspaceRouteDeps['workspaceData']['deleteSession']
  getContentFromDb: WorkspaceRouteDeps['workspaceData']['getContentFromDb']
  isPostgresStorageEnabled: WorkspaceRouteDeps['workspaceData']['isPostgresStorageEnabled']
  listContentCalendarFromDb: WorkspaceRouteDeps['workspaceData']['listContentCalendarFromDb']
  listContentFromDb: WorkspaceRouteDeps['workspaceData']['listContentFromDb']
  listCrmActivities: WorkspaceRouteDeps['workspaceData']['listCrmActivities']
  listCrmContacts: WorkspaceRouteDeps['workspaceData']['listCrmContacts']
  listCrmDeals: WorkspaceRouteDeps['workspaceData']['listCrmDeals']
  listCrmOwners: WorkspaceRouteDeps['workspaceData']['listCrmOwners']
  listCrmPipeline: WorkspaceRouteDeps['workspaceData']['listCrmPipeline']
  listLandingPageMetrics: WorkspaceRouteDeps['workspaceData']['listLandingPageMetrics']
  listLeadDispositions: WorkspaceRouteDeps['workspaceData']['listLeadDispositions']
  listClientMemoryFiles: WorkspaceRouteDeps['workspaceData']['listClientMemoryFiles']
  sessionBelongsToClient: WorkspaceRouteDeps['workspaceData']['sessionBelongsToClient']
  syncPipedriveLeadDispositions: WorkspaceRouteDeps['workspaceData']['syncPipedriveLeadDispositions']
  backfillCrmFromLeadDispositions: WorkspaceRouteDeps['workspaceData']['backfillCrmFromLeadDispositions']
  updateContentCalendarEntry: WorkspaceRouteDeps['workspaceData']['updateContentCalendarEntry']
  updateContentMetadataInDb: WorkspaceRouteDeps['workspaceData']['updateContentMetadataInDb']
  updateCrmDeal: WorkspaceRouteDeps['workspaceData']['updateCrmDeal']
  getCrmDeal: WorkspaceRouteDeps['workspaceData']['getCrmDeal']
  fireOutboundWebhooksForEvent: WorkspaceRouteDeps['workspaceData']['fireOutboundWebhooksForEvent']
  updateLeadDisposition: WorkspaceRouteDeps['workspaceData']['updateLeadDisposition']
  upsertCrmFromLeadDisposition: WorkspaceRouteDeps['workspaceData']['upsertCrmFromLeadDisposition']
}

export function createWorkspaceRouteDeps(input: WorkspaceRouteDepsInput): WorkspaceRouteDeps {
  const authDeps = {
    sendJson: input.sendJson,
    unauthorized: input.unauthorized,
    getWorkspaceAuthContext: input.getWorkspaceAuthContext,
    requireCookieCsrfIfNeeded: input.requireCookieCsrfIfNeeded,
  }

  return {
    workspaceUtility: {
      ...authDeps,
      isOnboarded: input.isOnboarded,
      getBudgetStatus: input.getBudgetStatus,
      issueWorkspaceWsTicket: input.issueWorkspaceWsTicket,
      workspaceWsTicketTtlMs: input.workspaceWsTicketTtlMs,
      normalizeWorkspaceRole: input.normalizeWorkspaceRole,
      workspacePermissionsFor: input.workspacePermissionsFor,
      getWorkspaceBillingStatus: input.getWorkspaceBillingStatus,
      getTool: input.getTool,
      requiresServerToolApproval: input.requiresServerToolApproval,
      createToolApproval: input.createToolApproval,
      saveMemoryFile: input.saveMemoryFile,
      memoryCategory: input.memoryCategory,
      hashPassword: input.hashPassword,
      saveWorkspace: input.saveWorkspace,
      syncWorkspaceCredentialSeat: input.syncWorkspaceCredentialSeat,
      listWorkspaceSeats: input.listWorkspaceSeats,
      issueWorkspaceSeatInvite: input.issueWorkspaceSeatInvite,
      updateWorkspaceSeat: input.updateWorkspaceSeat,
      synthesizeVoice: input.synthesizeVoice,
      publicUrl: input.publicUrl,
      upsertFeedback: input.upsertFeedback,
    },
    workspaceFiles: {
      ...authDeps,
      withHeaders: input.withHeaders,
      store: input.fileStore,
      isElevatedSuperuser: input.isElevatedSuperuser,
      logAudit: input.logFilesAudit,
    },
    workspaceSwitcher: {
      ...authDeps,
      listWorkspaces: input.listWorkspaces,
      getWorkspaceByClient: input.getWorkspaceByClient,
      issueWorkspaceSession: input.issueWorkspaceSession,
      buildSessionAuthHttpResponse: input.buildSessionAuthHttpResponse,
      findActiveSeatForWorkspace: input.findActiveSeatForWorkspace,
    },
    workspaceData: {
      ...authDeps,
      logEvent: input.logEvent,
      createCrmActivity: input.createCrmActivity,
      createCrmContact: input.createCrmContact,
      createCrmDeal: input.createCrmDeal,
      mergeCrmContacts: input.mergeCrmContacts,
      updateCrmContact: input.updateCrmContact,
      deleteContentFromDb: input.deleteContentFromDb,
      deleteSession: input.deleteSession,
      getContentFromDb: input.getContentFromDb,
      isPostgresStorageEnabled: input.isPostgresStorageEnabled,
      listContentCalendarFromDb: input.listContentCalendarFromDb,
      listContentFromDb: input.listContentFromDb,
      listCrmActivities: input.listCrmActivities,
      listCrmContacts: input.listCrmContacts,
      listCrmDeals: input.listCrmDeals,
      listCrmOwners: input.listCrmOwners,
      listCrmPipeline: input.listCrmPipeline,
      listLandingPageMetrics: input.listLandingPageMetrics,
      listLeadDispositions: input.listLeadDispositions,
      listClientMemoryFiles: input.listClientMemoryFiles,
      sessionBelongsToClient: input.sessionBelongsToClient,
      syncPipedriveLeadDispositions: input.syncPipedriveLeadDispositions,
      backfillCrmFromLeadDispositions: input.backfillCrmFromLeadDispositions,
      updateContentCalendarEntry: input.updateContentCalendarEntry,
      updateContentMetadataInDb: input.updateContentMetadataInDb,
      updateCrmDeal: input.updateCrmDeal,
      getCrmDeal: input.getCrmDeal,
      fireOutboundWebhooksForEvent: input.fireOutboundWebhooksForEvent,
      updateLeadDisposition: input.updateLeadDisposition,
      upsertCrmFromLeadDisposition: input.upsertCrmFromLeadDisposition,
    },
  }
}
