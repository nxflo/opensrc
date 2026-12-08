import { createHmac, timingSafeEqual } from 'crypto'
import type { WorkspaceRecord, WorkspaceBillingRecord } from '../auth/workspaces.js'

const STRIPE_API_BASE = 'https://api.stripe.com/v1'
const STRIPE_API_VERSION = process.env.STRIPE_API_VERSION ?? '2024-06-20'
const STRIPE_WEBHOOK_TOLERANCE_SECONDS = 300

export interface StripeBillingConfigStatus {
  enabled: boolean
  hasSecretKey: boolean
  hasDefaultPrice: boolean
  hasDefaultSetupFeePrice: boolean
  hasSetupFeeMap: boolean
  hasWebhookSecret: boolean
  defaultPriceId?: string
  defaultSetupFeePriceId?: string
}

export interface StripeBillingStatus {
  configured: StripeBillingConfigStatus
  customerId?: string
  subscriptionId?: string
  priceId?: string
  status: string
  currentPeriodEnd?: string
  cancelAtPeriodEnd: boolean
  updatedAt?: string
}

export interface StripeCheckoutSessionResult {
  checkoutUrl: string
  sessionId: string
  customerId: string
  subscriptionId?: string
  priceId: string
  setupFeePriceId?: string
}

export interface StripePortalSessionResult {
  portalUrl: string
  customerId: string
}

export interface StripeWebhookEvent {
  id: string
  type: string
  data: { object: Record<string, unknown> }
}

function getStripeSecretKey(): string {
  return (
    process.env.STRIPE_SECRET_KEY ??
    process.env.NXFLO_STRIPE_SECRET_KEY ??
    ''
  ).trim()
}

function getStripeDefaultPriceId(): string {
  return (
    process.env.STRIPE_PRICE_ID ??
    process.env.NXFLO_STRIPE_PRICE_ID ??
    ''
  ).trim()
}

function getStripeSetupFeePriceId(): string {
  return (
    process.env.STRIPE_SETUP_FEE_PRICE_ID ??
    process.env.NXFLO_STRIPE_SETUP_FEE_PRICE_ID ??
    ''
  ).trim()
}

function getStripeSetupFeePriceMapRaw(): string {
  return (
    process.env.STRIPE_SETUP_FEE_PRICE_MAP ??
    process.env.NXFLO_STRIPE_SETUP_FEE_PRICE_MAP ??
    ''
  ).trim()
}

function getStripeWebhookSecret(): string {
  return (
    process.env.STRIPE_WEBHOOK_SECRET ??
    process.env.NXFLO_STRIPE_WEBHOOK_SECRET ??
    ''
  ).trim()
}

function getStripeSetupFeeMap(): Record<string, string> {
  const raw = getStripeSetupFeePriceMapRaw()
  if (!raw) return {}

  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const normalized: Record<string, string> = {}
    for (const [rawRecurringPriceId, rawSetupFeePriceId] of Object.entries(parsed as Record<string, unknown>)) {
      const recurringPriceId = typeof rawRecurringPriceId === 'string' ? rawRecurringPriceId.trim() : ''
      const setupFeePriceId = typeof rawSetupFeePriceId === 'string' ? rawSetupFeePriceId.trim() : ''
      if (!recurringPriceId || !setupFeePriceId) continue
      normalized[recurringPriceId] = setupFeePriceId
    }
    return normalized
  } catch {
    console.error('[stripe billing] Failed to parse STRIPE_SETUP_FEE_PRICE_MAP as JSON.')
    return {}
  }
}

function resolveStripeSetupFeePriceId(subscriptionPriceId: string, explicitSetupFeePriceId?: string): string | undefined {
  const explicit = (explicitSetupFeePriceId ?? '').trim()
  if (explicit) return explicit

  const mapped = getStripeSetupFeeMap()[subscriptionPriceId]
  if (mapped) return mapped

  const fallback = getStripeSetupFeePriceId()
  return fallback || undefined
}

export function getStripeBillingConfigStatus(): StripeBillingConfigStatus {
  const hasSecretKey = getStripeSecretKey().length > 0
  const defaultPriceId = getStripeDefaultPriceId()
  const defaultSetupFeePriceId = getStripeSetupFeePriceId()
  const setupFeeMap = getStripeSetupFeeMap()
  const hasDefaultPrice = defaultPriceId.length > 0
  const hasDefaultSetupFeePrice = defaultSetupFeePriceId.length > 0
  const hasSetupFeeMap = Object.keys(setupFeeMap).length > 0
  const hasWebhookSecret = getStripeWebhookSecret().length > 0

  return {
    enabled: hasSecretKey,
    hasSecretKey,
    hasDefaultPrice,
    hasDefaultSetupFeePrice,
    hasSetupFeeMap,
    hasWebhookSecret,
    defaultPriceId: defaultPriceId || undefined,
    defaultSetupFeePriceId: defaultSetupFeePriceId || undefined,
  }
}

export function getWorkspaceStripeBillingStatus(workspace: WorkspaceRecord): StripeBillingStatus {
  const billing = workspace.billing ?? {}
  return {
    configured: getStripeBillingConfigStatus(),
    customerId: billing.customerId,
    subscriptionId: billing.subscriptionId,
    priceId: billing.priceId,
    status: billing.status ?? 'none',
    currentPeriodEnd: billing.currentPeriodEnd,
    cancelAtPeriodEnd: Boolean(billing.cancelAtPeriodEnd),
    updatedAt: billing.updatedAt,
  }
}

function toParams(fields: Record<string, string | undefined>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === '') continue
    params.set(key, value)
  }
  return params.toString()
}

async function stripeRequest(
  method: 'POST' | 'GET',
  path: string,
  fields: Record<string, string | undefined> = {},
): Promise<Record<string, unknown>> {
  const secretKey = getStripeSecretKey()
  if (!secretKey) {
    throw new Error('Stripe is not configured. Set STRIPE_SECRET_KEY.')
  }

  const query = method === 'GET' ? toParams(fields) : ''
  const url = query ? `${STRIPE_API_BASE}${path}?${query}` : `${STRIPE_API_BASE}${path}`
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Stripe-Version': STRIPE_API_VERSION,
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: method === 'POST' ? toParams(fields) : undefined,
  })

  const text = await res.text()
  let payload: Record<string, unknown> = {}
  if (text) {
    try {
      payload = JSON.parse(text) as Record<string, unknown>
    } catch {
      payload = { raw: text }
    }
  }

  if (!res.ok) {
    const errorObj = payload.error as Record<string, unknown> | undefined
    const message = typeof errorObj?.message === 'string'
      ? errorObj.message
      : `Stripe request failed (${res.status})`
    throw new Error(message)
  }
  return payload
}

async function ensureStripeCustomer(workspace: WorkspaceRecord): Promise<string> {
  const existing = workspace.billing?.customerId
  if (existing) return existing

  const created = await stripeRequest('POST', '/customers', {
    email: workspace.email,
    name: workspace.displayName,
    'metadata[client]': workspace.client,
    'metadata[workspace_token_prefix]': workspace.token.slice(0, 8),
  })
  const id = typeof created.id === 'string' ? created.id : ''
  if (!id) throw new Error('Stripe customer creation failed: missing id.')
  return id
}

export async function createStripeCheckoutSession(
  workspace: WorkspaceRecord,
  opts: { successUrl: string; cancelUrl: string; priceId?: string; setupFeePriceId?: string },
): Promise<StripeCheckoutSessionResult> {
  const config = getStripeBillingConfigStatus()
  if (!config.enabled) {
    throw new Error('Stripe billing is not configured.')
  }

  const priceId = (opts.priceId ?? config.defaultPriceId ?? '').trim()
  if (!priceId) {
    throw new Error('Stripe price is not configured. Set STRIPE_PRICE_ID or provide priceId.')
  }
  const setupFeePriceId = resolveStripeSetupFeePriceId(priceId, opts.setupFeePriceId)

  const customerId = await ensureStripeCustomer(workspace)
  const payload: Record<string, string> = {
    mode: 'subscription',
    customer: customerId,
    client_reference_id: workspace.client,
    success_url: opts.successUrl,
    cancel_url: opts.cancelUrl,
    'line_items[0][price]': priceId,
    'line_items[0][quantity]': '1',
    allow_promotion_codes: 'true',
    'subscription_data[metadata][client]': workspace.client,
    'subscription_data[metadata][workspace_token_prefix]': workspace.token.slice(0, 8),
    'metadata[client]': workspace.client,
  }
  if (setupFeePriceId) {
    payload['line_items[1][price]'] = setupFeePriceId
    payload['line_items[1][quantity]'] = '1'
    payload['metadata[setup_fee_price_id]'] = setupFeePriceId
  }

  const created = await stripeRequest('POST', '/checkout/sessions', payload)

  const checkoutUrl = typeof created.url === 'string' ? created.url : ''
  const sessionId = typeof created.id === 'string' ? created.id : ''
  if (!checkoutUrl || !sessionId) {
    throw new Error('Stripe checkout session response missing url/id.')
  }

  const subscriptionId = typeof created.subscription === 'string' ? created.subscription : undefined
  return { checkoutUrl, sessionId, customerId, subscriptionId, priceId, setupFeePriceId }
}

export async function createStripePortalSession(
  workspace: WorkspaceRecord,
  opts: { returnUrl: string },
): Promise<StripePortalSessionResult> {
  const config = getStripeBillingConfigStatus()
  if (!config.enabled) {
    throw new Error('Stripe billing is not configured.')
  }

  const customerId = await ensureStripeCustomer(workspace)
  const created = await stripeRequest('POST', '/billing_portal/sessions', {
    customer: customerId,
    return_url: opts.returnUrl,
  })

  const portalUrl = typeof created.url === 'string' ? created.url : ''
  if (!portalUrl) {
    throw new Error('Stripe portal session response missing url.')
  }
  return { portalUrl, customerId }
}

function safeCompareHex(leftHex: string, rightHex: string): boolean {
  const left = Buffer.from(leftHex, 'hex')
  const right = Buffer.from(rightHex, 'hex')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

function parseStripeSignatureHeader(signatureHeader: string): { timestamp: number; signatures: string[] } | null {
  if (!signatureHeader) return null
  const parts = signatureHeader.split(',').map(p => p.trim()).filter(Boolean)
  let timestamp = 0
  const signatures: string[] = []

  for (const part of parts) {
    const [k, v] = part.split('=')
    if (!k || !v) continue
    if (k === 't') {
      const parsed = Number(v)
      if (Number.isFinite(parsed)) timestamp = parsed
    }
    if (k === 'v1') signatures.push(v)
  }

  if (!timestamp || signatures.length === 0) return null
  return { timestamp, signatures }
}

export function verifyStripeWebhookSignature(payload: string, signatureHeader: string): boolean {
  const secret = getStripeWebhookSecret()
  if (!secret) return false

  const parsed = parseStripeSignatureHeader(signatureHeader)
  if (!parsed) return false

  const nowSeconds = Math.floor(Date.now() / 1000)
  if (Math.abs(nowSeconds - parsed.timestamp) > STRIPE_WEBHOOK_TOLERANCE_SECONDS) return false

  const signedPayload = `${parsed.timestamp}.${payload}`
  const expected = createHmac('sha256', secret).update(signedPayload).digest('hex')
  return parsed.signatures.some(sig => safeCompareHex(sig, expected))
}

export function parseAndVerifyStripeWebhook(payload: string, signatureHeader: string): StripeWebhookEvent {
  if (!verifyStripeWebhookSignature(payload, signatureHeader)) {
    throw new Error('Invalid Stripe webhook signature.')
  }

  const parsed = JSON.parse(payload) as Partial<StripeWebhookEvent>
  if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
    throw new Error('Invalid Stripe webhook payload.')
  }
  if (!parsed.data || typeof parsed.data !== 'object' || typeof (parsed.data as { object?: unknown }).object !== 'object') {
    throw new Error('Invalid Stripe webhook payload object.')
  }

  return {
    id: typeof parsed.id === 'string' ? parsed.id : '',
    type: parsed.type,
    data: { object: parsed.data.object as Record<string, unknown> },
  }
}

function readNestedString(obj: Record<string, unknown>, path: string[]): string | undefined {
  let current: unknown = obj
  for (const segment of path) {
    if (!current || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return typeof current === 'string' ? current : undefined
}

function readNestedBoolean(obj: Record<string, unknown>, path: string[]): boolean | undefined {
  let current: unknown = obj
  for (const segment of path) {
    if (!current || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return typeof current === 'boolean' ? current : undefined
}

function readNestedNumber(obj: Record<string, unknown>, path: string[]): number | undefined {
  let current: unknown = obj
  for (const segment of path) {
    if (!current || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return typeof current === 'number' ? current : undefined
}

export interface StripeBillingPatch {
  customerId?: string | null
  subscriptionId?: string | null
  priceId?: string | null
  status?: string | null
  currentPeriodEnd?: string | null
  cancelAtPeriodEnd?: boolean | null
}

export interface StripeBillingEventUpdate {
  clientHint?: string
  customerId?: string
  patch: StripeBillingPatch
}

export function deriveBillingUpdateFromStripeEvent(event: StripeWebhookEvent): StripeBillingEventUpdate | null {
  const object = event.data.object

  if (event.type === 'checkout.session.completed') {
    const mode = typeof object.mode === 'string' ? object.mode : ''
    if (mode !== 'subscription') return null
    const clientHint = typeof object.client_reference_id === 'string' ? object.client_reference_id : undefined
    const customerId = typeof object.customer === 'string' ? object.customer : undefined
    const subscriptionId = typeof object.subscription === 'string' ? object.subscription : undefined
    return {
      clientHint,
      customerId,
      patch: {
        customerId: customerId ?? null,
        subscriptionId: subscriptionId ?? null,
      },
    }
  }

  if (event.type.startsWith('customer.subscription.')) {
    const customerId = typeof object.customer === 'string' ? object.customer : undefined
    const subscriptionId = typeof object.id === 'string' ? object.id : undefined
    const status = typeof object.status === 'string' ? object.status : undefined
    const cancelAtPeriodEnd = readNestedBoolean(object, ['cancel_at_period_end'])
    const currentPeriodEndUnix = readNestedNumber(object, ['current_period_end'])
    const currentPeriodEnd = currentPeriodEndUnix
      ? new Date(currentPeriodEndUnix * 1000).toISOString()
      : undefined
    const priceId =
      readNestedString(object, ['items', 'data', '0', 'price', 'id']) ??
      readNestedString(object, ['plan', 'id'])
    const metadataClient = readNestedString(object, ['metadata', 'client'])

    return {
      clientHint: metadataClient,
      customerId,
      patch: {
        customerId: customerId ?? null,
        subscriptionId: subscriptionId ?? null,
        status: status ?? null,
        currentPeriodEnd: currentPeriodEnd ?? null,
        cancelAtPeriodEnd: cancelAtPeriodEnd ?? null,
        priceId: priceId ?? null,
      },
    }
  }

  if (event.type === 'invoice.payment_failed') {
    const customerId = typeof object.customer === 'string' ? object.customer : undefined
    const subscriptionId = typeof object.subscription === 'string' ? object.subscription : undefined
    return {
      customerId,
      patch: {
        customerId: customerId ?? null,
        subscriptionId: subscriptionId ?? null,
        status: 'past_due',
      },
    }
  }

  if (event.type === 'invoice.paid') {
    const customerId = typeof object.customer === 'string' ? object.customer : undefined
    const subscriptionId = typeof object.subscription === 'string' ? object.subscription : undefined
    return {
      customerId,
      patch: {
        customerId: customerId ?? null,
        subscriptionId: subscriptionId ?? null,
      },
    }
  }

  return null
}

export function mergeWorkspaceBilling(
  current: WorkspaceBillingRecord | undefined,
  patch: StripeBillingPatch,
): WorkspaceBillingRecord {
  const base: WorkspaceBillingRecord = { ...(current ?? {}) }
  const next: WorkspaceBillingRecord = { ...base }

  const assign = <K extends keyof WorkspaceBillingRecord>(
    key: K,
    value: WorkspaceBillingRecord[K] | null | undefined,
    hasExplicitPatch: boolean,
  ) => {
    if (!hasExplicitPatch) return
    if (value === null || value === undefined) {
      delete next[key]
      return
    }
    next[key] = value
  }

  assign('customerId', patch.customerId, Object.prototype.hasOwnProperty.call(patch, 'customerId'))
  assign('subscriptionId', patch.subscriptionId, Object.prototype.hasOwnProperty.call(patch, 'subscriptionId'))
  assign('priceId', patch.priceId, Object.prototype.hasOwnProperty.call(patch, 'priceId'))
  assign('status', patch.status, Object.prototype.hasOwnProperty.call(patch, 'status'))
  assign('currentPeriodEnd', patch.currentPeriodEnd, Object.prototype.hasOwnProperty.call(patch, 'currentPeriodEnd'))
  assign('cancelAtPeriodEnd', patch.cancelAtPeriodEnd, Object.prototype.hasOwnProperty.call(patch, 'cancelAtPeriodEnd'))

  next.updatedAt = new Date().toISOString()
  if (!next.status) next.status = 'none'
  if (typeof next.cancelAtPeriodEnd !== 'boolean') next.cancelAtPeriodEnd = false
  return next
}
