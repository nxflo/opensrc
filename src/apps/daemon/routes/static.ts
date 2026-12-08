import { existsSync } from 'fs'
import { readFile } from 'fs/promises'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'

interface StaticRouteDeps {
  serveHtml: (body: string | Buffer) => Response
  withHeaders: (res: Response) => Response
}

const WEB_DIST = findWebDist()

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.geojson': 'application/geo+json; charset=utf-8',
}

const PROBE_PATTERNS = /\.(php|asp|aspx|jsp|cgi|env|sql|bak|yml|yaml|xml|log|config|ini)$|\/\.(git|env|svn|htaccess|htpasswd)|\/wp-|phpinfo|_ignition|_profiler|__debug__|ckeditor|elfinder|vendor\//i

export function shouldServeStaticSpaFallback(pathname: string): boolean {
  if (isProbe(pathname)) return false
  return !pathname.includes('.')
}

export async function serveStaticAsset(
  pathname: string,
  deps: StaticRouteDeps,
): Promise<Response> {
  if (isProbe(pathname)) {
    return deps.withHeaders(new Response('Not found', { status: 404 }))
  }

  const safe = pathname === '/' ? '/index.html' : pathname
  const abs = join(WEB_DIST, safe.replace(/\.\./g, ''))
  if (!abs.startsWith(WEB_DIST)) return deps.withHeaders(new Response('Forbidden', { status: 403 }))

  if (!existsSync(abs)) {
    const index = join(WEB_DIST, 'index.html')
    if (existsSync(index) && shouldServeStaticSpaFallback(pathname)) {
      return deps.serveHtml(versionStaticAssetUrls(await readFile(index, 'utf8')))
    }
    return deps.withHeaders(new Response('Not found', { status: 404 }))
  }

  const ext = abs.match(/\.[^.]+$/)?.[0] ?? ''
  if (ext === '.html') return deps.serveHtml(versionStaticAssetUrls(await readFile(abs, 'utf8')))

  return deps.withHeaders(new Response(await readFile(abs), {
    headers: staticAssetHeadersForPath(abs),
  }))
}

export function staticAssetHeadersForPath(pathname: string): Record<string, string> {
  const ext = pathname.match(/\.[^.]+$/)?.[0] ?? ''
  const headers = {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Cache-Control': cacheHeaderForAsset(pathname),
  }
  if (pathname.endsWith('/nxflo-tracker.js') || pathname.endsWith('/nxflo-widget.js') || pathname.endsWith('/nxflo-pixel.js')) {
    return {
      ...headers,
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Timing-Allow-Origin': '*',
    }
  }
  return headers
}

export function versionStaticAssetUrls(html: string, version = staticAssetVersion()): string {
  const safeVersion = version.trim()
  if (!safeVersion) return html

  const encoded = encodeURIComponent(safeVersion)
  let next = html
  for (const asset of ['/tailwind.css', '/main.css', '/datalayer.js', '/nxflo-tracker.js', '/nxflo-widget.js', '/nxflo-pixel.js', '/main.js']) {
    next = next.replaceAll(`"${asset}"`, `"${asset}?v=${encoded}"`)
  }
  return next
}

function findWebDist(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, 'package.json'))) return join(dir, 'dist', 'web')
    dir = dirname(dir)
  }
  return join(process.cwd(), 'dist', 'web')
}

function cacheHeaderForAsset(abs: string): string {
  if (/-[a-z0-9]{8,}\.(js|css)$/.test(abs)) {
    return 'public, max-age=31536000, immutable'
  }
  if (/\/intel\/data\/[^/]+\/[^/]+\.geojson$/.test(abs)) {
    return 'public, max-age=604800, must-revalidate'
  }
  return 'no-store, must-revalidate'
}

function staticAssetVersion(): string {
  return process.env.NXFLO_ASSET_VERSION ?? process.env.K_REVISION ?? ''
}

function isProbe(pathname: string): boolean {
  return PROBE_PATTERNS.test(pathname)
}
