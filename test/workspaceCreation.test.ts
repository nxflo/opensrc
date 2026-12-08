import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync } from 'fs'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { handleAuthRoute } from '../src/apps/daemon/routes/auth.js'
import { provisionWorkspaceFromCheckoutSession } from '../src/core/auth/provisionFromCheckout.js'
import {
  createWorkspace,
  findWorkspaceByEmail,
  generateToken,
  reconcileWorkspaceRecords,
  type WorkspaceRecord,
} from '../src/core/auth/workspaces.js'

// Reconciliation deactivates an account whose client folder is missing. Every
// way of creating an account therefore has to leave that folder behind.

process.env.NXFLO_OAUTH_STATE_SECRET ??= 'workspace-creation-test-secret-at-least-32-bytes'

type AuthDeps = Parameters<typeof handleAuthRoute>[3]

const previousHome = process.env.NXFLO_HOME
const previousAutomigrate = process.env.NXFLO_DISABLE_AUTOMIGRATE_FS
const realFetch = globalThis.fetch
let testRoot = ''

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

beforeAll(async () => {
  testRoot = await mkdtemp(join(tmpdir(), 'nxflo-workspace-creation-'))
  process.env.NXFLO_HOME = testRoot
  process.env.NXFLO_DISABLE_AUTOMIGRATE_FS = '1'
})

afterEach(() => {
  globalThis.fetch = realFetch
  delete process.env.STRIPE_SECRET_KEY
})

afterAll(async () => {
  if (testRoot) await rm(testRoot, { recursive: true, force: true })
  restoreEnv('NXFLO_HOME', previousHome)
  restoreEnv('NXFLO_DISABLE_AUTOMIGRATE_FS', previousAutomigrate)
})

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
}

/** The dependencies the sign-up handler reaches for; nothing else is touched on that path. */
function signupDeps(): AuthDeps {
  const deps: Partial<AuthDeps> = {
    sendJson: json,
    corsJson: (_req, data, status = 200) => json(data, status),
    corsPreflight: () => new Response(null, { status: 204 }),
    applyCors: (_req, res) => res,
    logEvent: () => undefined,
    requestIp: () => '127.0.0.1',
    isRateLimited: () => false,
    buildSessionAuthHttpResponse: () => json({ ok: true }),
  }
  return deps as AuthDeps
}

async function expectActiveAfterReconciliation(email: string, client: string): Promise<void> {
  expect(existsSync(join(testRoot, 'clients', client))).toBe(true)
  const result = await reconcileWorkspaceRecords()
  expect(result.deactivated).toBe(0)
  const found = await findWorkspaceByEmail(email)
  expect(found?.client).toBe(client)
  expect(found?.active).toBe(true)
}

describe('creating a workspace', () => {
  test('createWorkspace makes the client folder, so reconciliation keeps the account active', async () => {
    const record: WorkspaceRecord = {
      token: generateToken(),
      client: 'acme-plumbing',
      displayName: 'Acme Plumbing',
      createdAt: new Date().toISOString(),
      active: true,
      sessionVersion: 0,
      email: 'owner@acme-plumbing.example',
    }

    await createWorkspace(record)

    await expectActiveAfterReconciliation('owner@acme-plumbing.example', 'acme-plumbing')
  })

  test('an account made through sign-up is still active after reconciliation', async () => {
    const res = await handleAuthRoute(
      '/api/auth/signup',
      new Request('http://nxflo.local/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'pat@example.com', password: 'a-long-enough-passphrase', displayName: 'Pat Example' }),
      }),
      new URL('http://nxflo.local/api/auth/signup'),
      signupDeps(),
    )

    expect(res?.status).toBe(200)
    await expectActiveAfterReconciliation('pat@example.com', 'pat-example')
  })

  test('an account provisioned from a checkout session is still active after reconciliation', async () => {
    process.env.STRIPE_SECRET_KEY = 'test-key'
    globalThis.fetch = (async () => json({
      customer: { id: 'cus_TEST00123456', email: 'buyer@example.com', name: 'Buyer Example' },
      customer_details: { email: 'buyer@example.com', name: 'Buyer Example' },
      subscription: { id: 'sub_TEST001', status: 'active' },
      line_items: { data: [] },
    })) as unknown as typeof fetch

    const provisioned = await provisionWorkspaceFromCheckoutSession('cs_test_001')

    expect(provisioned.created).toBe(true)
    await expectActiveAfterReconciliation('buyer@example.com', provisioned.workspace.client)
  })
})
