import { describe, expect, test } from 'bun:test'

import {
  normalizePixelEvent,
  sha256Hex,
  type PixelEventInsert,
} from '../src/core/storage/postgres/pixelEvents.js'
import { normalizeClientKey } from '../src/core/storage/postgres/connection.js'
import {
  handlePixelRoute,
  isPixelRoute,
  parsePixelBatch,
  type PixelRouteDeps,
} from '../src/apps/daemon/routes/pixel.js'

const SERVER = { client: 'Acme_Co', ip: '203.0.113.9', userAgent: 'UA/1.0' }

function validEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    eventId: 'evt-1',
    eventType: 'pageview',
    visitorId: 'v-1',
    sessionId: 's-1',
    occurredAt: '2026-09-01T12:00:00.000Z',
    pageUrl: 'https://example.com/decks?utm_source=google',
    referrer: 'https://www.google.com/',
    ...overrides,
  }
}

describe('normalizePixelEvent', () => {
  test('normalizes a valid event with server enrichment', () => {
    const row = normalizePixelEvent(validEvent(), SERVER)
    expect(row).not.toBeNull()
    // Compare through the same normalizer the code uses — another test file
    // mock.modules the connection module process-globally (known bun leak),
    // so a literal expectation here is order-dependent.
    expect(row?.client).toBe(normalizeClientKey('Acme_Co'))
    expect(row?.eventType).toBe('pageview')
    expect(row?.pageHostname).toBe('example.com')
    expect(row?.referrerHostname).toBe('www.google.com')
    expect(row?.ip).toBe('203.0.113.9')
    expect(row?.ipSha256).toBe(sha256Hex('203.0.113.9'))
  })

  test('rejects structurally unusable events', () => {
    expect(normalizePixelEvent(null, SERVER)).toBeNull()
    expect(normalizePixelEvent(validEvent({ eventId: '' }), SERVER)).toBeNull()
    expect(normalizePixelEvent(validEvent({ eventType: 'not-a-type' }), SERVER)).toBeNull()
    expect(normalizePixelEvent(validEvent({ occurredAt: 'yesterday-ish' }), SERVER)).toBeNull()
  })

  test('accepts only well-formed sha256 identity hashes', () => {
    const good = 'a'.repeat(64)
    const row = normalizePixelEvent(
      validEvent({ emailSha256: good.toUpperCase(), phoneSha256: 'plain@email.com' }),
      SERVER,
    )
    expect(row?.emailSha256).toBe(good)
    // A plaintext value must never land in a hash column.
    expect(row?.phoneSha256).toBeNull()
  })

  test('captures plaintext contact identity with phone sanity checks', () => {
    const row = normalizePixelEvent(
      validEvent({ contactName: '  Pat Example ', contactPhone: '(480) 555-0100' }),
      SERVER,
    )
    expect(row?.contactName).toBe('Pat Example')
    expect(row?.contactPhone).toBe('(480) 555-0100'.replace(/[^\d+]/g, ''))
    // Server backfills the phone hash when the browser's async hash lost the
    // race to page unload.
    expect(row?.phoneSha256).toBe(sha256Hex('4805550100'))
    // Field noise never lands as a phone.
    expect(normalizePixelEvent(validEvent({ contactPhone: 'n/a' }), SERVER)?.contactPhone).toBeNull()
    expect(normalizePixelEvent(validEvent({ contactPhone: '123' }), SERVER)?.contactPhone).toBeNull()
  })

  test('browser-sent phone hash wins over the server backfill', () => {
    const browserHash = 'b'.repeat(64)
    const row = normalizePixelEvent(
      validEvent({ contactPhone: '4805550100', phoneSha256: browserHash }),
      SERVER,
    )
    expect(row?.phoneSha256).toBe(browserHash)
  })

  test('geo-enriches from a public ip and skips private ranges', () => {
    // 8.8.8.8 is in every GeoLite2 snapshot; exact city varies by DB build,
    // so assert country + coordinates exist rather than a literal city.
    const geoRow = normalizePixelEvent(validEvent(), { ...SERVER, ip: '8.8.8.8' })
    expect(geoRow?.geoCountry).toBe('US')
    expect(typeof geoRow?.geoLat).toBe('number')
    expect(typeof geoRow?.geoLng).toBe('number')
    const privateRow = normalizePixelEvent(validEvent(), { ...SERVER, ip: '192.168.1.10' })
    expect(privateRow?.geoCountry).toBeNull()
    expect(privateRow?.geoLat).toBeNull()
  })

  test('falls back to UA-string os when the browser sent none', () => {
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'
    const row = normalizePixelEvent(validEvent(), { ...SERVER, userAgent: iphone })
    expect(row?.os).toBe('iOS')
    const explicit = normalizePixelEvent(validEvent({ os: 'Android' }), { ...SERVER, userAgent: iphone })
    expect(explicit?.os).toBe('Android')
  })

  test('unknown ip stays null and is never hashed', () => {
    const row = normalizePixelEvent(validEvent(), { ...SERVER, ip: 'unknown' })
    expect(row?.ip).toBeNull()
    expect(row?.ipSha256).toBeNull()
  })

  test('caps oversized text fields', () => {
    const row = normalizePixelEvent(validEvent({ pageTitle: 'x'.repeat(9000) }), SERVER)
    expect(row?.pageTitle?.length).toBe(256)
  })

  test('coerces numeric and boolean behavior fields', () => {
    const row = normalizePixelEvent(
      validEvent({
        eventType: 'engagement',
        scrollDepthPct: '55',
        activeTimeMs: 1234.9,
        exitIntent: true,
        touchSupport: 'yes',
      }),
      SERVER,
    )
    expect(row?.scrollDepthPct).toBe(55)
    expect(row?.activeTimeMs).toBe(1234)
    expect(row?.exitIntent).toBe(true)
    // Non-boolean input to a boolean column is dropped, not truthy-coerced.
    expect(row?.touchSupport).toBeNull()
  })
})

describe('parsePixelBatch', () => {
  test('requires a slug-safe client and a non-empty events array', () => {
    expect(parsePixelBatch({ client: 'acme', events: [validEvent()] })?.client).toBe('acme')
    expect(parsePixelBatch({ client: 'Acme', events: [validEvent()] })?.client).toBe('acme')
    expect(parsePixelBatch({ client: '../etc', events: [validEvent()] })).toBeNull()
    expect(parsePixelBatch({ client: 'acme', events: [] })).toBeNull()
    expect(parsePixelBatch({ events: [validEvent()] })).toBeNull()
    expect(parsePixelBatch([validEvent()])).toBeNull()
  })
})

interface DepsFixture {
  deps: PixelRouteDeps
  saved: PixelEventInsert[][]
  logged: Array<{ level: string; event: string }>
}

function makeDeps(overrides: Partial<PixelRouteDeps> = {}): DepsFixture {
  const saved: PixelEventInsert[][] = []
  const logged: Array<{ level: string; event: string }> = []
  const deps: PixelRouteDeps = {
    sendJson: (data, status = 200) => Response.json(data as never, { status }),
    sendCorsJson: (_req, data, status = 200) => Response.json(data as never, { status }),
    corsPreflight: () => new Response(null, { status: 204 }),
    requestIp: () => '198.51.100.7',
    isRateLimited: () => false,
    logEvent: (level, event) => logged.push({ level, event }),
    saveEvents: async (rows) => {
      saved.push(rows)
      return rows.length
    },
    // Stubbed so route tests never resolve real workspaces (FS/PG I/O).
    clientExists: async () => true,
    ...overrides,
  }
  return { deps, saved, logged }
}

function post(body: unknown): Request {
  return new Request('https://app.example.com/api/pixel/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'UA/2.0' },
    body: JSON.stringify(body),
  })
}

describe('handlePixelRoute', () => {
  test('route matching', () => {
    expect(isPixelRoute('/api/pixel/events')).toBe(true)
    expect(isPixelRoute('/api/pixel')).toBe(false)
  })

  test('answers preflight and rejects non-POST', async () => {
    const { deps } = makeDeps()
    const preflight = await handlePixelRoute(
      '/api/pixel/events',
      new Request('https://x.test/api/pixel/events', { method: 'OPTIONS' }),
      deps,
    )
    expect(preflight?.status).toBe(204)
    const get = await handlePixelRoute(
      '/api/pixel/events',
      new Request('https://x.test/api/pixel/events'),
      deps,
    )
    expect(get?.status).toBe(405)
  })

  test('rate limit returns 429 before body parsing', async () => {
    const { deps } = makeDeps({ isRateLimited: () => true })
    const res = await handlePixelRoute('/api/pixel/events', post({}), deps)
    expect(res?.status).toBe(429)
  })

  test('accepts a valid batch, enriches, and saves in the background', async () => {
    const { deps, saved } = makeDeps()
    const res = await handlePixelRoute(
      '/api/pixel/events',
      post({ client: 'acme', events: [validEvent(), validEvent({ eventId: 'evt-2' })] }),
      deps,
    )
    expect(res?.status).toBe(202)
    expect(await res?.json()).toEqual({ ok: true, accepted: 2 })
    // fire-and-forget write has been handed off synchronously
    expect(saved).toHaveLength(1)
    expect(saved[0]).toHaveLength(2)
    expect(saved[0]?.[0]?.userAgent).toBe('UA/2.0')
    expect(saved[0]?.[0]?.ipSha256).toBe(sha256Hex('198.51.100.7'))
  })

  test('drops invalid events and 400s when none survive', async () => {
    const { deps } = makeDeps()
    const res = await handlePixelRoute(
      '/api/pixel/events',
      post({ client: 'acme', events: [{ junk: true }] }),
      deps,
    )
    expect(res?.status).toBe(400)
  })

  test('without Postgres there is no store: the batch is acknowledged, nothing is looked up, saved or logged', async () => {
    const names = ['NXFLO_PG_DSN', 'DATABASE_URL', 'PGHOST', 'PGDATABASE'] as const
    const previous = names.map((name) => process.env[name])
    for (const name of names) delete process.env[name]
    let lookups = 0
    try {
      const { deps, logged } = makeDeps({
        saveEvents: undefined,
        clientExists: async () => {
          lookups += 1
          return false
        },
      })
      const res = await handlePixelRoute(
        '/api/pixel/events',
        post({ client: 'ghost', events: [validEvent()] }),
        deps,
      )
      expect(res?.status).toBe(202)
      expect(await res?.json()).toEqual({ ok: true, accepted: 0 })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(lookups).toBe(0)
      expect(logged).toEqual([])
    } finally {
      names.forEach((name, i) => {
        const value = previous[i]
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      })
    }
  })

  test('a failing save logs and never rejects the request', async () => {
    const { deps, logged } = makeDeps({
      saveEvents: async () => {
        throw new Error('pg down')
      },
    })
    const res = await handlePixelRoute(
      '/api/pixel/events',
      post({ client: 'acme', events: [validEvent()] }),
      deps,
    )
    expect(res?.status).toBe(202)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(logged.some((l) => l.event === 'pixel_events_save_failed')).toBe(true)
  })

  test('oversized declared body is rejected', async () => {
    const { deps } = makeDeps()
    const req = new Request('https://x.test/api/pixel/events', {
      method: 'POST',
      headers: { 'content-length': String(10 * 1024 * 1024) },
      body: '{}',
    })
    const res = await handlePixelRoute('/api/pixel/events', req, deps)
    expect(res?.status).toBe(413)
  })

  test('unknown client is logged but accepted while enforcement is off', async () => {
    const { deps, saved, logged } = makeDeps({ clientExists: async () => false })
    const res = await handlePixelRoute('/api/pixel/events', post({ client: 'ghost', events: [validEvent()] }), deps)
    expect(res?.status).toBe(202)
    expect(saved).toHaveLength(1)
    expect(logged).toContainEqual({ level: 'warn', event: 'pixel_unknown_client' })
  })

  test('unknown client is rejected when the enforcement flag is on', async () => {
    process.env.NXFLO_PIXEL_CLIENT_ENFORCEMENT = '1'
    try {
      const { deps, saved } = makeDeps({ clientExists: async () => false })
      const res = await handlePixelRoute('/api/pixel/events', post({ client: 'ghost', events: [validEvent()] }), deps)
      expect(res?.status).toBe(403)
      expect(saved).toHaveLength(0)
    } finally {
      delete process.env.NXFLO_PIXEL_CLIENT_ENFORCEMENT
    }
  })

  test('a throwing existence check fails open', async () => {
    process.env.NXFLO_PIXEL_CLIENT_ENFORCEMENT = '1'
    try {
      const { deps, saved } = makeDeps({ clientExists: async () => { throw new Error('db blip') } })
      const res = await handlePixelRoute('/api/pixel/events', post({ client: 'acme', events: [validEvent()] }), deps)
      expect(res?.status).toBe(202)
      expect(saved).toHaveLength(1)
    } finally {
      delete process.env.NXFLO_PIXEL_CLIENT_ENFORCEMENT
    }
  })
})

describe('pixel status route', () => {
  const STATUS = { lastEventAt: '2026-09-02T05:00:00.000Z', events24h: 21, visitors24h: 8, formSubmits24h: 2 }

  function statusReq(): Request {
    return new Request('https://app.example.com/api/pixel/status', { method: 'GET' })
  }

  test('matches the route and 404s without auth wiring', async () => {
    expect(isPixelRoute('/api/pixel/status')).toBe(true)
    const { deps } = makeDeps()
    const res = await handlePixelRoute('/api/pixel/status', statusReq(), deps)
    expect(res?.status).toBe(404)
  })

  test('unauthenticated requests get the unauthorized response', async () => {
    const { deps } = makeDeps({
      getWorkspaceAuthContext: async () => null,
      unauthorized: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
    })
    const res = await handlePixelRoute('/api/pixel/status', statusReq(), deps)
    expect(res?.status).toBe(401)
  })

  test('authed requests get snippet + receiving status for their own workspace', async () => {
    const { deps } = makeDeps({
      getWorkspaceAuthContext: async () => ({ workspace: { client: 'acme' } }),
      unauthorized: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
      publicUrl: 'https://app.nxflo.io/',
      statusForClient: async (client) => {
        expect(client).toBe('acme')
        return STATUS
      },
    })
    const res = await handlePixelRoute('/api/pixel/status', statusReq(), deps)
    expect(res?.status).toBe(200)
    const body = await res?.json() as { client: string; snippet: string; status: typeof STATUS }
    expect(body.client).toBe('acme')
    expect(body.snippet).toBe('<script async src="https://app.nxflo.io/nxflo-pixel.js" data-client="acme"></script>')
    expect(body.status).toEqual(STATUS)
  })

  test('a failing status query degrades to zeros instead of erroring', async () => {
    const { deps, logged } = makeDeps({
      getWorkspaceAuthContext: async () => ({ workspace: { client: 'acme' } }),
      unauthorized: () => Response.json({ error: 'Unauthorized' }, { status: 401 }),
      statusForClient: async () => { throw new Error('db blip') },
    })
    const res = await handlePixelRoute('/api/pixel/status', statusReq(), deps)
    expect(res?.status).toBe(200)
    const body = await res?.json() as { status: { lastEventAt: string | null; events24h: number } }
    expect(body.status.lastEventAt).toBeNull()
    expect(logged).toContainEqual({ level: 'warn', event: 'pixel_status_failed' })
  })
})

// The SDK sends beacons as text/plain on purpose: application/json is not a CORS-safelisted
// content type, so an unload-time sendBeacon carrying it needs a preflight the browser never
// follows with the POST (found 2026-09-03: a client site's form_submit event vanished — OPTIONS 204,
// no POST). The route therefore parses the body as JSON regardless of the declared type.
describe('handlePixelRoute body parsing is content-type agnostic', () => {
  function postPlain(body: string): Request {
    return new Request('https://app.example.com/api/pixel/events', {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=UTF-8', 'user-agent': 'UA/2.0' },
      body,
    })
  }

  test('a text/plain beacon body is accepted exactly like application/json', async () => {
    const { deps, saved } = makeDeps()
    const batch = { client: 'acme', events: [validEvent(), validEvent({ eventId: 'evt-2' })] }
    const res = await handlePixelRoute('/api/pixel/events', postPlain(JSON.stringify(batch)), deps)
    expect(res?.status).toBe(202)
    expect(await res?.json()).toEqual({ ok: true, accepted: 2 })
    expect(saved).toHaveLength(1)
    expect(saved[0]).toHaveLength(2)
  })

  test('a text/plain body that is not JSON still 400s', async () => {
    const { deps } = makeDeps()
    const res = await handlePixelRoute('/api/pixel/events', postPlain('not json at all'), deps)
    expect(res?.status).toBe(400)
  })

  test('the SDK no longer declares application/json on its beacon or fetch', async () => {
    const src = await Bun.file(new URL('../src/apps/web/nxflo-pixel.js', import.meta.url)).text()
    expect(src).not.toContain("type: 'application/json'")
    expect(src).not.toContain("'Content-Type': 'application/json'")
    expect(src).toContain("text/plain;charset=UTF-8")
    expect(src).toContain("SDK_VERSION = '1.1.1'")
  })
})
