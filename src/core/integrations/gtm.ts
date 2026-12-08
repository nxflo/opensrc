import { readFile, writeFile, mkdir } from 'fs/promises'
import { join, dirname } from 'path'
import { getClientDir } from '../memory/clientMemory.js'
import { getGoogleAppsAccessToken } from './googleApps.js'

const PLATFORM = 'google_gtm'
const GTM_API = 'https://tagmanager.googleapis.com/tagmanager/v2'

// ── Config ────────────────────────────────────────────────────────────

interface GTMConfig {
  clientId: string
  clientSecret: string
  accountId: string
  containerId: string
}

interface GTMClientFile {
  account_id?: string
  container_id?: string
}

async function loadClientGTM(client: string): Promise<GTMClientFile | null> {
  const path = join(getClientDir(client), 'integrations', 'gtm.json')
  try {
    return JSON.parse(await readFile(path, 'utf-8')) as GTMClientFile
  } catch (error) {
    const fsError = error as NodeJS.ErrnoException
    if (fsError?.code === 'ENOENT') return null
    return null
  }
}

async function getConfig(client: string): Promise<GTMConfig> {
  const clientId = process.env.GOOGLE_CLIENT_ID ?? ''
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET ?? ''
  // When using gcloud auth (ADC or SA impersonation), the per-client Google
  // OAuth client isn't needed — getGcloudAccessToken bypasses it entirely.
  const usingGcloud = process.env.NXFLO_GTM_USE_GCLOUD === '1'
  if (!usingGcloud && (!clientId || !clientSecret)) {
    throw new Error('Google OAuth not configured.')
  }

  const clientCfg = await loadClientGTM(client)
  const accountId = clientCfg?.account_id ?? process.env.GTM_ACCOUNT_ID?.trim()
  const containerId = clientCfg?.container_id ?? process.env.GTM_CONTAINER_ID?.trim()
  if (!accountId || !containerId) {
    throw new Error('GTM not configured. Set account_id and container_id in the workspace integrations/gtm.json, or GTM_ACCOUNT_ID and GTM_CONTAINER_ID.')
  }

  return { clientId, clientSecret, accountId, containerId }
}

async function containerPath(client: string): Promise<string> {
  const cfg = await getConfig(client)
  return `accounts/${cfg.accountId}/containers/${cfg.containerId}`
}

// ── Auth (reuse Google OAuth tokens from google apps connection) ──────

/**
 * Mint a GTM access token via local gcloud user creds.
 * Requires `gcloud auth application-default login --scopes=...tagmanager.edit.containers,...tagmanager.publish,...cloud-platform`
 * Used when NXFLO_GTM_USE_GCLOUD=1 (handy for one-off provisioning before
 * the per-client OAuth flow is complete).
 */
async function getGcloudAccessToken(): Promise<string> {
  // Two paths:
  //   1) NXFLO_GTM_IMPERSONATE_SA=<sa-email>
  //      Uses `gcloud auth print-access-token --impersonate-service-account=<sa>`.
  //      Workspace-policy-resistant: doesn't require ADC re-auth with extra
  //      scopes (which Workspace admins commonly block on sensitive scope
  //      sets like tagmanager.*). The acting user just needs
  //      roles/iam.serviceAccountTokenCreator on the target SA.
  //   2) Default — `gcloud auth application-default print-access-token`
  //      from ADC. Works when ADC has the needed scopes.
  const impersonateSa = process.env.NXFLO_GTM_IMPERSONATE_SA?.trim()
  const args = impersonateSa
    ? [
        'auth', 'print-access-token',
        `--impersonate-service-account=${impersonateSa}`,
        '--scopes=https://www.googleapis.com/auth/tagmanager.edit.containers,https://www.googleapis.com/auth/tagmanager.publish,https://www.googleapis.com/auth/tagmanager.readonly',
      ]
    : ['auth', 'application-default', 'print-access-token']

  const proc = Bun.spawn(['gcloud', ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (exitCode !== 0) {
    throw new Error(`gcloud token mint failed (exit ${exitCode}): ${stderr.trim() || stdout.trim()}`)
  }
  const token = stdout.trim()
  if (!token) throw new Error('gcloud returned empty access token')
  return token
}

async function gtmRequest(
  client: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const token = process.env.NXFLO_GTM_USE_GCLOUD === '1'
    ? await getGcloudAccessToken()
    : await getGoogleAppsAccessToken(client)

  const res = await fetch(`${GTM_API}/${path}`, {
    method,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  })

  if (res.status === 204) return {}

  const data = await res.json() as Record<string, unknown>
  if (!res.ok) {
    const err = data.error as { message?: string } | undefined
    throw new Error(`GTM API error: ${err?.message ?? `HTTP ${res.status}`}`)
  }
  return data
}

// ── Accounts & Containers ─────────────────────────────────────────────

export interface GTMAccount {
  path: string
  accountId: string
  name: string
}

export async function listAccounts(client: string): Promise<GTMAccount[]> {
  const data = await gtmRequest(client, 'GET', 'accounts')
  const accounts = (data.account ?? []) as Array<Record<string, unknown>>
  return accounts.map(a => ({
    path: String(a.path ?? ''),
    accountId: String(a.accountId ?? ''),
    name: String(a.name ?? ''),
  }))
}

export interface GTMContainer {
  path: string
  accountId: string
  containerId: string
  publicId: string
  name: string
  usageContext: string[]
}

export async function listContainers(client: string, accountId: string): Promise<GTMContainer[]> {
  const data = await gtmRequest(client, 'GET', `accounts/${accountId}/containers`)
  const containers = (data.container ?? []) as Array<Record<string, unknown>>
  return containers.map(c => ({
    path: String(c.path ?? ''),
    accountId: String(c.accountId ?? ''),
    containerId: String(c.containerId ?? ''),
    publicId: String(c.publicId ?? ''),
    name: String(c.name ?? ''),
    usageContext: (c.usageContext ?? []) as string[],
  }))
}

export async function createContainer(
  client: string,
  accountId: string,
  opts: { name: string; usageContext?: string[]; domainName?: string[] },
): Promise<GTMContainer> {
  const body: Record<string, unknown> = {
    name: opts.name,
    usageContext: opts.usageContext ?? ['web'],
  }
  if (opts.domainName?.length) body.domainName = opts.domainName

  const data = await gtmRequest(client, 'POST', `accounts/${accountId}/containers`, body)
  return {
    path: String(data.path ?? ''),
    accountId: String(data.accountId ?? ''),
    containerId: String(data.containerId ?? ''),
    publicId: String(data.publicId ?? ''),
    name: String(data.name ?? ''),
    usageContext: (data.usageContext ?? []) as string[],
  }
}

export async function setActiveContainer(
  client: string,
  accountId: string,
  containerId: string,
  extra: Partial<GTMClientFile> & Record<string, unknown> = {},
): Promise<void> {
  const path = join(getClientDir(client), 'integrations', 'gtm.json')
  let existing: Record<string, unknown> = {}
  try {
    existing = JSON.parse(await readFile(path, 'utf-8')) as Record<string, unknown>
  } catch {
    // first write — fine
  }
  await mkdir(dirname(path), { recursive: true })
  const merged = {
    ...existing,
    ...extra,
    account_id: accountId,
    container_id: containerId,
    updated: new Date().toISOString(),
  }
  await writeFile(path, JSON.stringify(merged, null, 2), { mode: 0o644 })
}

// ── Workspace ─────────────────────────────────────────────────────────

export async function getDefaultWorkspace(client: string): Promise<string> {
  const data = await gtmRequest(client, 'GET', `${await containerPath(client)}/workspaces`)
  const workspaces = (data.workspace ?? []) as Array<Record<string, unknown>>
  const defaultWs = workspaces.find(w => w.name === 'Default Workspace') ?? workspaces[0]
  if (!defaultWs?.path) throw new Error('No GTM workspace found.')
  return defaultWs.path as string
}

// ── Tags ──────────────────────────────────────────────────────────────

export interface GTMTag {
  name: string
  type: string
  parameter?: Array<{ type: string; key: string; value: string; list?: Array<{ type: string; map: Array<{ type: string; key: string; value: string }> }> }>
  firingTriggerId?: string[]
}

export async function listTags(client: string): Promise<Array<Record<string, unknown>>> {
  const wsPath = await getDefaultWorkspace(client)
  const data = await gtmRequest(client, 'GET', `${wsPath}/tags`)
  return (data.tag ?? []) as Array<Record<string, unknown>>
}

export async function createTag(client: string, tag: GTMTag): Promise<Record<string, unknown>> {
  const wsPath = await getDefaultWorkspace(client)
  return gtmRequest(client, 'POST', `${wsPath}/tags`, tag)
}

export async function deleteTag(client: string, tagId: string): Promise<void> {
  const wsPath = await getDefaultWorkspace(client)
  await gtmRequest(client, 'DELETE', `${wsPath}/tags/${tagId}`)
}

// ── Triggers ──────────────────────────────────────────────────────────

export async function listTriggers(client: string): Promise<Array<Record<string, unknown>>> {
  const wsPath = await getDefaultWorkspace(client)
  const data = await gtmRequest(client, 'GET', `${wsPath}/triggers`)
  return (data.trigger ?? []) as Array<Record<string, unknown>>
}

export interface GTMTrigger {
  name: string
  type: string
  filter?: Array<{ type: string; parameter: Array<{ type: string; key: string; value: string }> }>
  customEventFilter?: Array<{ type: string; parameter: Array<{ type: string; key: string; value: string }> }>
}

export async function createTrigger(client: string, trigger: GTMTrigger): Promise<Record<string, unknown>> {
  const wsPath = await getDefaultWorkspace(client)
  return gtmRequest(client, 'POST', `${wsPath}/triggers`, trigger)
}

// ── Variables ─────────────────────────────────────────────────────────

export async function listVariables(client: string): Promise<Array<Record<string, unknown>>> {
  const wsPath = await getDefaultWorkspace(client)
  const data = await gtmRequest(client, 'GET', `${wsPath}/variables`)
  return (data.variable ?? []) as Array<Record<string, unknown>>
}

export interface GTMVariable {
  name: string
  type: string
  parameter?: Array<{ type: string; key: string; value: string }>
}

export async function createVariable(client: string, variable: GTMVariable): Promise<Record<string, unknown>> {
  const wsPath = await getDefaultWorkspace(client)
  return gtmRequest(client, 'POST', `${wsPath}/variables`, variable)
}

export async function deleteVariable(client: string, variableId: string): Promise<void> {
  const wsPath = await getDefaultWorkspace(client)
  await gtmRequest(client, 'DELETE', `${wsPath}/variables/${variableId}`)
}

// ── Publish ───────────────────────────────────────────────────────────

export async function publishWorkspace(client: string): Promise<Record<string, unknown>> {
  const wsPath = await getDefaultWorkspace(client)
  const versionResult = await gtmRequest(client, 'POST', `${wsPath}:create_version`, {
    name: `NXFLO publish ${new Date().toISOString()}`,
    notes: 'Published by NXFLO agent',
  })

  const containerVersion = versionResult.containerVersion as { path?: string } | undefined
  if (!containerVersion?.path) {
    throw new Error('GTM version created, but no container version path was returned for publish.')
  }

  const publishResult = await gtmRequest(client, 'POST', `${containerVersion.path}:publish`)
  return {
    ...versionResult,
    publishResult,
  }
}

// ── Convenience: Create common tag types ──────────────────────────────

export async function createGA4Tag(
  client: string,
  opts: { measurementId: string; eventName?: string; triggerIds: string[] },
): Promise<Record<string, unknown>> {
  const params: GTMTag['parameter'] = [
    { type: 'template', key: 'measurementId', value: opts.measurementId },
  ]
  if (opts.eventName) {
    params.push({ type: 'template', key: 'eventName', value: opts.eventName })
  }
  return createTag(client, {
    name: opts.eventName ? `GA4 Event - ${opts.eventName}` : `GA4 Config - ${opts.measurementId}`,
    type: opts.eventName ? 'gaawe' : 'gaawc',
    parameter: params,
    firingTriggerId: opts.triggerIds,
  })
}

export async function createMetaPixelTag(
  client: string,
  opts: { pixelId: string; eventName?: string; triggerIds: string[] },
): Promise<Record<string, unknown>> {
  return createTag(client, {
    name: opts.eventName ? `Meta Pixel - ${opts.eventName}` : `Meta Pixel - PageView`,
    type: 'html',
    parameter: [
      {
        type: 'template',
        key: 'html',
        value: opts.eventName
          ? `<script>fbq('track', '${opts.eventName}');</script>`
          : `<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${opts.pixelId}');fbq('track','PageView');</script>`,
      },
    ],
    firingTriggerId: opts.triggerIds,
  })
}

export async function createConversionLinkerTag(
  client: string,
  opts: { triggerIds: string[] },
): Promise<Record<string, unknown>> {
  return createTag(client, {
    name: 'Conversion Linker',
    type: 'gclidw',
    firingTriggerId: opts.triggerIds,
  })
}

export async function createGoogleAdsConversionTag(
  client: string,
  opts: { conversionId: string; conversionLabel: string; triggerIds: string[] },
): Promise<Record<string, unknown>> {
  return createTag(client, {
    name: `Google Ads Conversion - ${opts.conversionLabel}`,
    type: 'awct',
    parameter: [
      { type: 'template', key: 'conversionId', value: opts.conversionId },
      { type: 'template', key: 'conversionLabel', value: opts.conversionLabel },
    ],
    firingTriggerId: opts.triggerIds,
  })
}
