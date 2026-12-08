import { randomBytes } from 'crypto'
import { mkdir, readFile, writeFile, readdir } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import { getNxfloHomeDir } from '../../shared/config/paths.js'
import { ensureClientExists } from '../memory/clientMemory.js'
import {
  isPostgresStorageEnabled,
  saveWorkspaceInDb,
  loadWorkspaceFromDb,
  listWorkspacesFromDb,
  findWorkspaceByEmailInDb,
} from '../storage/postgresStorage.js'
import type { DbWorkspaceRecord } from '../storage/postgresStorage.js'
import { normalizeWorkspaceRole, type WorkspaceRole } from './rbac.js'

export interface WorkspaceRecord {
  token: string        // 64 hex chars — invite/exchange credential
  client: string       // maps to ~/.nxflo/clients/<client>/
  displayName: string  // shown in admin panel + UI header
  createdAt: string    // ISO-8601
  active: boolean
  sessionVersion?: number // increment to invalidate all issued auth sessions
  role?: WorkspaceRole
  email?: string       // login email (lowercase, trimmed)
  passwordHash?: string // bcrypt hash via Bun.password
  billing?: WorkspaceBillingRecord
  monthlyBudgetUsd?: number // hard cap on per-month LLM spend for this client; undefined = no cap
  isSuperuser?: boolean // workspaces with this flag unlock the /admin operator interface
  widget?: WidgetConfig // per-tenant website chat-widget settings (opt-in)
}

export interface WorkspaceBillingRecord {
  customerId?: string
  subscriptionId?: string
  priceId?: string
  status?: string
  currentPeriodEnd?: string
  cancelAtPeriodEnd?: boolean
  updatedAt?: string
}

// Per-tenant config for the embeddable website chat widget. The widget is
// OFF until the tenant flips `enabled`. `instructions` is the free-text
// rules/guardrails the bot must follow — it is injected server-side into the
// widget prompt and never exposed to the public client. title/greeting/primaryColor
// drive the embed snippet's appearance.
export interface WidgetConfig {
  enabled: boolean
  instructions?: string
  title?: string
  greeting?: string
  primaryColor?: string
  booking?: WidgetBookingConfig
  updatedAt?: string
}

// Per-tenant config for the widget's booking flow (opt-in WITHIN an already-enabled
// widget). `mode` picks the booking shape: 'dropoff' (the customer brings equipment
// to the shop — computer repair, etc.) or 'onsite' (the crew comes to the customer —
// an in-home/on-site estimate for floor removal, roofing, etc.). It is
// SERVER-AUTHORITATIVE: the route reads mode from here, never from the visitor's
// request, so a visitor can't switch a shop into the wrong flow. `windows` are the
// selectable time-window LABELS — also server-authoritative: the booking route only
// accepts a timeWindow that is one of these, so they can't be spoofed into the CRM.
// days = how far ahead the date picker allows. dropoffLocation = the shop address
// shown in the dropoff-mode confirmation (ignored in onsite mode, where the service
// address comes from the visitor). instructions = extra server-side guidance folded
// into the intake-brief prompt (never sent to the client). notifyEmail = where the
// new-booking alert is sent (falls back to the default recipient).
export type WidgetBookingMode = 'dropoff' | 'onsite'

export interface WidgetBookingConfig {
  enabled: boolean
  mode?: WidgetBookingMode
  days?: number
  windows?: string[]
  dropoffLocation?: string
  instructions?: string
  notifyEmail?: string
}

export const WIDGET_INSTRUCTIONS_LIMIT = 4_000
export const WIDGET_BOOKING_INSTRUCTIONS_LIMIT = 1_000
const WIDGET_BOOKING_WINDOWS_MAX = 12
const WIDGET_BOOKING_WINDOW_LABEL_MAX = 40
const WIDGET_BOOKING_LOCATION_MAX = 200
const WIDGET_BOOKING_DAYS_MIN = 1
const WIDGET_BOOKING_DAYS_MAX = 60
export const WIDGET_BOOKING_DAYS_DEFAULT = 14
const WIDGET_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
// Default drop-off windows when a tenant enables booking without configuring its
// own. Both the embed snippet and the booking route resolve windows through
// effectiveBookingWindows() so the client's <select> and the server's validation
// always agree on the exact same label set.
export const WIDGET_BOOKING_DEFAULT_WINDOWS = [
  'Morning (9am–12pm)',
  'Afternoon (12pm–3pm)',
  'Late afternoon (3pm–6pm)',
]

export function effectiveBookingWindows(booking?: WidgetBookingConfig): string[] {
  return booking?.windows && booking.windows.length > 0 ? booking.windows : WIDGET_BOOKING_DEFAULT_WINDOWS
}

// Validate + clamp a (possibly hostile) widget config payload from the tenant's
// Settings UI into a safe WidgetConfig. Full-object replace (the UI sends every
// field), not a partial merge.
export function sanitizeWidgetConfig(input: unknown): WidgetConfig {
  const obj = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const str = (v: unknown, max: number): string | undefined => {
    if (typeof v !== 'string') return undefined
    const t = v.trim()
    return t ? t.slice(0, max) : undefined
  }
  // Instructions are the only free-text field injected into the widget bot's
  // prompt, where it sits inside a """-delimited "business rules" block. Even
  // though only the authenticated tenant can set this (it steers their OWN
  // read-only bot, not other tenants), neutralize the sequences a tenant could
  // use to break OUT of that block — the """ fence and code fences — so the text
  // can only ever be read as guidance, never as prompt structure that escapes
  // its container. Defense-in-depth against prompt injection.
  const sanitizeInstructions = (v: unknown): string | undefined => {
    if (typeof v !== 'string') return undefined
    const cleaned = v.replace(/"{3,}/g, '"').replace(/`{3,}/g, "'''").trim()
    return cleaned ? cleaned.slice(0, WIDGET_INSTRUCTIONS_LIMIT) : undefined
  }
  const color =
    typeof obj.primaryColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(obj.primaryColor.trim())
      ? obj.primaryColor.trim()
      : undefined
  return {
    enabled: obj.enabled === true,
    instructions: sanitizeInstructions(obj.instructions),
    title: str(obj.title, 80),
    greeting: str(obj.greeting, 300),
    primaryColor: color,
    booking: sanitizeBooking(obj.booking),
    updatedAt: new Date().toISOString(),
  }
}

// Validate + clamp the booking sub-config. Returns undefined when absent so the
// field is simply omitted for tenants who never touch booking. Mirrors the caps
// + fence-neutralization discipline of the main widget sanitizer.
function sanitizeBooking(input: unknown): WidgetBookingConfig | undefined {
  if (!input || typeof input !== 'object') return undefined
  const b = input as Record<string, unknown>
  // Only the two known literals are accepted; anything else (including absent)
  // falls back to 'dropoff' so existing tenants keep their current behavior.
  const mode: WidgetBookingMode = b.mode === 'onsite' ? 'onsite' : 'dropoff'
  const daysRaw = typeof b.days === 'number' ? b.days : Number(b.days)
  const days = Number.isFinite(daysRaw)
    ? Math.min(WIDGET_BOOKING_DAYS_MAX, Math.max(WIDGET_BOOKING_DAYS_MIN, Math.floor(daysRaw)))
    : WIDGET_BOOKING_DAYS_DEFAULT
  const windows = Array.isArray(b.windows)
    ? b.windows
        .filter((w): w is string => typeof w === 'string')
        .map(w => w.trim())
        .filter(Boolean)
        .map(w => w.slice(0, WIDGET_BOOKING_WINDOW_LABEL_MAX))
        .slice(0, WIDGET_BOOKING_WINDOWS_MAX)
    : []
  const dropoffLocation =
    typeof b.dropoffLocation === 'string' && b.dropoffLocation.trim()
      ? b.dropoffLocation.trim().slice(0, WIDGET_BOOKING_LOCATION_MAX)
      : undefined
  const instructions =
    typeof b.instructions === 'string' && b.instructions.trim()
      ? b.instructions.replace(/"{3,}/g, '"').replace(/`{3,}/g, "'''").trim().slice(0, WIDGET_BOOKING_INSTRUCTIONS_LIMIT)
      : undefined
  const notifyEmail =
    typeof b.notifyEmail === 'string' && WIDGET_EMAIL_RE.test(b.notifyEmail.trim())
      ? b.notifyEmail.trim().toLowerCase().slice(0, 200)
      : undefined
  return { enabled: b.enabled === true, mode, days, windows, dropoffLocation, instructions, notifyEmail }
}

function getWorkspacesDir(): string {
  return join(getNxfloHomeDir(), 'workspaces')
}

function getClientsDir(): string {
  return join(getNxfloHomeDir(), 'clients')
}

function workspacePath(token: string): string {
  return join(getWorkspacesDir(), `${token}.json`)
}

export function generateToken(): string {
  return randomBytes(32).toString('hex')
}

export function normalizeWorkspaceClientName(raw: string): string {
  const normalized = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
  return normalized
}

export interface WorkspaceReconcileResult {
  reviewed: number
  normalized: number
  deactivated: number
}

async function existingClients(): Promise<Set<string>> {
  const clientsDir = getClientsDir()
  if (!existsSync(clientsDir)) return new Set()
  const files = await readdir(clientsDir, { withFileTypes: true })
  return new Set(files.filter(file => file.isDirectory()).map(file => file.name))
}

function toDbWorkspace(record: WorkspaceRecord): DbWorkspaceRecord {
  return {
    token: record.token,
    client: record.client,
    displayName: record.displayName,
    email: record.email ?? null,
    passwordHash: record.passwordHash ?? null,
    active: record.active,
    sessionVersion: record.sessionVersion ?? 0,
    role: normalizeWorkspaceRole(record.role),
    billing: record.billing ?? null,
    monthlyBudgetUsd: record.monthlyBudgetUsd ?? null,
    isSuperuser: record.isSuperuser === true,
    widget: record.widget ?? null,
    createdAt: record.createdAt,
    updatedAt: new Date().toISOString(),
  }
}

function fromDbWorkspace(db: DbWorkspaceRecord): WorkspaceRecord {
  return {
    token: db.token,
    client: db.client,
    displayName: db.displayName,
    createdAt: typeof db.createdAt === 'string' ? db.createdAt : new Date(db.createdAt).toISOString(),
    active: db.active,
    sessionVersion: db.sessionVersion,
    role: normalizeWorkspaceRole(db.role),
    email: db.email ?? undefined,
    passwordHash: db.passwordHash ?? undefined,
    billing: db.billing as WorkspaceBillingRecord | undefined,
    monthlyBudgetUsd: typeof db.monthlyBudgetUsd === 'number' ? db.monthlyBudgetUsd : undefined,
    isSuperuser: db.isSuperuser === true ? true : undefined,
    widget: (db.widget as WidgetConfig | null) ?? undefined,
  }
}

export async function saveWorkspace(record: WorkspaceRecord): Promise<void> {
  await mkdir(getWorkspacesDir(), { recursive: true })
  await writeFile(workspacePath(record.token), JSON.stringify(record, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  })
  if (isPostgresStorageEnabled()) {
    try {
      await saveWorkspaceInDb(toDbWorkspace(record))
    } catch {
      // Keep filesystem as source of truth if Postgres is unavailable.
    }
  }
}

/**
 * Save a new workspace together with the client folder it points at.
 * Reconciliation deactivates an account whose client folder is missing, so
 * every path that creates an account goes through here.
 */
export async function createWorkspace(record: WorkspaceRecord): Promise<void> {
  await ensureClientExists(record.client)
  await saveWorkspace(record)
}

export async function reconcileWorkspaceRecords(): Promise<WorkspaceReconcileResult> {
  const workspacesDir = getWorkspacesDir()
  if (!existsSync(workspacesDir)) return { reviewed: 0, normalized: 0, deactivated: 0 }

  const clientNames = await existingClients()
  const files = await readdir(workspacesDir)
  const records = await Promise.all(files.filter(f => f.endsWith('.json')).map(f => loadWorkspace(f.slice(0, -5))))

  let normalized = 0
  let deactivated = 0

  for (const record of records) {
    if (!record) continue
    const priorClient = record.client
    const normalizedClient = normalizeWorkspaceClientName(priorClient)
    let changed = false

    if (normalizedClient !== priorClient) {
      record.client = normalizedClient
      changed = true
      normalized += 1
    }

    if (record.active && (!normalizedClient || !clientNames.has(normalizedClient))) {
      record.active = false
      changed = true
      deactivated += 1
    }

    if (changed) await saveWorkspace(record)
  }

  return {
    reviewed: records.length,
    normalized,
    deactivated,
  }
}

export async function loadWorkspace(token: string): Promise<WorkspaceRecord | null> {
  if (isPostgresStorageEnabled()) {
    try {
      const db = await loadWorkspaceFromDb(token)
      if (db) return fromDbWorkspace(db)
    } catch {
      // Fallback to filesystem if Postgres is unavailable.
    }
  }
  const path = workspacePath(token)
  if (!existsSync(path)) return null
  try {
    const raw = await readFile(path, 'utf-8')
    return JSON.parse(raw) as WorkspaceRecord
  } catch {
    return null
  }
}

export async function listWorkspaces(): Promise<WorkspaceRecord[]> {
  const byToken = new Map<string, WorkspaceRecord>()

  // DB records first (authoritative when available)
  if (isPostgresStorageEnabled()) {
    try {
      const dbRecords = await listWorkspacesFromDb()
      for (const db of dbRecords) {
        byToken.set(db.token, fromDbWorkspace(db))
      }
    } catch {
      // Fallback to filesystem if Postgres is unavailable.
    }
  }

  // Merge filesystem records (fills gaps for any not yet in DB)
  const workspacesDir = getWorkspacesDir()
  if (existsSync(workspacesDir)) {
    const files = await readdir(workspacesDir)
    const fsRecords = await Promise.all(
      files
        .filter(f => f.endsWith('.json'))
        .map(async f => {
          const token = f.slice(0, -5)
          if (byToken.has(token)) return null
          const path = workspacePath(token)
          try {
            const raw = await readFile(path, 'utf-8')
            return JSON.parse(raw) as WorkspaceRecord
          } catch {
            return null
          }
        }),
    )
    for (const r of fsRecords) {
      if (r) byToken.set(r.token, r)
    }
  }

  return Array.from(byToken.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export async function deactivateWorkspace(token: string): Promise<boolean> {
  const record = await loadWorkspace(token)
  if (!record) return false
  record.active = false
  await saveWorkspace(record)
  return true
}

export function getWorkspaceSessionVersion(record: WorkspaceRecord): number {
  return typeof record.sessionVersion === 'number' && Number.isFinite(record.sessionVersion) && record.sessionVersion >= 0
    ? Math.floor(record.sessionVersion)
    : 0
}

export async function bumpWorkspaceSessionVersion(token: string): Promise<WorkspaceRecord | null> {
  const record = await loadWorkspace(token)
  if (!record) return null
  record.sessionVersion = getWorkspaceSessionVersion(record) + 1
  await saveWorkspace(record)
  return record
}

export async function validateToken(token: string): Promise<WorkspaceRecord | null> {
  if (!token || token.length !== 64) return null
  const record = await loadWorkspace(token)
  if (!record || !record.active) return null
  const normalizedClient = normalizeWorkspaceClientName(record.client)
  if (normalizedClient !== record.client) {
    record.client = normalizedClient
    await saveWorkspace(record)
  }
  if (!record.client || !(await existingClients()).has(record.client)) {
    record.active = false
    await saveWorkspace(record)
    return null
  }
  return record
}

// ── Email/password auth ───────────────────────────────────────────────────

export async function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: 'bcrypt', cost: 12 })
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return Bun.password.verify(password, hash)
}

export async function findWorkspaceByEmail(email: string): Promise<WorkspaceRecord | null> {
  const normalised = email.toLowerCase().trim()
  if (isPostgresStorageEnabled()) {
    try {
      const db = await findWorkspaceByEmailInDb(normalised)
      if (db) return fromDbWorkspace(db)
    } catch {
      // Fallback to filesystem scan if Postgres is unavailable.
    }
  }
  const all = await listWorkspaces()
  return all.find(w => w.email === normalised && w.active) ?? null
}

export async function authenticateWithPassword(email: string, password: string): Promise<WorkspaceRecord | null> {
  const record = await findWorkspaceByEmail(email)
  if (!record || !record.passwordHash) return null
  const valid = await verifyPassword(password, record.passwordHash)
  return valid ? record : null
}
