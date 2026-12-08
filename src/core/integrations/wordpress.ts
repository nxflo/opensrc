import { mkdir, readFile, writeFile, unlink } from 'fs/promises'
import { join } from 'path'
import { getClientDir } from '../memory/clientMemory.js'
import { assertPublicWebhookTarget } from './webhooks.js'

export interface WordPressCredentials {
  base_url: string
  username: string
  app_password: string
  api_root?: string
  connected_at?: string
  updated_at?: string
  site_name?: string
  scopes?: string[]
}

export interface WordPressConnectionStatus {
  connected: boolean
  baseUrl?: string
  username?: string
  siteName?: string
  userCapabilities?: { edit_pages?: boolean; manage_options?: boolean }
  connectedAt?: string
}

async function normalizePublicBaseUrl(raw: string): Promise<string> {
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed) throw new Error('WordPress base URL is required.')
  const parsed = new URL(trimmed)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('WordPress base URL must start with http:// or https://.')
  }
  parsed.pathname = parsed.pathname.replace(/\/+$/, '')
  const baseUrl = parsed.toString().replace(/\/+$/, '')
  await assertPublicWebhookTarget(baseUrl)
  return baseUrl
}

function credsPath(client: string): string {
  return join(getClientDir(client), 'integrations', 'wordpress.json')
}

export async function saveWordPressCredentials(client: string, creds: Omit<WordPressCredentials, 'connected_at' | 'updated_at'>): Promise<void> {
  const now = new Date().toISOString()
  const path = credsPath(client)
  const baseUrl = await normalizePublicBaseUrl(creds.base_url)
  await mkdir(join(getClientDir(client), 'integrations'), { recursive: true })
  const record: WordPressCredentials = {
    ...creds,
    base_url: baseUrl,
    api_root: `${baseUrl}/wp-json/wp/v2`,
    connected_at: now,
    updated_at: now,
  }
  await writeFile(path, JSON.stringify(record, null, 2), { mode: 0o600 })
}

export async function loadWordPressCredentials(client: string): Promise<WordPressCredentials | null> {
  try {
    const raw = await readFile(credsPath(client), 'utf-8')
    return JSON.parse(raw) as WordPressCredentials
  } catch {
    return null
  }
}

export async function deleteWordPressCredentials(client: string): Promise<boolean> {
  try {
    await unlink(credsPath(client))
    return true
  } catch {
    return false
  }
}

function authHeader(creds: WordPressCredentials): string {
  return 'Basic ' + Buffer.from(`${creds.username}:${creds.app_password}`).toString('base64')
}

async function wpFetch(creds: WordPressCredentials, path: string, init: RequestInit = {}): Promise<Response> {
  if (!path.startsWith('/') || path.startsWith('//')) throw new Error('Invalid WordPress API path.')
  const baseUrl = await normalizePublicBaseUrl(creds.base_url)
  const url = `${baseUrl}${path}`
  await assertPublicWebhookTarget(url)
  const headers = {
    Authorization: authHeader(creds),
    Accept: 'application/json',
    ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    ...(init.headers || {}),
  }
  return fetch(url, { ...init, headers, redirect: 'manual' })
}

export async function getWordPressConnectionStatus(client: string): Promise<WordPressConnectionStatus> {
  const creds = await loadWordPressCredentials(client)
  if (!creds) return { connected: false }
  try {
    const res = await wpFetch(creds, '/wp-json/wp/v2/users/me?context=edit')
    if (!res.ok) return { connected: false, baseUrl: creds.base_url, username: creds.username }
    const data = await res.json() as { name?: string; capabilities?: Record<string, boolean> }
    const settingsRes = await wpFetch(creds, '/wp-json/wp/v2/settings')
    const settings = settingsRes.ok ? await settingsRes.json() as { title?: string } : { title: undefined }
    return {
      connected: true,
      baseUrl: creds.base_url,
      username: creds.username,
      siteName: settings.title,
      userCapabilities: {
        edit_pages: data.capabilities?.edit_pages,
        manage_options: data.capabilities?.manage_options,
      },
      connectedAt: creds.connected_at,
    }
  } catch {
    return { connected: false, baseUrl: creds.base_url, username: creds.username }
  }
}

export interface WordPressPage {
  id: number
  slug: string
  link: string
  title: string
  status: string
  type: string
  modified?: string
}

export async function listWordPressPages(client: string, opts: { type?: 'pages' | 'posts'; perPage?: number; search?: string } = {}): Promise<WordPressPage[]> {
  const creds = await loadWordPressCredentials(client)
  if (!creds) throw new Error('WordPress not connected for this workspace.')
  const type = opts.type ?? 'pages'
  const per = Math.min(100, Math.max(1, opts.perPage ?? 50))
  const q = new URLSearchParams({ per_page: String(per), _fields: 'id,slug,link,title,status,type,modified' })
  if (opts.search) q.set('search', opts.search)
  const res = await wpFetch(creds, `/wp-json/wp/v2/${type}?${q.toString()}`)
  if (!res.ok) throw new Error(`WP ${res.status}: ${await res.text().catch(() => res.statusText)}`)
  const raw = await res.json() as Array<{ id: number; slug: string; link: string; title: { rendered: string }; status: string; type: string; modified?: string }>
  return raw.map(p => ({ id: p.id, slug: p.slug, link: p.link, title: p.title?.rendered ?? '', status: p.status, type: p.type, modified: p.modified }))
}

export interface WordPressPageFull {
  id: number
  slug: string
  link: string
  title: string
  status: string
  type: string
  content: string
  modified?: string
}

export async function getWordPressPage(client: string, idOrSlug: string | number, type: 'pages' | 'posts' = 'pages'): Promise<WordPressPageFull> {
  const creds = await loadWordPressCredentials(client)
  if (!creds) throw new Error('WordPress not connected for this workspace.')
  const path = typeof idOrSlug === 'number' || /^\d+$/.test(String(idOrSlug))
    ? `/wp-json/wp/v2/${type}/${idOrSlug}?context=edit`
    : `/wp-json/wp/v2/${type}?slug=${encodeURIComponent(String(idOrSlug))}&context=edit`
  const res = await wpFetch(creds, path)
  if (!res.ok) throw new Error(`WP ${res.status}: ${await res.text().catch(() => res.statusText)}`)
  const data = await res.json() as unknown
  const obj = Array.isArray(data) ? data[0] : data
  if (!obj) throw new Error('WordPress page not found.')
  const p = obj as { id: number; slug: string; link: string; title: { rendered: string }; status: string; type: string; content: { raw?: string; rendered?: string }; modified?: string }
  return {
    id: p.id, slug: p.slug, link: p.link, title: p.title?.rendered ?? '',
    status: p.status, type: p.type, content: p.content?.raw ?? p.content?.rendered ?? '', modified: p.modified,
  }
}

export async function updateWordPressPage(
  client: string,
  id: number,
  updates: { content?: string; title?: string; status?: 'publish' | 'draft' | 'private' | 'pending' },
  type: 'pages' | 'posts' = 'pages',
): Promise<{ id: number; link: string; modified: string }> {
  const creds = await loadWordPressCredentials(client)
  if (!creds) throw new Error('WordPress not connected for this workspace.')
  const res = await wpFetch(creds, `/wp-json/wp/v2/${type}/${id}?context=edit`, {
    method: 'POST',
    body: JSON.stringify(updates),
  })
  if (!res.ok) throw new Error(`WP ${res.status}: ${await res.text().catch(() => res.statusText)}`)
  const data = await res.json() as { id: number; link: string; modified: string }
  return { id: data.id, link: data.link, modified: data.modified }
}

export interface SchemaAuditRow {
  url: string
  status: number
  faqPageCount: number
  howToCount: number
  productCount: number
  articleCount: number
  jsonLdBlocks: number
}

export async function auditSchemaAcrossSite(client: string, opts: { maxUrls?: number } = {}): Promise<{ rows: SchemaAuditRow[]; duplicates: SchemaAuditRow[]; scanned: number }> {
  const creds = await loadWordPressCredentials(client)
  if (!creds) throw new Error('WordPress not connected for this workspace.')
  const baseUrl = creds.base_url.replace(/\/+$/, '')
  const limit = Math.min(500, Math.max(1, opts.maxUrls ?? 200))

  const sitemapUrls = [
    `${baseUrl}/sitemap_index.xml`,
    `${baseUrl}/wp-sitemap.xml`,
    `${baseUrl}/sitemap.xml`,
  ]

  let allUrls: string[] = []
  for (const sm of sitemapUrls) {
    try {
      const res = await fetch(sm, { headers: { Accept: 'application/xml' } })
      if (!res.ok) continue
      const xml = await res.text()
      const childSitemaps = Array.from(xml.matchAll(/<sitemap>[\s\S]*?<loc>([^<]+)<\/loc>/g)).map(m => m[1])
      if (childSitemaps.length > 0) {
        for (const cs of childSitemaps) {
          try {
            const sub = await fetch(cs)
            if (!sub.ok) continue
            const subXml = await sub.text()
            const urls = Array.from(subXml.matchAll(/<url>[\s\S]*?<loc>([^<]+)<\/loc>/g)).map(m => m[1])
            allUrls.push(...urls)
          } catch { /* noop */ }
        }
      } else {
        const urls = Array.from(xml.matchAll(/<url>[\s\S]*?<loc>([^<]+)<\/loc>/g)).map(m => m[1])
        allUrls.push(...urls)
      }
      if (allUrls.length > 0) break
    } catch { /* try next */ }
  }

  allUrls = Array.from(new Set(allUrls)).slice(0, limit)
  const rows: SchemaAuditRow[] = []
  const concurrency = 6
  let idx = 0
  async function worker(): Promise<void> {
    while (idx < allUrls.length) {
      const i = idx++
      const url = allUrls[i]
      try {
        const res = await fetch(url, { headers: { 'User-Agent': 'nxflo-audit/1.0' } })
        const body = await res.text()
        const jsonLd = Array.from(body.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g))
        const faqPageCount = (body.match(/"@type"\s*:\s*"FAQPage"/g) ?? []).length
        const howToCount = (body.match(/"@type"\s*:\s*"HowTo"/g) ?? []).length
        const productCount = (body.match(/"@type"\s*:\s*"Product"/g) ?? []).length
        const articleCount = (body.match(/"@type"\s*:\s*"(?:Article|BlogPosting|NewsArticle)"/g) ?? []).length
        rows.push({ url, status: res.status, faqPageCount, howToCount, productCount, articleCount, jsonLdBlocks: jsonLd.length })
      } catch {
        rows.push({ url, status: 0, faqPageCount: 0, howToCount: 0, productCount: 0, articleCount: 0, jsonLdBlocks: 0 })
      }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()))
  const duplicates = rows.filter(r => r.faqPageCount > 1 || r.howToCount > 1 || r.productCount > 1)
  return { rows, duplicates, scanned: allUrls.length }
}

export async function purgeSiteGroundCache(client: string): Promise<{ ok: boolean; status: number; message?: string }> {
  const creds = await loadWordPressCredentials(client)
  if (!creds) throw new Error('WordPress not connected for this workspace.')
  const res = await wpFetch(creds, '/wp-json/siteground-optimizer/v1/purge-cache', { method: 'POST' })
  if (res.ok) return { ok: true, status: res.status }
  return { ok: false, status: res.status, message: await res.text().catch(() => res.statusText) }
}
