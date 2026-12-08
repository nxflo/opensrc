import { test, expect, type Page } from '@playwright/test'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PASSWORD = 'Nxflo Browser Smoke 2026!'
const ROOT_DIR = join(import.meta.dirname, '..', '..')
const USERS = {
  owner: 'owner@nxflo-browser-smoke.test',
  analyst: 'analyst@nxflo-browser-smoke.test',
  pending: 'pending@nxflo-browser-smoke.test',
  superuser: 'superuser@nxflo-browser-smoke.test',
  invitedSeat: 'invited-seat@nxflo-browser-smoke.test',
}

const PG_ENV_KEYS = [
  'NXFLO_PG_DSN',
  'DATABASE_URL',
  'PGHOST',
  'PGDATABASE',
  'PGUSER',
  'PGPASSWORD',
  'PGPORT',
]

let baseUrl = ''
let tempHome = ''
let serverProcess: ChildProcessWithoutNullStreams | null = null
let serverStdout = ''
let serverStderr = ''

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  tempHome = await mkdtemp(join(tmpdir(), 'nxflo-browser-smoke-'))
  const port = await getOpenPort()
  baseUrl = `http://127.0.0.1:${port}`
  serverProcess = await startSmokeServer(port, tempHome)
  await expect.poll(async () => healthStatus(baseUrl), { timeout: 15_000 }).toBe(200)
})

test.afterAll(async () => {
  await stopSmokeServer()
  if (tempHome) {
    await rm(tempHome, { recursive: true, force: true })
  }
})

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return
  await testInfo.attach('smoke-server.log', {
    body: `stdout:\n${serverStdout}\n\nstderr:\n${serverStderr}`,
    contentType: 'text/plain',
  })
})

test('login gate sends incomplete workspaces to onboarding', async ({ page }) => {
  await login(page, USERS.pending)
  await expect(page).toHaveURL(/\/onboarding$/)
  await expect(page.getByText('Your brand')).toBeVisible()
})

test('owner can render chat, open settings, and revoke all sessions', async ({ page }) => {
  await login(page, USERS.owner)
  await expect(page).toHaveURL(/\/chat$/)
  await expect(page.getByText('What are we building today?')).toBeVisible()
  await expectNav(page, 'workflows', true)
  await expectNav(page, 'integrations', true)

  await page.goto(`${baseUrl}/workflows`)
  await expect(page.getByRole('heading', { name: 'Workflows' })).toBeVisible()
  await expect(page.getByText('Scheduled agent inbox')).toBeVisible()
  const seededResult = page.getByRole('button', { name: /Smoke daily digest/ })
  await expect(seededResult).toBeVisible()
  await seededResult.click()
  await expect(page.getByText('Smoke result: scheduled agent output is reviewable.')).toBeVisible()
  await expect(page.getByText('Create a cron agent job')).toBeVisible()
  await expect(page.getByPlaceholder('0 9 * * *')).toBeVisible()
  await expect(page.getByLabel('Budget ceiling')).toBeVisible()

  await exerciseCrmBoard(page)
  await exerciseMetaCampaignControls(page)
  await exerciseMobileShell(page)
  await page.setViewportSize({ width: 1440, height: 900 })

  // Exact: the Settings page also renders "Save widget settings", which a /settings/i regex matches.
  await page.getByRole('button', { name: 'SETTINGS', exact: true }).click()
  await expect(page).toHaveURL(/\/settings$/)
  await expect(page.getByLabel('Role')).toHaveValue('owner')
  await expect(page.getByLabel('Permissions')).toHaveValue(/workflow_edit/)

  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: /revoke sessions/i }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('button', { name: /^sign in$/i })).toBeVisible()
  await expect.poll(async () => workspaceStatus(page), { timeout: 10_000 }).toBe(401)
})

async function exerciseMobileShell(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${baseUrl}/chat`)
  await expect(page.locator('.mobile-topbar').getByText('nxflo')).toBeVisible()
  await expect(page.getByRole('button', { name: /open navigation/i })).toBeVisible()
  await expect(page.getByText('What are we building today?')).toBeVisible()

  await openMobileRoute(page, 'data')
  await expect(page).toHaveURL(/\/data$/)
  await expect(page.getByRole('button', { name: /crm_pipeline/i })).toBeVisible()
  await page.getByRole('button', { name: /crm_pipeline/i }).click()
  await expect(page.getByText('Create a new lead')).toBeVisible()

  await openMobileRoute(page, 'workflows')
  await expect(page.getByRole('heading', { name: 'Workflows' })).toBeVisible()
  await expect(page.getByText('Scheduled agent inbox')).toBeVisible()

  await openMobileRoute(page, 'integrations')
  await expect(page.getByRole('heading', { name: 'Connect your platforms' })).toBeVisible()

  await openMobileRoute(page, 'settings')
  await expect(page.getByLabel('Role')).toHaveValue('owner')
}

async function exerciseCrmBoard(page: Page) {
  let stageId = 'stage-new'
  let lastDealRequest: { title?: string; contactId?: string | null } = {}
  const owners = [{ id: 'seat-smoke', email: 'owner@nxflo-smoke.test', displayName: 'Smoke Owner', role: 'owner' }]
  const contacts = [
    crmContactPayload('contact-smoke', 'Smoke CRM Contact', 'crm@nxflo-browser-smoke.test'),
    crmContactPayload('contact-duplicate', 'Smoke CRM Duplicate', 'duplicate@nxflo-browser-smoke.test'),
  ]
  const activities = [crmActivityPayload(1, 'Initial smoke note')]
  await page.route('**/api/crm/pipeline', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(crmBoardPayload(stageId)),
  }))
  await page.route('**/api/crm/owners', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ client: 'smoke-owner', owners }),
  }))
  await page.route('**/api/crm/contacts**', async route => {
    const method = route.request().method()
    const requestUrl = new URL(route.request().url())
    if (method === 'PATCH') {
      const id = requestUrl.pathname.split('/').pop()
      const body = route.request().postDataJSON() as {
        displayName?: string
        email?: string
        phone?: string
        title?: string
        ownerUserId?: string | null
        customFields?: Record<string, unknown>
      }
      const index = contacts.findIndex(contact => contact.id === id)
      const updated = {
        ...(contacts[index] ?? crmContactPayload(id ?? 'contact-updated', 'Updated Contact', null)),
        displayName: body.displayName ?? contacts[index]?.displayName ?? null,
        email: body.email ?? contacts[index]?.email ?? null,
        phone: body.phone ?? contacts[index]?.phone ?? null,
        title: body.title ?? contacts[index]?.title ?? null,
        ownerUserId: body.ownerUserId ?? contacts[index]?.ownerUserId ?? null,
        ownerName: body.ownerUserId ? 'Smoke Owner' : contacts[index]?.ownerName ?? null,
        ownerEmail: body.ownerUserId ? 'owner@nxflo-smoke.test' : contacts[index]?.ownerEmail ?? null,
        customFields: body.customFields ?? contacts[index]?.customFields ?? {},
        updatedAt: '2026-05-14T01:00:00.000Z',
      }
      if (index >= 0) contacts[index] = updated
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ contact: updated }),
      })
      return
    }
    if (method === 'POST' && requestUrl.pathname.endsWith('/merge')) {
      const parts = requestUrl.pathname.split('/')
      const targetId = parts[parts.length - 2]
      const body = route.request().postDataJSON() as { sourceContactId?: string }
      const targetIndex = contacts.findIndex(contact => contact.id === targetId)
      const sourceIndex = contacts.findIndex(contact => contact.id === body.sourceContactId)
      const target = contacts[targetIndex] ?? crmContactPayload(targetId, 'Merged Target', null)
      const source = contacts[sourceIndex] ?? crmContactPayload(body.sourceContactId ?? 'contact-source', 'Merged Source', null)
      const updatedTarget = {
        ...target,
        email: target.email ?? source.email,
        phone: target.phone ?? source.phone,
        displayName: target.displayName ?? source.displayName,
        title: target.title ?? source.title,
        ownerUserId: target.ownerUserId ?? source.ownerUserId,
        ownerName: target.ownerName ?? source.ownerName,
        ownerEmail: target.ownerEmail ?? source.ownerEmail,
        customFields: { ...source.customFields, ...target.customFields },
        updatedAt: '2026-05-14T02:00:00.000Z',
      }
      if (targetIndex >= 0) contacts[targetIndex] = updatedTarget
      if (sourceIndex >= 0) contacts.splice(sourceIndex, 1)
      for (const activity of activities) {
        if (activity.contactId === source.id) activity.contactId = updatedTarget.id
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          result: {
            target: updatedTarget,
            merged: source,
            movedDeals: 0,
            movedActivities: 0,
          },
        }),
      })
      return
    }
    if (method === 'POST') {
      const body = route.request().postDataJSON() as {
        displayName?: string
        email?: string
        ownerUserId?: string | null
        customFields?: Record<string, unknown>
      }
      contacts.unshift(crmContactPayload(
        'contact-created',
        body.displayName ?? 'Contact Only Smoke',
        body.email ?? null,
        body.ownerUserId ?? null,
        body.customFields ?? {},
      ))
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ contact: contacts[0] }),
      })
      return
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ client: 'smoke-owner', contacts }),
    })
  })
  await page.route('**/api/crm/activities**', async route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as {
        body?: string
        subject?: string
        contactId?: string | null
        companyId?: string | null
        dealId?: string | null
      }
      const activity = crmActivityPayload(
        activities.length + 1,
        body.body ?? body.subject ?? 'Smoke activity',
        {
          companyId: body.companyId ?? null,
          contactId: body.contactId ?? null,
          dealId: body.dealId ?? null,
        },
      )
      activities.unshift(activity)
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ activity }),
      })
      return
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ client: 'smoke-owner', activities }),
    })
  })
  await page.route('**/api/crm/deals', async route => {
    const body = route.request().postDataJSON() as { title?: string; contactId?: string | null }
    lastDealRequest = {
      contactId: body.contactId ?? null,
      title: body.title,
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ deal: crmDealPayload('stage-new') }),
    })
  })
  await page.route('**/api/crm/deals/deal-smoke', async route => {
    const body = route.request().postDataJSON() as { stageId?: string }
    stageId = body.stageId ?? stageId
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ deal: crmDealPayload(stageId) }),
    })
  })

  await page.goto(`${baseUrl}/data`)
  await page.getByRole('button', { name: /crm_pipeline/i }).click()
  await expect(page.getByText('Create a new lead')).toBeVisible()
  await page.getByRole('button', { name: /^create lead$/i }).first().click()
  await page.getByPlaceholder('Contact').fill('New Lead Smoke')
  await page.getByPlaceholder('Email').fill('new-lead@nxflo-smoke.test')
  await page.getByRole('region', { name: /create lead form/i }).getByRole('button', { name: /^create lead$/i }).click()
  await expect.poll(() => lastDealRequest.title, { timeout: 5_000 }).toBe('Lead from New Lead Smoke')
  await expect(page.getByRole('region', { name: /create lead form/i })).toBeHidden()
  await page.getByRole('button', { name: /^contacts$/i }).click()
  await expect(page.getByText('Smoke CRM Contact')).toBeVisible()
  await page.getByRole('button', { name: /^add contact$/i }).click()
  await page.getByPlaceholder('Contact').fill('Contact Only Smoke')
  await page.getByPlaceholder('Email').fill('contact-only@nxflo-smoke.test')
  await page.getByRole('button', { name: /^create contact$/i }).click()
  await expect(page.getByText('Contact Only Smoke')).toBeVisible()
  await page.getByRole('row').filter({ hasText: 'Contact Only Smoke' }).getByRole('button', { name: /^edit$/i }).click()
  await page.getByRole('region', { name: /edit contact form/i }).getByPlaceholder('Contact').fill('Contact Edited Smoke')
  await page.getByRole('region', { name: /edit contact form/i }).getByPlaceholder('Title').fill('Ops Lead')
  await page.getByRole('region', { name: /edit contact form/i }).getByRole('button', { name: /^save contact$/i }).click()
  await expect(page.getByText('Contact Edited Smoke')).toBeVisible()
  await expect(page.getByText('Ops Lead')).toBeVisible()
  const editedContactRow = page.getByRole('row').filter({ hasText: 'Contact Edited Smoke' })
  await editedContactRow.click()
  await expect(page.getByRole('complementary').getByText('Contact Edited Smoke')).toBeVisible()
  await page.getByPlaceholder('Add contact note').fill('Contact-level smoke note')
  await page.getByRole('complementary').getByRole('button', { name: /^add note$/i }).click()
  await expect(page.getByRole('complementary').getByText('Contact-level smoke note')).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: 'Smoke CRM Duplicate' })).toBeVisible()
  await page.getByRole('complementary').getByRole('combobox').selectOption('contact-duplicate')
  await page.getByRole('complementary').getByRole('button', { name: /^merge duplicate$/i }).click()
  await expect(page.getByRole('row').filter({ hasText: 'Smoke CRM Duplicate' })).toHaveCount(0)
  await page.getByRole('row').filter({ hasText: 'Smoke CRM Contact' }).getByRole('button', { name: /^create lead$/i }).click()
  await expect(page.locator('.ed-pill').filter({ hasText: /^FROM CONTACT$/ })).toBeVisible()
  await page.getByRole('region', { name: /create lead form/i }).getByRole('button', { name: /^create lead$/i }).click()
  await expect.poll(() => `${lastDealRequest.contactId ?? ''}:${lastDealRequest.title ?? ''}`, { timeout: 5_000 }).toBe('contact-smoke:Lead from Smoke CRM Contact')
  await expect(page.getByRole('region', { name: /create lead form/i })).toBeHidden()
  await page.getByRole('button', { name: /^rows$/i }).click()
  const smokeDealRow = page.getByRole('row').filter({ hasText: 'Smoke CRM Deal' })
  await expect(smokeDealRow).toBeVisible()
  await smokeDealRow.click()
  await expect(page.getByText('Initial smoke note')).toBeVisible()
  await page.getByPlaceholder('Add note').fill('Followed up by browser smoke')
  await page.getByRole('button', { name: /^add note$/i }).click()
  await expect(page.getByText('Followed up by browser smoke')).toBeVisible()
  await smokeDealRow.getByRole('combobox').selectOption('stage-won')
  await expect.poll(() => stageId, { timeout: 5_000 }).toBe('stage-won')
  await expect(smokeDealRow.locator('.ed-pill').filter({ hasText: /^WON$/ })).toBeVisible()
}

async function exerciseMetaCampaignControls(page: Page) {
  let createPayload: Record<string, unknown> | null = null
  let updatePayload: Record<string, unknown> | null = null
  let pausePayload: Record<string, unknown> | null = null
  const metaUpdate = metaRealtimePayload()

  await page.route('**/api/integrations/meta/realtime/stream?**', route => route.fulfill({
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
    },
    body: `event: update\ndata: ${JSON.stringify(metaUpdate)}\n\n`,
  }))
  await page.route('**/api/integrations/meta/campaigns', async route => {
    createPayload = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, result: { id: 'campaign-created', campaign: { id: 'campaign-created', status: 'PAUSED' } } }),
    })
  })
  await page.route('**/api/integrations/meta/campaigns/campaign-smoke', async route => {
    updatePayload = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, result: { id: 'campaign-smoke', campaign: { id: 'campaign-smoke', status: 'ACTIVE' } } }),
    })
  })
  await page.route('**/api/integrations/meta/campaigns/campaign-smoke/pause', async route => {
    pausePayload = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, result: { id: 'campaign-smoke', campaign: { id: 'campaign-smoke', status: 'PAUSED' } } }),
    })
  })

  await page.goto(`${baseUrl}/analytics/meta`)
  await expect(page.getByRole('heading', { name: 'Meta Ads Live' })).toBeVisible()
  await expect(page.getByText('Meta Campaign Actions')).toBeVisible()

  const createForm = page.getByRole('form', { name: /meta campaign create/i })
  await createForm.getByLabel('Name').fill('Smoke Created Campaign')
  await createForm.getByLabel('Daily Budget').fill('33.50')
  await createForm.getByLabel('Approve Meta campaign create').check()
  await createForm.getByRole('button', { name: /^create paused$/i }).click()
  await expect(page.getByText('Created paused Meta campaign campaign-created.')).toBeVisible()
  expect(createPayload).toMatchObject({
    confirm: true,
    adAccountId: 'act_smoke',
    name: 'Smoke Created Campaign',
    objective: 'OUTCOME_LEADS',
    dailyBudgetCents: 3350,
  })
  expect(typeof createPayload?.idempotencyKey).toBe('string')

  const campaignRow = page.getByRole('row').filter({ hasText: 'Smoke Live Campaign' })
  await campaignRow.getByRole('button', { name: /^edit$/i }).click()
  const editForm = page.getByRole('form', { name: /meta campaign edit/i })
  await editForm.getByLabel('Name').fill('Smoke Edited Campaign')
  await editForm.getByLabel('Daily Budget').fill('22.25')
  await editForm.getByLabel('Approve Meta campaign update').check()
  await editForm.getByRole('button', { name: /^save changes$/i }).click()
  await expect(page.getByText('Updated Smoke Live Campaign.')).toBeVisible()
  expect(updatePayload).toEqual({
    confirm: true,
    name: 'Smoke Edited Campaign',
    dailyBudgetCents: 2225,
  })

  page.once('dialog', dialog => dialog.accept())
  await campaignRow.getByRole('button', { name: /^pause$/i }).click()
  await expect(page.getByText('Paused Smoke Live Campaign.')).toBeVisible()
  expect(pausePayload).toEqual({ confirm: true })
}

test('owner can invite a seat and the invited analyst gets scoped navigation', async ({ page }) => {
  await login(page, USERS.owner)
  await expect(page).toHaveURL(/\/chat$/)
  await page.goto(`${baseUrl}/settings`)
  await expect(page.getByText('team')).toBeVisible()

  await page.getByPlaceholder('teammate@example.com').fill(USERS.invitedSeat)
  await page.locator('form').getByRole('combobox').selectOption('analyst')
  await page.getByRole('button', { name: /^invite$/i }).click()

  const inviteMessage = page.getByText(/Invite created:/)
  await expect(inviteMessage).toBeVisible()
  const inviteText = await inviteMessage.textContent()
  const inviteUrl = inviteText?.match(/https?:\/\/\S+/)?.[0]
  expect(inviteUrl).toBeTruthy()

  await page.getByRole('button', { name: /log out/i }).click()
  await expect(page).toHaveURL(/\/login$/)
  await page.goto(inviteUrl!)
  await expect(page.getByText('Set your password to join this workspace.')).toBeVisible()
  await page.getByPlaceholder('Create password').fill('Nxflo Invite Smoke 2026!')
  await page.getByRole('button', { name: /join workspace/i }).click()
  await expect(page).toHaveURL(/\/chat$/)

  await expectNav(page, 'chat', true)
  await expectNav(page, 'data', true)
  await expectNav(page, 'library', true)
  await expectNav(page, 'analytics', true)
  await expectNav(page, 'workflows', false)
  await expectNav(page, 'integrations', false)

  await page.goto(`${baseUrl}/settings`)
  await expect(page.getByLabel('Role')).toHaveValue('analyst')
  await expect(page.getByLabel('Permissions')).toHaveValue('data_export')
})

test('analyst navigation hides privileged surfaces and admin guard redirects', async ({ page }) => {
  await login(page, USERS.analyst)
  await expect(page).toHaveURL(/\/chat$/)
  await expectNav(page, 'chat', true)
  await expectNav(page, 'data', true)
  await expectNav(page, 'library', true)
  await expectNav(page, 'analytics', true)
  await expectNav(page, 'workflows', false)
  await expectNav(page, 'integrations', false)
  await expectNav(page, 'admin', false)

  await page.goto(`${baseUrl}/admin`)
  await expect(page).toHaveURL(/\/chat$/)
})

test('superuser navigation exposes admin routes and exits impersonation', async ({ page }) => {
  await login(page, USERS.superuser)
  await expect(page).toHaveURL(/\/chat$/)
  await expectNav(page, 'intel', true)
  await expectNav(page, 'admin', true)

  await page.goto(`${baseUrl}/admin`)
  await expect(page).toHaveURL(/\/admin$/)
  await expect(page.getByRole('heading', { name: 'Workspaces' })).toBeVisible()

  const ownerRow = page.getByRole('row').filter({ hasText: 'Smoke Owner' })
  await ownerRow.getByRole('button', { name: /impersonate/i }).click()
  await expect(page).toHaveURL(/\/chat$/)
  const impersonationBanner = page.getByRole('status')
  await expect(impersonationBanner).toContainText('Acting as Smoke Owner')

  await page.getByRole('button', { name: /exit impersonation/i }).click()
  await expect(page).toHaveURL(/\/admin$/)
  await expect(page.getByRole('heading', { name: 'Workspaces' })).toBeVisible()
  await expect(page.getByRole('status')).toHaveCount(0)
})

async function login(page: Page, email: string) {
  await page.goto(`${baseUrl}/login`)
  await page.getByPlaceholder('Email or username').fill(email)
  await page.getByPlaceholder('Password').fill(PASSWORD)
  await page.getByRole('button', { name: /^sign in$/i }).click()
  await expect(page).toHaveURL(/\/(?:chat|onboarding)$/)
}

async function expectNav(page: Page, label: string, visible: boolean) {
  const navButton = page.locator('.sidebar-desktop').getByRole('button', { name: new RegExp(label, 'i') })
  if (visible) {
    await expect(navButton).toBeVisible()
    return
  }
  await expect(navButton).toHaveCount(0)
}

async function openMobileRoute(page: Page, label: string) {
  await page.getByRole('button', { name: /open navigation/i }).click()
  const drawer = page.locator('.sidebar-mobile-drawer')
  await drawer.getByRole('button', { name: new RegExp(label, 'i') }).click()
}

async function workspaceStatus(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const res = await fetch('/api/workspace/status', { credentials: 'include' })
    return res.status
  })
}

function crmBoardPayload(stageId: string) {
  const deal = crmDealPayload(stageId)
  return {
    client: 'smoke-owner',
    pipeline: {
      id: 'pipeline-smoke',
      client: 'smoke-owner',
      name: 'CRM Pipeline',
      isDefault: true,
      position: 0,
      metadata: {},
      createdAt: '2026-05-14T00:00:00.000Z',
      updatedAt: '2026-05-14T00:00:00.000Z',
    },
    stages: [
      crmStagePayload('stage-new', 'New', 0, null, stageId === 'stage-new' ? [deal] : []),
      crmStagePayload('stage-won', 'Won', 100, 'won', stageId === 'stage-won' ? [deal] : []),
    ],
  }
}

function crmStagePayload(
  id: string,
  name: string,
  probability: number,
  terminalStatus: 'won' | null,
  deals: unknown[],
) {
  return {
    id,
    client: 'smoke-owner',
    pipelineId: 'pipeline-smoke',
    key: name.toLowerCase(),
    name,
    disposition: null,
    position: id === 'stage-new' ? 0 : 1,
    probability,
    terminalStatus,
    metadata: {},
    createdAt: '2026-05-14T00:00:00.000Z',
    updatedAt: '2026-05-14T00:00:00.000Z',
    deals,
  }
}

function crmDealPayload(stageId: string) {
  return {
    id: 'deal-smoke',
    client: 'smoke-owner',
    title: 'Smoke CRM Deal',
    contactId: 'contact-smoke',
    companyId: 'company-smoke',
    ownerUserId: 'seat-smoke',
    ownerName: 'Smoke Owner',
    ownerEmail: 'owner@nxflo-smoke.test',
    pipelineId: 'pipeline-smoke',
    stageId,
    status: stageId === 'stage-won' ? 'won' : 'open',
    value: 3200,
    currency: 'USD',
    source: 'nxflo',
    sourceId: 'deal-smoke',
    submittedAt: null,
    expectedCloseAt: null,
    notes: 'Smoke deal',
    customFields: { priority: 'high' },
    raw: {},
    metadata: {},
    createdAt: '2026-05-14T00:00:00.000Z',
    updatedAt: '2026-05-14T00:00:00.000Z',
    contact: { id: 'contact-smoke', displayName: 'Smoke Contact', email: 'crm@nxflo-browser-smoke.test', phone: null },
    company: { id: 'company-smoke', name: 'Smoke Company' },
    owner: { id: 'seat-smoke', displayName: 'Smoke Owner', email: 'owner@nxflo-smoke.test' },
  }
}

function crmContactPayload(
  id: string,
  displayName: string,
  email: string | null,
  ownerUserId: string | null = null,
  customFields: Record<string, unknown> = {},
) {
  return {
    id,
    client: 'smoke-owner',
    email,
    phone: null,
    firstName: null,
    lastName: null,
    displayName,
    companyId: null,
    ownerUserId,
    ownerName: ownerUserId ? 'Smoke Owner' : null,
    ownerEmail: ownerUserId ? 'owner@nxflo-smoke.test' : null,
    title: null,
    address: null,
    city: null,
    state: null,
    zip: null,
    source: 'nxflo',
    customFields,
    createdAt: '2026-05-14T00:00:00.000Z',
    updatedAt: '2026-05-14T00:00:00.000Z',
  }
}

function crmActivityPayload(
  id: number,
  body: string,
  link: { contactId?: string | null; companyId?: string | null; dealId?: string | null } = {},
) {
  const hasContactId = Object.prototype.hasOwnProperty.call(link, 'contactId')
  const hasCompanyId = Object.prototype.hasOwnProperty.call(link, 'companyId')
  const hasDealId = Object.prototype.hasOwnProperty.call(link, 'dealId')
  return {
    id,
    client: 'smoke-owner',
    contactId: hasContactId ? link.contactId ?? null : 'contact-smoke',
    companyId: hasCompanyId ? link.companyId ?? null : 'company-smoke',
    dealId: hasDealId ? link.dealId ?? null : 'deal-smoke',
    type: 'note',
    subject: 'Note',
    body,
    status: 'done',
    dueAt: null,
    completedAt: null,
    createdAt: '2026-05-14T00:00:00.000Z',
    updatedAt: '2026-05-14T00:00:00.000Z',
  }
}

function metaRealtimePayload() {
  return {
    adAccount: { id: 'act_smoke', name: 'Smoke Meta Account', currency: 'USD', status: 1 },
    snapshot: {
      campaigns: [{
        id: 'campaign-smoke',
        name: 'Smoke Live Campaign',
        status: 'ACTIVE',
        effectiveStatus: 'ACTIVE',
        dailyBudget: 25,
        lifetimeBudget: null,
        budgetRemaining: 15,
        objective: 'OUTCOME_LEADS',
        startTime: null,
        stopTime: null,
        updatedTime: '2026-05-14T00:00:00.000Z',
      }],
      todayInsights: {
        spend: '12.50',
        impressions: '1000',
        reach: '800',
        clicks: '30',
        ctr: '3',
        cpc: '0.42',
        cpm: '12.5',
        frequency: '1.25',
        actions: [],
      },
      fetchedAt: '2026-05-14T00:00:00.000Z',
    },
    capiEvents: {
      available: true,
      recent: [],
      todayStats: {
        total: 0,
        byEvent: {},
        successRate: null,
      },
    },
  }
}

async function healthStatus(url: string): Promise<number> {
  try {
    const res = await fetch(`${url}/health`)
    return res.status
  } catch {
    return 0
  }
}

async function getOpenPort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', resolve)
  })
  const address = probe.address()
  const port = typeof address === 'object' && address ? address.port : 0
  await new Promise<void>((resolve, reject) => {
    probe.close(error => error ? reject(error) : resolve())
  })
  if (!port) throw new Error('Could not allocate smoke server port')
  return port
}

async function startSmokeServer(port: number, home: string): Promise<ChildProcessWithoutNullStreams> {
  const env = { ...process.env }
  for (const key of PG_ENV_KEYS) {
    delete env[key]
  }
  Object.assign(env, {
    HOME: home,
    NODE_ENV: 'production',
    NXFLO_BROWSER_SMOKE_HOME: home,
    NXFLO_BROWSER_SMOKE_PASSWORD: PASSWORD,
    NXFLO_DISABLE_AUTOMIGRATE_FS: '1',
    NXFLO_OAUTH_STATE_SECRET: 'nxflo-browser-smoke-oauth-state-secret',
    PORT: String(port),
    PUBLIC_URL: `http://127.0.0.1:${port}`,
  })

  const child = spawn('bun', ['run', 'scripts/browser-smoke-server.ts'], {
    cwd: ROOT_DIR,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  child.stdout.on('data', chunk => {
    serverStdout = appendLog(serverStdout, chunk.toString())
  })
  child.stderr.on('data', chunk => {
    serverStderr = appendLog(serverStderr, chunk.toString())
  })

  await waitForReady(child)
  return child
}

function appendLog(current: string, next: string): string {
  const value = current + next
  return value.length > 30_000 ? value.slice(-30_000) : value
}

async function waitForReady(child: ChildProcessWithoutNullStreams): Promise<void> {
  let stdout = ''
  let stderr = ''

  await new Promise<void>((resolve, reject) => {
    let settled = false
    const timeout = setTimeout(() => {
      finish(new Error(`Smoke server did not become ready.\nstdout:\n${stdout}\nstderr:\n${stderr}`))
    }, 30_000)

    function finish(error?: Error) {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      child.stdout.off('data', handleStdout)
      child.stderr.off('data', handleStderr)
      child.off('exit', handleExit)
      error ? reject(error) : resolve()
    }

    function handleStdout(chunk: Buffer) {
      stdout += chunk.toString()
      if (stdout.includes('NXFLO_BROWSER_SMOKE_READY')) finish()
    }

    function handleStderr(chunk: Buffer) {
      stderr += chunk.toString()
    }

    function handleExit(code: number | null) {
      finish(new Error(`Smoke server exited before ready with code ${code}.\nstdout:\n${stdout}\nstderr:\n${stderr}`))
    }

    child.stdout.on('data', handleStdout)
    child.stderr.on('data', handleStderr)
    child.once('exit', handleExit)
  })
}

async function stopSmokeServer() {
  if (!serverProcess) return
  const child = serverProcess
  serverProcess = null
  if (child.exitCode !== null) return

  const exited = new Promise<void>(resolve => {
    child.once('exit', () => resolve())
  })
  child.kill('SIGTERM')
  const forceKill = setTimeout(() => {
    if (child.exitCode === null) child.kill('SIGKILL')
  }, 5_000)
  await exited.finally(() => clearTimeout(forceKill))
}
