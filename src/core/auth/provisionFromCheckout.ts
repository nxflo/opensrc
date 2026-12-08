import {
  createWorkspace,
  generateToken,
  saveWorkspace,
  normalizeWorkspaceClientName,
  type WorkspaceRecord,
} from './workspaces.js'
import { findWorkspaceByEmailInDb, isPostgresStorageEnabled } from '../storage/postgresStorage.js'
import { mergeWorkspaceBilling, type StripeBillingPatch } from '../integrations/stripeBilling.js'

const STRIPE_API_BASE = 'https://api.stripe.com/v1'

// The deployment's own Stripe price ids. Each is optional; an unset id simply
// never matches, so cadence then comes from the price's recurring interval alone
// and no trial fee is recorded.
function starterAnnualPriceId(): string | undefined {
  return process.env.STRIPE_PRICE_ID_STARTER_ANNUAL?.trim() || undefined
}

/** One-time Starter trial-fee prices: price id → fee in USD. */
function starterTrialFeePrices(): Map<string, number> {
  const fees = new Map<string, number>()
  const trialFeeEnv: Array<[string, number]> = [
    ['STRIPE_PRICE_ID_STARTER_TRIAL_FEE_1', 1],
    ['STRIPE_PRICE_ID_STARTER_TRIAL_FEE_49', 49],
  ]
  for (const [env, usd] of trialFeeEnv) {
    const priceId = process.env[env]?.trim()
    if (priceId) fees.set(priceId, usd)
  }
  return fees
}

const STARTER_DEFAULT_MONTHLY_BUDGET_USD = 50

export interface CheckoutSessionDetails {
  email: string
  displayName?: string
  customerId: string
  subscriptionId?: string
  recurringPriceId?: string
  trialFeeUsd?: number
  trialPeriodDays?: number
  status?: string
  cadence?: 'monthly' | 'annual'
}

export interface ProvisionResult {
  workspace: WorkspaceRecord
  created: boolean
  details: CheckoutSessionDetails
}

function getStripeSecretKey(): string {
  return (process.env.STRIPE_SECRET_KEY ?? process.env.NXFLO_STRIPE_SECRET_KEY ?? '').trim()
}

async function fetchCheckoutSession(sessionId: string): Promise<Record<string, unknown>> {
  const secretKey = getStripeSecretKey()
  if (!secretKey) throw new Error('STRIPE_SECRET_KEY not configured')

  const url = `${STRIPE_API_BASE}/checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=customer&expand[]=subscription&expand[]=line_items.data.price`
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${secretKey}` },
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`Stripe session fetch failed (${res.status}): ${text.slice(0, 200)}`)
  }
  return res.json() as Promise<Record<string, unknown>>
}

function readField(obj: unknown, key: string): unknown {
  if (!obj || typeof obj !== 'object') return undefined
  return (obj as Record<string, unknown>)[key]
}

function readString(obj: unknown, key: string): string | undefined {
  const v = readField(obj, key)
  return typeof v === 'string' ? v : undefined
}

function readNumber(obj: unknown, key: string): number | undefined {
  const v = readField(obj, key)
  return typeof v === 'number' ? v : undefined
}

export function parseCheckoutSession(session: Record<string, unknown>): CheckoutSessionDetails | null {
  const customerRaw = session.customer
  const customerId = typeof customerRaw === 'string'
    ? customerRaw
    : readString(customerRaw, 'id')
  if (!customerId) return null

  const customerDetails = session.customer_details
  const email = (
    readString(customerDetails, 'email') ??
    readString(customerRaw, 'email') ??
    ''
  ).toLowerCase().trim()
  if (!email) return null

  const displayName = (
    readString(customerDetails, 'name') ??
    readString(customerRaw, 'name') ??
    ''
  ).trim() || undefined

  const subscriptionRaw = session.subscription
  const subscriptionId = typeof subscriptionRaw === 'string'
    ? subscriptionRaw
    : readString(subscriptionRaw, 'id')

  const subStatus = readString(subscriptionRaw, 'status')
  const subTrialEnd = readNumber(subscriptionRaw, 'trial_end')
  const subTrialStart = readNumber(subscriptionRaw, 'trial_start')
  const trialPeriodDays = (subTrialEnd && subTrialStart)
    ? Math.round((subTrialEnd - subTrialStart) / 86400)
    : undefined

  let recurringPriceId: string | undefined
  let recurringInterval: string | undefined
  let trialFeeUsd: number | undefined
  const trialFeePrices = starterTrialFeePrices()

  const lineItems = readField(session, 'line_items')
  const lineItemsData = readField(lineItems, 'data')
  if (Array.isArray(lineItemsData)) {
    for (const item of lineItemsData) {
      const price = readField(item, 'price')
      const priceId = readString(price, 'id')
      if (!priceId) continue
      const recurring = readField(price, 'recurring')
      if (recurring && typeof recurring === 'object' && !recurringPriceId) {
        recurringPriceId = priceId
        recurringInterval = readString(recurring, 'interval')
      } else if (!recurring && trialFeeUsd === undefined && trialFeePrices.has(priceId)) {
        trialFeeUsd = trialFeePrices.get(priceId)
      }
    }
  }

  let cadence: 'monthly' | 'annual' | undefined
  if (recurringInterval === 'month') cadence = 'monthly'
  else if (recurringInterval === 'year' || (recurringPriceId !== undefined && recurringPriceId === starterAnnualPriceId())) cadence = 'annual'

  return {
    email,
    displayName,
    customerId,
    subscriptionId,
    recurringPriceId,
    trialFeeUsd,
    trialPeriodDays,
    status: subStatus,
    cadence,
  }
}

function clientFromEmail(email: string, customerId: string): string {
  const local = (email.split('@')[0] ?? 'workspace').toLowerCase()
  const base = normalizeWorkspaceClientName(local) || 'workspace'
  const suffix = customerId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(-6)
  return suffix ? `${base}-${suffix}` : base
}

export async function provisionWorkspaceFromCheckoutSession(
  sessionId: string,
): Promise<ProvisionResult> {
  const session = await fetchCheckoutSession(sessionId)
  const details = parseCheckoutSession(session)
  if (!details) {
    throw new Error('Could not extract email + customer from checkout session')
  }

  // Look up existing workspace by email (Postgres only — fs scan not worth it for Phase 1)
  let existing: WorkspaceRecord | null = null
  if (isPostgresStorageEnabled()) {
    try {
      const dbRecord = await findWorkspaceByEmailInDb(details.email)
      if (dbRecord) {
        existing = {
          token: dbRecord.token,
          client: dbRecord.client,
          displayName: dbRecord.displayName,
          createdAt: dbRecord.createdAt,
          active: dbRecord.active,
          sessionVersion: dbRecord.sessionVersion,
          email: dbRecord.email ?? undefined,
          passwordHash: dbRecord.passwordHash ?? undefined,
          billing: (dbRecord.billing as WorkspaceRecord['billing']) ?? undefined,
          monthlyBudgetUsd: dbRecord.monthlyBudgetUsd ?? undefined,
          isSuperuser: dbRecord.isSuperuser === true ? true : undefined,
        }
      }
    } catch {
      // Fall through to create-new path
    }
  }

  const patch: StripeBillingPatch = {
    customerId: details.customerId,
    subscriptionId: details.subscriptionId ?? null,
    priceId: details.recurringPriceId ?? null,
    status: details.status ?? null,
  }

  if (existing) {
    existing.billing = mergeWorkspaceBilling(existing.billing, patch)
    await saveWorkspace(existing)
    return { workspace: existing, created: false, details }
  }

  const token = generateToken()
  const client = clientFromEmail(details.email, details.customerId)
  const displayName = details.displayName ?? client

  const record: WorkspaceRecord = {
    token,
    client,
    displayName,
    createdAt: new Date().toISOString(),
    active: true,
    sessionVersion: 0,
    email: details.email,
    billing: mergeWorkspaceBilling(undefined, patch),
    monthlyBudgetUsd: STARTER_DEFAULT_MONTHLY_BUDGET_USD,
  }

  await createWorkspace(record)
  return { workspace: record, created: true, details }
}
