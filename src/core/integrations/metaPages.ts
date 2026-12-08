/**
 * Meta Pages + Instagram publishing integration.
 *
 * Separate from metaAds.ts (which is ads_read/Marketing API). This flow
 * requests pages_manage_posts + instagram_content_publish scopes so the
 * agent can publish FB Page posts and IG Business posts via Graph API.
 *
 * Token storage platform: 'meta_pages'
 * OAuth redirect: /api/integrations/meta-pages/callback
 *
 * Session 1 (this file): OAuth + status + disconnect + list pages.
 * Session 2: publish endpoint + image handling.
 */

import { mkdir, readFile, writeFile, unlink } from 'fs/promises'
import { join } from 'path'
import { getClientDir } from '../memory/clientMemory.js'
import { deleteTokenFromDb, isPostgresStorageEnabled, loadTokenFromDb, saveTokenInDb } from '../storage/postgresStorage.js'
import { withStorageFallback } from '../storage/storagePolicy.js'

const META_OAUTH_URL = 'https://www.facebook.com/v19.0/dialog/oauth'
const META_TOKEN_URL = 'https://graph.facebook.com/v19.0/oauth/access_token'
const META_GRAPH_URL = 'https://graph.facebook.com/v19.0'

const SCOPES = [
  'pages_show_list',
  'pages_manage_posts',
  'pages_read_engagement',
  'instagram_basic',
  'instagram_content_publish',
  'business_management',
]

const META_PAGES_TOKEN_PLATFORM = 'meta_pages'
const META_PAGES_TOKEN_FILE = 'meta_pages.json'

export interface MetaPageAccount {
  pageId: string
  pageName: string
  pageAccessToken: string
  category?: string
  igUserId?: string
  igUsername?: string
}

export interface MetaPagesConnectionStatus {
  connected: boolean
  userId?: string
  userName?: string
  pages?: Array<Pick<MetaPageAccount, 'pageId' | 'pageName' | 'category' | 'igUserId' | 'igUsername'>>
  activePageId?: string
  connectedAt?: string
  updatedAt?: string
}

interface MetaPagesTokenRecord {
  userAccessToken: string
  userId?: string
  userName?: string
  pages: MetaPageAccount[]
  activePageId?: string
  connectedAt: string
  updatedAt: string
}

interface MetaPagesConfig {
  appId: string
  appSecret: string
}

function getMetaPagesConfig(): MetaPagesConfig {
  const appId = process.env.META_APP_ID
    ?? process.env.NXFLO_META_APP_ID
    ?? process.env.FACEBOOK_APP_ID
    ?? ''
  const appSecret = process.env.META_APP_SECRET
    ?? process.env.NXFLO_META_APP_SECRET
    ?? process.env.FACEBOOK_APP_SECRET
    ?? ''
  if (!appId || !appSecret) {
    throw new Error('Meta Pages is not configured. Set META_APP_ID and META_APP_SECRET.')
  }
  return { appId, appSecret }
}

function getIntegrationsDir(client: string): string {
  return join(getClientDir(client), 'integrations')
}

function tokenPath(client: string): string {
  return join(getIntegrationsDir(client), META_PAGES_TOKEN_FILE)
}

async function loadTokenRecord(client: string): Promise<MetaPagesTokenRecord | null> {
  if (isPostgresStorageEnabled()) {
    const dbOutcome = await withStorageFallback<MetaPagesTokenRecord | null>({
      op: 'metaPagesTokenLoad',
      opType: 'read',
      client,
      postgres: async () => {
        const record = await loadTokenFromDb(client, META_PAGES_TOKEN_PLATFORM)
        return record ? record as MetaPagesTokenRecord : null
      },
    })
    if (dbOutcome.ok && dbOutcome.value) return dbOutcome.value
  }

  const fsOutcome = await withStorageFallback<MetaPagesTokenRecord | null>({
    op: 'metaPagesTokenLoad',
    opType: 'read',
    client,
    filesystem: async () => {
      try {
        const raw = await readFile(tokenPath(client), 'utf-8')
        return JSON.parse(raw) as MetaPagesTokenRecord
      } catch (error) {
        const fsError = error as NodeJS.ErrnoException
        if (fsError?.code === 'ENOENT') return null
        throw error
      }
    },
  })
  if (fsOutcome.ok && fsOutcome.value) return fsOutcome.value
  return null
}

async function saveTokenRecord(client: string, record: MetaPagesTokenRecord): Promise<void> {
  const fsOutcome = await withStorageFallback<void>({
    op: 'metaPagesTokenSave',
    opType: 'write',
    client,
    filesystem: async () => {
      const dir = getIntegrationsDir(client)
      await mkdir(dir, { recursive: true })
      await writeFile(tokenPath(client), JSON.stringify(record, null, 2), {
        encoding: 'utf-8',
        mode: 0o600,
      })
      return
    },
  })

  if (!fsOutcome.ok && !isPostgresStorageEnabled()) return

  if (isPostgresStorageEnabled()) {
    await withStorageFallback({
      op: 'metaPagesTokenSave',
      opType: 'write',
      client,
      postgres: async () => {
        await saveTokenInDb(client, META_PAGES_TOKEN_PLATFORM, record)
        return
      },
    })
  }
}

export function getMetaPagesOAuthRedirectUri(publicUrl: string): string {
  const configured = process.env.META_PAGES_OAUTH_REDIRECT_URI ?? process.env.NXFLO_META_PAGES_OAUTH_REDIRECT_URI
  if (configured?.trim()) return configured.trim()
  return `${publicUrl.replace(/\/+$/, '')}/api/integrations/meta-pages/callback`
}

export function getMetaPagesAuthUrl(state: string, redirectUri: string): string {
  const cfg = getMetaPagesConfig()
  const params = new URLSearchParams({
    client_id: cfg.appId,
    redirect_uri: redirectUri,
    state,
    scope: SCOPES.join(','),
    response_type: 'code',
  })
  return `${META_OAUTH_URL}?${params.toString()}`
}

/**
 * On OAuth callback, exchange the code for a long-lived user token, then
 * list pages the user manages along with each page's dedicated long-lived
 * page access token. Also fetch any linked IG Business accounts so we know
 * which pages can publish to Instagram.
 */
export async function exchangeMetaPagesCode(
  client: string,
  code: string,
  redirectUri: string,
): Promise<MetaPagesConnectionStatus> {
  const cfg = getMetaPagesConfig()

  const tokenRes = await fetch(META_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cfg.appId,
      client_secret: cfg.appSecret,
      redirect_uri: redirectUri,
      code,
    }),
  })
  if (!tokenRes.ok) {
    const body = await tokenRes.text()
    throw new Error(`Meta token exchange failed: ${body}`)
  }
  const tokenData = await tokenRes.json() as { access_token: string; expires_in?: number }
  if (!tokenData.access_token) throw new Error('Meta did not return an access token.')

  const longLivedRes = await fetch(META_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'fb_exchange_token',
      client_id: cfg.appId,
      client_secret: cfg.appSecret,
      fb_exchange_token: tokenData.access_token,
    }),
  })
  let userAccessToken = tokenData.access_token
  if (longLivedRes.ok) {
    const longLivedData = await longLivedRes.json() as { access_token: string }
    if (longLivedData.access_token) userAccessToken = longLivedData.access_token
  }

  const meRes = await fetch(`${META_GRAPH_URL}/me?${new URLSearchParams({ fields: 'id,name' })}`, {
    headers: { Authorization: `Bearer ${userAccessToken}` },
    signal: AbortSignal.timeout(15_000),
  })
  const me = meRes.ok ? await meRes.json() as { id?: string; name?: string } : {}

  const pagesRes = await fetch(
    `${META_GRAPH_URL}/me/accounts?${new URLSearchParams({
      fields: 'id,name,access_token,category,instagram_business_account{id,username}',
      limit: '100',
    })}`,
    { headers: { Authorization: `Bearer ${userAccessToken}` }, signal: AbortSignal.timeout(15_000) },
  )
  if (!pagesRes.ok) {
    const body = await pagesRes.text()
    throw new Error(`Meta /me/accounts failed: ${body}`)
  }
  const pagesData = await pagesRes.json() as {
    data?: Array<{
      id: string
      name?: string
      access_token: string
      category?: string
      instagram_business_account?: { id: string; username?: string }
    }>
  }
  const pages: MetaPageAccount[] = (pagesData.data ?? []).map(p => ({
    pageId: p.id,
    pageName: p.name ?? p.id,
    pageAccessToken: p.access_token,
    category: p.category,
    igUserId: p.instagram_business_account?.id,
    igUsername: p.instagram_business_account?.username,
  }))

  if (pages.length === 0) {
    throw new Error('No Facebook Pages found for this user. Connect a Page first, or re-authorize with Page permissions.')
  }

  const now = new Date().toISOString()
  const record: MetaPagesTokenRecord = {
    userAccessToken,
    userId: me.id,
    userName: me.name,
    pages,
    activePageId: pages[0]?.pageId,
    connectedAt: now,
    updatedAt: now,
  }
  await saveTokenRecord(client, record)

  return {
    connected: true,
    userId: me.id,
    userName: me.name,
    pages: pages.map(p => ({
      pageId: p.pageId,
      pageName: p.pageName,
      category: p.category,
      igUserId: p.igUserId,
      igUsername: p.igUsername,
    })),
    activePageId: record.activePageId,
    connectedAt: now,
    updatedAt: now,
  }
}

export async function getMetaPagesConnectionStatus(client: string): Promise<MetaPagesConnectionStatus> {
  const record = await loadTokenRecord(client)
  if (!record?.userAccessToken) return { connected: false }
  return {
    connected: true,
    userId: record.userId,
    userName: record.userName,
    pages: record.pages.map(p => ({
      pageId: p.pageId,
      pageName: p.pageName,
      category: p.category,
      igUserId: p.igUserId,
      igUsername: p.igUsername,
    })),
    activePageId: record.activePageId,
    connectedAt: record.connectedAt,
    updatedAt: record.updatedAt,
  }
}

export async function disconnectMetaPages(client: string): Promise<boolean> {
  let deleted = false
  const fsOutcome = await withStorageFallback<boolean>({
    op: 'metaPagesTokenDelete',
    opType: 'delete',
    client,
    filesystem: async () => {
      try {
        await unlink(tokenPath(client))
        return true
      } catch (error) {
        const fsError = error as NodeJS.ErrnoException
        if (fsError?.code === 'ENOENT') return false
        throw error
      }
    },
  })
  if (fsOutcome.ok && fsOutcome.value) deleted = true

  if (isPostgresStorageEnabled()) {
    const pgOutcome = await withStorageFallback<boolean>({
      op: 'metaPagesTokenDelete',
      opType: 'delete',
      client,
      postgres: async () => {
        return deleteTokenFromDb(client, META_PAGES_TOKEN_PLATFORM)
      },
    })
    if (pgOutcome.ok && pgOutcome.value) deleted = true
  }
  return deleted
}

export async function setActivePageId(client: string, pageId: string): Promise<MetaPagesConnectionStatus> {
  const record = await loadTokenRecord(client)
  if (!record) throw new Error('Meta Pages is not connected for this workspace.')
  const match = record.pages.find(p => p.pageId === pageId)
  if (!match) throw new Error(`Page ${pageId} is not linked to this workspace.`)
  record.activePageId = pageId
  record.updatedAt = new Date().toISOString()
  await saveTokenRecord(client, record)
  return getMetaPagesConnectionStatus(client)
}

/**
 * Internal: resolve the active page record (pageAccessToken + igUserId) for publishing.
 * Session 2 uses this; exported here so it's ready to wire.
 */
export async function getActivePage(client: string): Promise<MetaPageAccount> {
  const record = await loadTokenRecord(client)
  if (!record) throw new Error('Meta Pages is not connected for this workspace.')
  const pageId = record.activePageId ?? record.pages[0]?.pageId
  if (!pageId) throw new Error('No active Page selected for this workspace.')
  const match = record.pages.find(p => p.pageId === pageId)
  if (!match) throw new Error(`Active page ${pageId} not found in token record.`)
  return match
}

// ── Publishing ────────────────────────────────────────────────────────────

export interface PublishResult {
  target: 'facebook' | 'instagram'
  id: string
  permalink?: string
}

export interface PublishInput {
  imageUrl: string
  caption: string
  targets: Array<'facebook' | 'instagram'>
}

async function graphPost(path: string, body: Record<string, string>): Promise<unknown> {
  const res = await fetch(`${META_GRAPH_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
    signal: AbortSignal.timeout(30_000),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`Graph POST ${path} failed (${res.status}): ${text}`)
  try { return JSON.parse(text) } catch { throw new Error(`Graph POST ${path} returned non-JSON: ${text}`) }
}

/**
 * Publish a photo to the active Facebook Page. `imageUrl` must be a public URL
 * that Facebook can fetch server-side.
 */
export async function publishPagePhoto(
  client: string,
  imageUrl: string,
  caption: string,
): Promise<PublishResult> {
  const page = await getActivePage(client)
  const data = await graphPost(`/${page.pageId}/photos`, {
    url: imageUrl,
    caption,
    published: 'true',
    access_token: page.pageAccessToken,
  }) as { id?: string; post_id?: string }
  const postId = data.post_id ?? data.id
  if (!postId) throw new Error(`Facebook returned no post id: ${JSON.stringify(data)}`)
  return {
    target: 'facebook',
    id: postId,
    permalink: `https://facebook.com/${postId}`,
  }
}

/**
 * Publish a photo to the Instagram Business account linked to the active Page.
 * Two-step: (1) create media container with image_url+caption, (2) publish container.
 */
export async function publishInstagramPhoto(
  client: string,
  imageUrl: string,
  caption: string,
): Promise<PublishResult> {
  const page = await getActivePage(client)
  if (!page.igUserId) {
    throw new Error(`Active Page ${page.pageId} has no linked Instagram Business account.`)
  }
  const container = await graphPost(`/${page.igUserId}/media`, {
    image_url: imageUrl,
    caption,
    access_token: page.pageAccessToken,
  }) as { id?: string }
  if (!container.id) throw new Error(`Instagram container creation returned no id: ${JSON.stringify(container)}`)

  const published = await graphPost(`/${page.igUserId}/media_publish`, {
    creation_id: container.id,
    access_token: page.pageAccessToken,
  }) as { id?: string }
  if (!published.id) throw new Error(`Instagram publish returned no id: ${JSON.stringify(published)}`)

  const permalinkRes = await fetch(
    `${META_GRAPH_URL}/${published.id}?${new URLSearchParams({ fields: 'permalink', access_token: page.pageAccessToken })}`,
    { signal: AbortSignal.timeout(15_000) },
  )
  let permalink: string | undefined
  if (permalinkRes.ok) {
    const body = await permalinkRes.json() as { permalink?: string }
    permalink = body.permalink
  }
  return { target: 'instagram', id: published.id, permalink }
}

export async function publishMetaContent(client: string, input: PublishInput): Promise<PublishResult[]> {
  if (!input.imageUrl?.trim()) throw new Error('imageUrl required')
  if (!input.caption?.trim()) throw new Error('caption required')
  if (!input.targets?.length) throw new Error('targets must include facebook and/or instagram')

  const results: PublishResult[] = []
  for (const target of input.targets) {
    if (target === 'facebook') {
      results.push(await publishPagePhoto(client, input.imageUrl, input.caption))
    } else if (target === 'instagram') {
      results.push(await publishInstagramPhoto(client, input.imageUrl, input.caption))
    }
  }
  return results
}
