#!/usr/bin/env bun
import { createSign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Pool } from 'pg'

interface CliOptions {
  windowHours: number
  threshold: number
  json: boolean
}

interface ServiceAccountKey {
  client_email: string
  private_key: string
  token_uri?: string
}

function usage(): void {
  console.log(`Usage:
  bun run scripts/verify-form-leak.ts [--window-hours N] [--threshold N] [--json]

Env:
  GA4_PROPERTY_ID       Numeric GA4 property id (required).
  GA4_SA_KEY            JSON service-account key. Either the raw JSON, the
                        base64-encoded JSON, or an absolute path to a key file.
  NXFLO_PG_DSN          Postgres DSN. PGHOST/PGUSER/PGPASSWORD/PGDATABASE also
                        recognized if DSN is not set.

Exits 0 if (GA4 form_submit count) - (nxflo_lead_dispositions count) <= threshold.
Exits 1 if the delta exceeds threshold (lead leak).
Exits 2 on configuration / fetch errors (cannot make a verdict).
`)
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = { windowHours: 1, threshold: 2, json: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') { usage(); process.exit(0) }
    if (arg === '--json') { opts.json = true; continue }
    if (arg === '--window-hours') { opts.windowHours = Number(argv[++i]); continue }
    if (arg === '--threshold') { opts.threshold = Number(argv[++i]); continue }
    throw new Error(`Unknown argument: ${arg}`)
  }
  if (!Number.isFinite(opts.windowHours) || opts.windowHours <= 0) {
    throw new Error('--window-hours must be a positive number.')
  }
  if (!Number.isFinite(opts.threshold) || opts.threshold < 0) {
    throw new Error('--threshold must be >= 0.')
  }
  return opts
}

function loadServiceAccountKey(): ServiceAccountKey {
  const raw = process.env.GA4_SA_KEY
  if (!raw) throw new Error('GA4_SA_KEY env var is required.')
  let text = raw.trim()
  // Path → file
  if (text.startsWith('/') || text.startsWith('./') || text.startsWith('~/')) {
    text = readFileSync(text.replace(/^~\//, `${process.env.HOME}/`), 'utf8')
  } else if (!text.startsWith('{')) {
    // Probably base64
    try { text = Buffer.from(text, 'base64').toString('utf8') } catch { /* fall through */ }
  }
  const parsed = JSON.parse(text) as ServiceAccountKey
  if (!parsed.client_email || !parsed.private_key) {
    throw new Error('GA4_SA_KEY missing client_email or private_key.')
  }
  return parsed
}

function base64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input) : input
  return buf.toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
}

async function mintAccessToken(key: ServiceAccountKey, scope: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const claims = base64Url(JSON.stringify({
    iss: key.client_email,
    scope,
    aud: key.token_uri ?? 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  }))
  const signer = createSign('RSA-SHA256')
  signer.update(`${header}.${claims}`)
  const signature = base64Url(signer.sign(key.private_key))
  const assertion = `${header}.${claims}.${signature}`

  const res = await fetch(key.token_uri ?? 'https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString(),
  })
  const data = await res.json().catch(() => ({})) as Record<string, unknown>
  if (!res.ok || typeof data.access_token !== 'string') {
    throw new Error(`Token exchange failed: HTTP ${res.status} ${JSON.stringify(data).slice(0, 200)}`)
  }
  return data.access_token
}

async function fetchGa4FormSubmitCount(propertyId: string, accessToken: string, windowHours: number): Promise<number> {
  // dateHour dimension lets us slice today's data per hour; sum the rows
  // whose dateHour falls inside the window.
  const res = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      dateRanges: [{ startDate: 'today', endDate: 'today' }],
      dimensions: [{ name: 'dateHour' }],
      metrics: [{ name: 'eventCount' }],
      dimensionFilter: { filter: { fieldName: 'eventName', stringFilter: { value: 'form_submit' } } },
      limit: 24,
      keepEmptyRows: false,
    }),
  })
  const data = await res.json().catch(() => ({})) as Record<string, unknown>
  if (!res.ok) throw new Error(`GA4 runReport failed: HTTP ${res.status} ${JSON.stringify(data).slice(0, 200)}`)
  const rows = Array.isArray(data.rows) ? data.rows as Array<Record<string, unknown>> : []
  const cutoffMs = Date.now() - windowHours * 60 * 60 * 1000
  let total = 0
  for (const row of rows) {
    const dimVal = (row.dimensionValues as Array<{ value?: string }> | undefined)?.[0]?.value ?? ''
    // dateHour is "YYYYMMDDHH" in the property's reporting timezone.
    const ts = parseDateHour(dimVal)
    if (ts === null || ts < cutoffMs) continue
    const metricVal = (row.metricValues as Array<{ value?: string }> | undefined)?.[0]?.value ?? '0'
    total += Number(metricVal) || 0
  }
  return total
}

function parseDateHour(raw: string): number | null {
  if (!/^\d{10}$/.test(raw)) return null
  const year = Number(raw.slice(0, 4))
  const month = Number(raw.slice(4, 6)) - 1
  const day = Number(raw.slice(6, 8))
  const hour = Number(raw.slice(8, 10))
  // Property tz is unknown to us here; approximate via local time. The window
  // is fuzzy by design (smoke check, not accounting), so ±tz drift is fine.
  return new Date(year, month, day, hour).getTime()
}

async function fetchDbCount(pool: Pool, windowHours: number): Promise<number> {
  const result = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count
       FROM nxflo_lead_dispositions
      WHERE COALESCE(submitted_at, created_at) > NOW() - ($1::int * INTERVAL '1 hour')
        AND source <> 'deploy_smoke'`,
    [windowHours],
  )
  return Number(result.rows[0]?.count ?? 0)
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2))
  const propertyId = process.env.GA4_PROPERTY_ID?.trim()
  if (!propertyId) throw new Error('GA4_PROPERTY_ID env var is required.')

  const key = loadServiceAccountKey()
  const accessToken = await mintAccessToken(key, 'https://www.googleapis.com/auth/analytics.readonly')
  const ga4Count = await fetchGa4FormSubmitCount(propertyId, accessToken, opts.windowHours)

  const pool = new Pool({
    connectionString: process.env.NXFLO_PG_DSN ?? process.env.DATABASE_URL,
  })
  let dbCount: number
  try {
    dbCount = await fetchDbCount(pool, opts.windowHours)
  } finally {
    await pool.end()
  }

  const delta = ga4Count - dbCount
  const verdict = delta <= opts.threshold ? 'pass' : 'fail'
  const payload = {
    verdict,
    windowHours: opts.windowHours,
    threshold: opts.threshold,
    ga4FormSubmits: ga4Count,
    dbLeadDispositions: dbCount,
    delta,
  }
  if (opts.json) {
    console.log(JSON.stringify(payload, null, 2))
  } else {
    console.log(`GA4 form_submit (last ${opts.windowHours}h, dateHour-bucketed): ${ga4Count}`)
    console.log(`DB nxflo_lead_dispositions (last ${opts.windowHours}h, excl deploy_smoke): ${dbCount}`)
    console.log(`Delta: ${delta}  (threshold: ${opts.threshold})`)
    console.log(`Verdict: ${verdict.toUpperCase()}`)
  }
  process.exit(verdict === 'pass' ? 0 : 1)
}

main().catch(err => {
  console.error(`verify-form-leak.ts: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(2)
})
