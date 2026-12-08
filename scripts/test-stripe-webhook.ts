import { createHmac } from 'crypto'
import {
  parseAndVerifyStripeWebhook,
  verifyStripeWebhookSignature,
} from '../src/core/integrations/stripeBilling.js'
import { parseCheckoutSession } from '../src/core/auth/provisionFromCheckout.js'
import { renderWelcomeStarterEmail } from '../src/core/integrations/emails/welcomeStarter.js'

// Set fake webhook secret and Stripe price ids for the test
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test_fake_secret_for_local_unit_test_only'
process.env.STRIPE_PRICE_ID_STARTER_ANNUAL = 'price_test_starter_annual'
process.env.STRIPE_PRICE_ID_STARTER_TRIAL_FEE_1 = 'price_test_starter_trial_fee_1'

function signPayload(payload: string, secret: string): string {
  const ts = Math.floor(Date.now() / 1000)
  const signed = `${ts}.${payload}`
  const sig = createHmac('sha256', secret).update(signed).digest('hex')
  return `t=${ts},v1=${sig}`
}

function ok(label: string, cond: boolean, detail?: string) {
  console.log(`${cond ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!cond) process.exit(1)
}

// === Test 1: signature verification ===
const fakeEvent = {
  id: 'evt_test_123',
  type: 'checkout.session.completed',
  data: {
    object: {
      id: 'cs_test_abc',
      mode: 'subscription',
      customer: 'cus_test_xyz',
      subscription: 'sub_test_456',
    },
  },
}
const payload = JSON.stringify(fakeEvent)
const goodSig = signPayload(payload, process.env.STRIPE_WEBHOOK_SECRET!)

ok('signature accepts valid HMAC', verifyStripeWebhookSignature(payload, goodSig))
ok('signature rejects empty header', !verifyStripeWebhookSignature(payload, ''))
ok('signature rejects wrong secret', !verifyStripeWebhookSignature(payload, signPayload(payload, 'wrong_secret')))
ok('signature rejects tampered payload', !verifyStripeWebhookSignature(payload + 'tamper', goodSig))

// === Test 2: parseAndVerifyStripeWebhook ===
const parsed = parseAndVerifyStripeWebhook(payload, goodSig)
ok('parser extracts event type', parsed.type === 'checkout.session.completed')
ok('parser extracts event id', parsed.id === 'evt_test_123')
ok('parser extracts data.object', !!parsed.data.object)

// === Test 3: parseCheckoutSession with realistic shape ===
const fakeSession = {
  id: 'cs_test_abc',
  mode: 'subscription',
  customer: {
    id: 'cus_test_xyz',
    email: 'JOHN@ACME.com  ',
    name: 'John Doe',
  },
  customer_details: {
    email: '  john@ACME.com',
    name: 'John Doe',
  },
  subscription: {
    id: 'sub_test_456',
    status: 'trialing',
    trial_start: 1714521600,
    trial_end: 1715731200,  // exactly 14 days later
  },
  line_items: {
    data: [
      {
        price: {
          id: 'price_test_starter_trial_fee_1', // $1 trial fee (one-time)
          recurring: null,
        },
      },
      {
        price: {
          id: 'price_test_starter_monthly', // $350/mo recurring
          recurring: { interval: 'month' },
        },
      },
    ],
  },
}

const details = parseCheckoutSession(fakeSession as any)
ok('parses email lowercased + trimmed', details?.email === 'john@acme.com')
ok('parses display name', details?.displayName === 'John Doe')
ok('parses customer ID', details?.customerId === 'cus_test_xyz')
ok('parses subscription ID', details?.subscriptionId === 'sub_test_456')
ok('parses recurring price (skips one-time trial)', details?.recurringPriceId === 'price_test_starter_monthly')
ok('detects $1 trial fee', details?.trialFeeUsd === 1)
ok('computes 14-day trial period', details?.trialPeriodDays === 14)
ok('detects monthly cadence', details?.cadence === 'monthly')
ok('reads sub status', details?.status === 'trialing')

// === Test 4: rendering email ===
const rendered = renderWelcomeStarterEmail({
  to: 'john@acme.com',
  displayName: 'John Doe',
  workspaceLoginUrl: 'https://app.example.com/login?token=abc123',
  trialDays: 14,
  trialFeeUsd: 1,
  cadence: 'monthly',
})
ok('email subject set', rendered.subject.includes('nxflo'))
ok('email text mentions trial', rendered.text.includes('14-day trial'))
ok('email text mentions $1 charge', rendered.text.includes('$1'))
ok('email text mentions $350/mo recurring', rendered.text.includes('$350/mo'))
ok('email html escapes URL safely', rendered.html.includes('https://app.example.com/login?token=abc123'))
ok('email html greets first name only', rendered.html.includes('Hey John,'))

// === Test 5: edge cases ===
const sessionNoEmail = { ...fakeSession, customer: { id: 'cus_test_xyz' }, customer_details: undefined }
const noEmail = parseCheckoutSession(sessionNoEmail as any)
ok('rejects session missing email', noEmail === null)

const sessionAnnual = { ...fakeSession, line_items: { data: [{ price: { id: 'price_test_starter_annual', recurring: { interval: 'year' } } }] } }
const annual = parseCheckoutSession(sessionAnnual as any)
ok('detects annual cadence', annual?.cadence === 'annual')

const sessionDirectNoTrial = { ...fakeSession, line_items: { data: [{ price: { id: 'price_test_starter_monthly', recurring: { interval: 'month' } } }] }, subscription: { id: 'sub_x', status: 'active' } }
const direct = parseCheckoutSession(sessionDirectNoTrial as any)
ok('direct (no trial) has no trial fee', direct?.trialFeeUsd === undefined)
ok('direct (no trial) has active status', direct?.status === 'active')

console.log('\n\x1b[32mAll tests passed.\x1b[0m')
