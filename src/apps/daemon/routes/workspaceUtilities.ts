import type { WorkspaceRecord, WidgetConfig } from '../../../core/auth/workspaces.js'
import { WIDGET_BOOKING_DAYS_DEFAULT, effectiveBookingWindows, sanitizeWidgetConfig } from '../../../core/auth/workspaces.js'
import { isWorkspaceRole } from '../../../core/auth/rbac.js'
import type { WorkspaceRole } from '../../../core/auth/rbac.js'
import type {
  WorkspaceSeatInviteIssue,
  WorkspaceUserRecord,
} from '../../../core/auth/seats.js'
import type {
  NarrateOptions,
  SynthesizeAudioResult,
} from '../../../core/integrations/elevenlabs.js'
import type { MemoryCategory } from '../../../core/memory/taxonomy.js'
import { skillRegistry } from '../../../core/tools/index.js'
import { loadConnectedConnectors } from '../../../core/integrations/manifest.js'
import { isFeedbackCaptureEnabled, isRoutineExternalWritesEnabled } from '../../../shared/config/featureFlags.js'
import type { UpsertFeedbackInput, UpsertFeedbackResult } from '../../../core/storage/postgres/feedback.js'

type JsonResponse = (data: unknown, status?: number) => Response
type WorkspaceAuthSource = 'bearer' | 'cookie'
type CsrfResult = { ok: true } | { ok: false; status: number; error: string }
type ToolParseResult =
  | { success: true; data: Record<string, unknown> }
  | { success: false }

interface WorkspaceAuthContext {
  workspace: WorkspaceRecord
  accessToken: string
  source: WorkspaceAuthSource
  impersonation?: {
    originalClient: string
    originalDisplayName: string
  }
  user?: {
    id: string
    email: string
    displayName?: string
    role: WorkspaceRole
    status: WorkspaceUserRecord['status']
  }
  effectiveRole?: WorkspaceRole
}

interface ApprovableTool {
  inputSchema: {
    safeParse: (input: Record<string, unknown>) => ToolParseResult
  }
}

interface WorkspaceUtilitiesRouteDeps {
  sendJson: JsonResponse
  unauthorized: () => Response
  getWorkspaceAuthContext: (req: Request) => Promise<WorkspaceAuthContext | null>
  requireCookieCsrfIfNeeded: (req: Request, source: WorkspaceAuthSource) => CsrfResult
  isOnboarded: (client: string) => Promise<boolean>
  getBudgetStatus: (client: string) => Promise<unknown>
  issueWorkspaceWsTicket: (accessToken: string) => Promise<{ ticket: string } | null>
  workspaceWsTicketTtlMs: number
  normalizeWorkspaceRole: (role: WorkspaceRecord['role']) => unknown
  workspacePermissionsFor: (workspace: WorkspaceRecord) => readonly string[]
  getWorkspaceBillingStatus: (workspace: WorkspaceRecord) => unknown
  getTool: (toolName: string) => ApprovableTool | undefined
  requiresServerToolApproval: (toolName: string, input?: Record<string, unknown>) => boolean
  createToolApproval: (
    client: string,
    toolName: string,
    input: Record<string, unknown>,
    display?: string,
  ) => { approvalId: string; expiresAt: string; ttlMs: number }
  saveMemoryFile: (client: string, name: string, content: string, type: MemoryCategory) => Promise<void>
  memoryCategory: {
    brand: MemoryCategory
    audience: MemoryCategory
    reference: MemoryCategory
  }
  hashPassword: (password: string) => Promise<string>
  saveWorkspace: (workspace: WorkspaceRecord) => Promise<void>
  syncWorkspaceCredentialSeat: (
    workspace: WorkspaceRecord,
    currentUser?: Pick<WorkspaceUserRecord, 'id'>,
  ) => Promise<WorkspaceUserRecord | null>
  listWorkspaceSeats: (workspace: WorkspaceRecord) => Promise<WorkspaceUserRecord[]>
  issueWorkspaceSeatInvite: (
    workspace: WorkspaceRecord,
    input: { email: string; role: WorkspaceRole; displayName?: string },
  ) => Promise<WorkspaceSeatInviteIssue>
  updateWorkspaceSeat: (
    id: string,
    patch: Partial<Pick<WorkspaceUserRecord, 'displayName' | 'role' | 'status'>>,
  ) => Promise<WorkspaceUserRecord | null>
  synthesizeVoice: (input: NarrateOptions) => Promise<SynthesizeAudioResult>
  publicUrl: string
  upsertFeedback: (client: string, input: UpsertFeedbackInput) => Promise<UpsertFeedbackResult>
}

interface OnboardingBody {
  brandName?: string
  industry?: string
  audience?: string
  voice?: string
  voiceNotes?: string
  goals?: string[]
  competitors?: string
}

const WORKSPACE_UTILITY_ROUTES = new Set([
  '/api/workspace/status',
  '/api/workspace/budget',
  '/api/workspace/ws-ticket',
  '/api/tool-approvals',
  '/api/voice/narrate',
  '/api/workspace/onboard',
  '/api/workspace/credentials',
  '/api/workspace/seats',
  '/api/workspace/connectors',
  '/api/workspace/feedback',
  '/api/skills',
  '/api/widget/config',
])

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const VOICE_TEXT_LIMIT = 4_000
const WORKSPACE_SEAT_ITEM_ROUTE = /^\/api\/workspace\/seats\/([^/]+)$/

export function isWorkspaceUtilityRoute(pathname: string): boolean {
  return WORKSPACE_UTILITY_ROUTES.has(pathname) || WORKSPACE_SEAT_ITEM_ROUTE.test(pathname)
}

export async function handleWorkspaceUtilityRoute(
  pathname: string,
  req: Request,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<Response | null> {
  if (!isWorkspaceUtilityRoute(pathname)) return null

  const auth = await deps.getWorkspaceAuthContext(req)
  if (!auth) return deps.unauthorized()

  if (pathname === '/api/workspace/status' && req.method === 'GET') {
    return handleWorkspaceStatus(auth, deps)
  }

  if (pathname === '/api/workspace/budget' && req.method === 'GET') {
    return handleWorkspaceBudget(auth, deps)
  }

  if (pathname === '/api/workspace/ws-ticket' && req.method === 'GET') {
    return handleWorkspaceWsTicket(req, auth, deps)
  }

  if (pathname === '/api/skills' && req.method === 'GET') {
    return handleSkillsList(deps)
  }

  if (pathname === '/api/workspace/connectors' && req.method === 'GET') {
    return handleConnectorsList(auth, deps)
  }

  if (pathname === '/api/tool-approvals' && req.method === 'POST') {
    return handleToolApproval(req, auth, deps)
  }

  if (pathname === '/api/voice/narrate' && req.method === 'POST') {
    return handleVoiceNarrate(req, auth, deps)
  }

  if (pathname === '/api/workspace/feedback' && req.method === 'POST') {
    return handleFeedback(req, auth, deps)
  }

  if (pathname === '/api/workspace/onboard' && req.method === 'POST') {
    return handleWorkspaceOnboard(req, auth, deps)
  }

  if (pathname === '/api/workspace/credentials' && req.method === 'POST') {
    return handleWorkspaceCredentials(req, auth, deps)
  }

  if (pathname === '/api/workspace/seats' && req.method === 'GET') {
    return handleListSeats(auth, deps)
  }

  if (pathname === '/api/workspace/seats' && req.method === 'POST') {
    return handleInviteSeat(req, auth, deps)
  }

  if (pathname === '/api/widget/config' && req.method === 'GET') {
    return handleWidgetConfigGet(auth, deps)
  }

  if (pathname === '/api/widget/config' && req.method === 'PUT') {
    return handleWidgetConfigPut(req, auth, deps)
  }

  const seatItemMatch = pathname.match(WORKSPACE_SEAT_ITEM_ROUTE)
  if (seatItemMatch && req.method === 'PATCH') {
    return handlePatchSeat(req, auth, deps, seatItemMatch[1])
  }

  return null
}

async function handleWorkspaceStatus(
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<Response> {
  const onboarded = await deps.isOnboarded(auth.workspace.client)
  return deps.sendJson({
    onboarded,
    client: auth.workspace.client,
    displayName: auth.workspace.displayName,
    email: auth.workspace.email,
    // Optional capability map — the SPA hides UI for absent/false features, so
    // an older daemon (no field) degrades to hidden, never to a crash.
    features: { feedback: isFeedbackCaptureEnabled() },
    role: deps.normalizeWorkspaceRole(auth.workspace.role),
    permissions: deps.workspacePermissionsFor(auth.workspace),
    user: auth.user,
    effectiveRole: auth.effectiveRole ?? deps.normalizeWorkspaceRole(auth.workspace.role),
    isSuperuser: auth.workspace.isSuperuser === true,
    billing: deps.getWorkspaceBillingStatus(auth.workspace),
    ...(auth.impersonation
      ? { impersonating: {
          originalClient: auth.impersonation.originalClient,
          originalDisplayName: auth.impersonation.originalDisplayName,
        } }
      : {}),
  })
}

async function handleListSeats(
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<Response> {
  const forbidden = requireSeatManagement(auth, deps)
  if (forbidden) return forbidden
  const seats = await deps.listWorkspaceSeats(auth.workspace)
  return deps.sendJson({ seats: seats.map(publicSeat) })
}

async function handleInviteSeat(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<Response> {
  const forbidden = requireSeatManagement(auth, deps)
  if (forbidden) return forbidden
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readJsonObject<{ email?: string; role?: unknown; displayName?: string }>(req)
  if (!body) return deps.sendJson({ error: 'Invalid request' }, 400)

  const email = body.email?.trim().toLowerCase() ?? ''
  if (!EMAIL_RE.test(email)) return deps.sendJson({ error: 'Valid email required' }, 400)
  if (!isWorkspaceRole(body.role)) return deps.sendJson({ error: 'Valid role required' }, 400)

  const seats = await deps.listWorkspaceSeats(auth.workspace)
  const duplicate = seats.find(seat => seat.email === email)
  if (duplicate) return deps.sendJson({ error: 'Seat already exists for that email' }, 409)

  const invite = await deps.issueWorkspaceSeatInvite(auth.workspace, {
    email,
    role: body.role,
    displayName: body.displayName,
  })
  return deps.sendJson({
    seat: publicSeat(invite.user),
    inviteUrl: new URL(invite.inviteUrlPath, deps.publicUrl).toString(),
    expiresAt: invite.expiresAt,
  }, 201)
}

async function handlePatchSeat(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
  seatId: string,
): Promise<Response> {
  const forbidden = requireSeatManagement(auth, deps)
  if (forbidden) return forbidden
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const seats = await deps.listWorkspaceSeats(auth.workspace)
  const target = seats.find(seat => seat.id === seatId)
  if (!target) return deps.sendJson({ error: 'Seat not found' }, 404)

  const body = await readJsonObject<{ role?: unknown; status?: unknown; displayName?: unknown }>(req)
  if (!body) return deps.sendJson({ error: 'Invalid request' }, 400)

  const patch: Partial<Pick<WorkspaceUserRecord, 'displayName' | 'role' | 'status'>> = {}
  if (body.role !== undefined) {
    if (!isWorkspaceRole(body.role)) return deps.sendJson({ error: 'Valid role required' }, 400)
    patch.role = body.role
  }
  if (body.status !== undefined) {
    if (body.status !== 'active' && body.status !== 'invited' && body.status !== 'disabled') {
      return deps.sendJson({ error: 'Valid status required' }, 400)
    }
    if (body.status === 'disabled' && target.id === auth.user?.id) {
      return deps.sendJson({ error: 'You cannot disable your own seat.' }, 400)
    }
    patch.status = body.status
  }
  if (typeof body.displayName === 'string') patch.displayName = body.displayName

  const updated = await deps.updateWorkspaceSeat(seatId, patch)
  if (!updated || updated.workspaceToken !== auth.workspace.token) {
    return deps.sendJson({ error: 'Seat not found' }, 404)
  }
  return deps.sendJson({ seat: publicSeat(updated) })
}

async function handleWorkspaceBudget(
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<Response> {
  const status = await deps.getBudgetStatus(auth.workspace.client)
  return deps.sendJson(status)
}

// Catalog of runnable skills for the chat `/` palette + Functions tab.
// Read-only; exposes only display metadata (no skill internals / prompts).
function handleSkillsList(deps: WorkspaceUtilitiesRouteDeps): Response {
  const skills = skillRegistry
    .list()
    .map(s => ({
      id: s.name,
      description: s.description,
      whenToUse: s.whenToUse,
      provenance: s.provenance ?? 'builtin',
    }))
    .sort((a, b) => a.id.localeCompare(b.id))
  return deps.sendJson({ skills })
}

// Connected integrations for the Routines editor "Connectors" tab. Read-only
// display metadata only -- never returns tokens or credential records.
async function handleConnectorsList(
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<Response> {
  const connectors = await loadConnectedConnectors(auth.workspace.client)
  return deps.sendJson({ connectors, externalWritesEnabled: isRoutineExternalWritesEnabled() })
}

async function handleWorkspaceWsTicket(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const ticket = await deps.issueWorkspaceWsTicket(auth.accessToken)
  if (!ticket) return deps.unauthorized()
  return deps.sendJson({
    ticket: ticket.ticket,
    expiresInMs: deps.workspaceWsTicketTtlMs,
  })
}

async function handleToolApproval(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readJsonObject<{ tool?: unknown; input?: unknown; display?: unknown }>(req)
  if (!body) return deps.sendJson({ error: 'Invalid request' }, 400)

  const toolName = typeof body.tool === 'string' ? body.tool.trim() : ''
  if (!toolName) return deps.sendJson({ error: 'tool is required' }, 400)

  const input = toToolInput(body.input)
  const display = typeof body.display === 'string' ? body.display.slice(0, 1_000) : undefined
  const tool = deps.getTool(toolName)
  if (!tool) return deps.sendJson({ error: `Unknown tool: ${toolName}` }, 400)

  const parsed = tool.inputSchema.safeParse(input)
  if (!parsed.success) return deps.sendJson({ error: 'Invalid tool input.' }, 400)
  if (!deps.requiresServerToolApproval(toolName, parsed.data)) return deps.sendJson({ required: false })

  const approval = deps.createToolApproval(auth.workspace.client, toolName, parsed.data, display)
  return deps.sendJson({ required: true, ...approval })
}

async function handleVoiceNarrate(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readJsonObject<{
    confirm?: unknown
    text?: unknown
    voice?: unknown
    voiceId?: unknown
    model?: unknown
    modelId?: unknown
    stability?: unknown
    similarityBoost?: unknown
    style?: unknown
  }>(req)
  if (!body) return deps.sendJson({ error: 'Invalid request' }, 400)
  if (body.confirm !== true) return deps.sendJson({ error: 'confirm: true is required for voice generation.' }, 400)

  const text = typeof body.text === 'string' ? body.text.trim() : ''
  if (!text) return deps.sendJson({ error: 'Text is required.' }, 400)
  if (text.length > VOICE_TEXT_LIMIT) {
    return deps.sendJson({ error: `Text must be ${VOICE_TEXT_LIMIT} characters or less.` }, 400)
  }

  const voiceId = optionalShortString(body.voiceId ?? body.voice, 200)
  const modelId = optionalShortString(body.modelId ?? body.model, 120)
  const stability = optionalUnitNumber(body.stability)
  const similarityBoost = optionalUnitNumber(body.similarityBoost)
  const style = optionalUnitNumber(body.style)
  if (stability === null || similarityBoost === null || style === null) {
    return deps.sendJson({ error: 'Voice settings must be numbers between 0 and 1.' }, 400)
  }

  try {
    const result = await deps.synthesizeVoice({
      text,
      voiceId,
      modelId,
      stability,
      similarityBoost,
      style,
    })
    return new Response(new Uint8Array(result.audio), {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
        'Content-Length': String(result.sizeBytes),
        'Content-Type': result.contentType,
        'X-NXFLO-Voice-Characters': String(text.length),
        'X-NXFLO-Voice-Id': result.voiceId,
        'X-NXFLO-Voice-Model': result.modelId,
      },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : ''
    if (message.includes('ELEVENLABS_API_KEY')) {
      return deps.sendJson({ error: 'Voice generation is not configured.' }, 503)
    }
    return deps.sendJson({ error: 'Voice generation failed.' }, 502)
  }
}

// Thumbs up/down on an assistant message. Idempotent per (session, message
// index) — re-voting updates the row. 404s when the capture flag is off so the
// surface is invisible unless explicitly enabled.
async function handleFeedback(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<Response> {
  if (!isFeedbackCaptureEnabled()) return deps.sendJson({ error: 'Not found' }, 404)

  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readJsonObject<{
    sessionId?: unknown
    messageIndex?: unknown
    rating?: unknown
    comment?: unknown
  }>(req)
  if (!body) return deps.sendJson({ error: 'Invalid request' }, 400)

  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim().slice(0, 200) : ''
  if (!sessionId) return deps.sendJson({ error: 'sessionId is required.' }, 400)

  const messageIndex = body.messageIndex
  if (typeof messageIndex !== 'number' || !Number.isInteger(messageIndex) || messageIndex < 0 || messageIndex > 100_000) {
    return deps.sendJson({ error: 'messageIndex must be a non-negative integer.' }, 400)
  }

  if (body.rating !== 1 && body.rating !== -1) {
    return deps.sendJson({ error: 'rating must be 1 or -1.' }, 400)
  }

  const comment = typeof body.comment === 'string' ? body.comment.slice(0, 2000) : undefined

  const result = await deps.upsertFeedback(auth.workspace.client, {
    sessionId,
    messageIndex,
    rating: body.rating,
    comment,
  })
  return deps.sendJson({ ok: true, inserted: result.inserted })
}

async function handleWorkspaceOnboard(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readJsonObject<OnboardingBody>(req)
  if (!body) return deps.sendJson({ error: 'Invalid request' }, 400)

  await saveOnboardingMemory(auth.workspace.client, body, deps)
  return deps.sendJson({ ok: true })
}

async function handleWorkspaceCredentials(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)

  const body = await readJsonObject<{ email?: string; password?: string }>(req)
  if (!body) return deps.sendJson({ error: 'Invalid request' }, 400)

  const email = body.email?.trim().toLowerCase() ?? ''
  const password = body.password ?? ''
  if (!EMAIL_RE.test(email)) return deps.sendJson({ error: 'Valid email required' }, 400)
  if (password.length < 12) {
    return deps.sendJson({ error: 'Password must be at least 12 characters.' }, 400)
  }

  const updatedWorkspace: WorkspaceRecord = {
    ...auth.workspace,
    email,
    passwordHash: await deps.hashPassword(password),
  }
  await deps.saveWorkspace(updatedWorkspace)
  await deps.syncWorkspaceCredentialSeat(updatedWorkspace, auth.user)

  return deps.sendJson({
    ok: true,
    email,
    client: updatedWorkspace.client,
    displayName: updatedWorkspace.displayName,
  })
}

function escapeWidgetAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function buildWidgetEmbedSnippet(publicUrl: string, client: string, config: WidgetConfig): string {
  const attrs = [
    `data-client="${client}"`,
    config.primaryColor ? `data-primary-color="${config.primaryColor}"` : '',
    config.title ? `data-title="${escapeWidgetAttr(config.title)}"` : '',
    config.greeting ? `data-greeting="${escapeWidgetAttr(config.greeting)}"` : '',
    // Booking flags flow to the client; the server resolves the SAME window set it
    // validates against (effectiveBookingWindows). dropoffLocation/instructions/
    // notifyEmail stay server-side only.
    ...(config.booking?.enabled
      ? [
          'data-booking="true"',
          `data-booking-windows="${escapeWidgetAttr(effectiveBookingWindows(config.booking).join('|'))}"`,
          `data-booking-days="${config.booking.days ?? WIDGET_BOOKING_DAYS_DEFAULT}"`,
          config.booking.dropoffLocation ? `data-booking-location="${escapeWidgetAttr(config.booking.dropoffLocation)}"` : '',
        ]
      : []),
  ]
    .filter(Boolean)
    .join(' ')
  return `<script src="${escapeWidgetAttr(publicUrl)}/nxflo-widget.js" ${attrs} defer></script>`
}

function canManageWidget(auth: WorkspaceAuthContext, deps: WorkspaceUtilitiesRouteDeps): boolean {
  return deps.workspacePermissionsFor(auth.workspace).includes('integration_connect')
}

function widgetConfigPayload(workspace: WorkspaceRecord, deps: WorkspaceUtilitiesRouteDeps) {
  const config: WidgetConfig = workspace.widget ?? { enabled: false }
  return {
    config,
    client: workspace.client,
    embedSnippet: buildWidgetEmbedSnippet(deps.publicUrl, workspace.client, config),
  }
}

async function handleWidgetConfigGet(
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<Response> {
  if (!canManageWidget(auth, deps)) {
    return deps.sendJson({ error: 'You do not have permission to manage the widget.' }, 403)
  }
  return deps.sendJson(widgetConfigPayload(auth.workspace, deps))
}

async function handleWidgetConfigPut(
  req: Request,
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<Response> {
  const csrf = deps.requireCookieCsrfIfNeeded(req, auth.source)
  if (!csrf.ok) return deps.sendJson({ error: csrf.error }, csrf.status)
  if (!canManageWidget(auth, deps)) {
    return deps.sendJson({ error: 'You do not have permission to manage the widget.' }, 403)
  }
  const body = await readJsonObject<unknown>(req)
  if (!body) return deps.sendJson({ error: 'Invalid request' }, 400)
  const widget = sanitizeWidgetConfig(body)
  const updatedWorkspace: WorkspaceRecord = { ...auth.workspace, widget }
  await deps.saveWorkspace(updatedWorkspace)
  return deps.sendJson({ ok: true, ...widgetConfigPayload(updatedWorkspace, deps) })
}

async function saveOnboardingMemory(
  client: string,
  body: OnboardingBody,
  deps: WorkspaceUtilitiesRouteDeps,
): Promise<void> {
  if (body.brandName || body.industry) {
    await deps.saveMemoryFile(client, 'brand_overview',
      `Brand: ${body.brandName ?? ''}\nIndustry: ${body.industry ?? ''}`, deps.memoryCategory.brand)
  }
  if (body.audience) {
    await deps.saveMemoryFile(client, 'target_audience', body.audience, deps.memoryCategory.audience)
  }
  if (body.voice || body.voiceNotes) {
    await deps.saveMemoryFile(client, 'brand_voice',
      `Tone: ${body.voice ?? ''}\n\n${body.voiceNotes ?? ''}`.trim(), deps.memoryCategory.brand)
  }
  if (body.goals?.length) {
    await deps.saveMemoryFile(client, 'goals_channels',
      `Marketing goals and channels:\n${body.goals.join(', ')}`, deps.memoryCategory.reference)
  }
  if (body.competitors?.trim()) {
    await deps.saveMemoryFile(client, 'competitive_landscape', body.competitors, deps.memoryCategory.reference)
  }
}

async function readJsonObject<T>(req: Request): Promise<T | null> {
  try {
    return await req.json() as T
  } catch {
    return null
  }
}

function toToolInput(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {}
  return input as Record<string, unknown>
}

function optionalShortString(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.slice(0, maxLength)
}

function optionalUnitNumber(value: unknown): number | undefined | null {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  if (value < 0 || value > 1) return null
  return value
}

function requireSeatManagement(
  auth: WorkspaceAuthContext,
  deps: WorkspaceUtilitiesRouteDeps,
): Response | null {
  return deps.workspacePermissionsFor(auth.workspace).includes('seat_manage')
    ? null
    : deps.sendJson({ error: 'Forbidden' }, 403)
}

function publicSeat(user: WorkspaceUserRecord) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    status: user.status,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  }
}
