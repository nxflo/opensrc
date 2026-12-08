#!/usr/bin/env bun
// Tail recent errors from nxflo_error_log. PG-direct, no HTTP.
//
// Usage:
//   bun run scripts/errors-tail.ts                  # last 50, all statuses
//   bun run scripts/errors-tail.ts --limit 100      # more rows
//   bun run scripts/errors-tail.ts --since 1h       # 1h | 24h | 7d | ISO
//   bun run scripts/errors-tail.ts --route /api/... # one route
//   bun run scripts/errors-tail.ts --min-status 500 # only server errors
//   bun run scripts/errors-tail.ts --watch          # poll every 5s
//   bun run scripts/errors-tail.ts --json           # JSONL output
//
// Requires NXFLO_PG_DSN, DATABASE_URL, or PGHOST+PGDATABASE+PGUSER+PGPASSWORD.

import { getRecentErrors } from '../src/core/storage/postgresStorage.js'

type Flag = { limit?: number; since?: string; route?: string; minStatus?: number; watch?: boolean; json?: boolean }

function parseArgs(argv: string[]): Flag {
  const out: Flag = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    const next = argv[i + 1]
    switch (arg) {
      case '--limit': out.limit = Number(next); i++; break
      case '--since': out.since = next; i++; break
      case '--route': out.route = next; i++; break
      case '--min-status': out.minStatus = Number(next); i++; break
      case '--watch': out.watch = true; break
      case '--json': out.json = true; break
      case '--help':
      case '-h':
        console.log('bun run scripts/errors-tail.ts [--limit N] [--since 1h|24h|7d|ISO] [--route PATH] [--min-status 500] [--watch] [--json]')
        process.exit(0)
    }
  }
  return out
}

function resolveSince(since: string | undefined): string | undefined {
  if (!since) return undefined
  const match = /^(\d+)([hd])$/.exec(since.trim())
  if (match) {
    const n = Number(match[1])
    const ms = match[2] === 'h' ? n * 3600_000 : n * 86400_000
    return new Date(Date.now() - ms).toISOString()
  }
  // Allow ISO passthrough.
  const iso = new Date(since)
  if (!Number.isNaN(iso.getTime())) return iso.toISOString()
  throw new Error(`Invalid --since value: ${since}`)
}

const RESET = '\x1b[0m'
const DIM = '\x1b[2m'
const RED = '\x1b[31m'
const YELLOW = '\x1b[33m'
const CYAN = '\x1b[36m'

function statusColor(status: number | null): string {
  if (status === null) return DIM
  if (status >= 500) return RED
  if (status >= 400) return YELLOW
  return CYAN
}

function render(rows: Awaited<ReturnType<typeof getRecentErrors>>, json: boolean): void {
  if (json) {
    for (const r of rows) console.log(JSON.stringify(r))
    return
  }
  if (rows.length === 0) {
    console.log(`${DIM}(no errors)${RESET}`)
    return
  }
  for (const r of rows.slice().reverse()) {
    const status = r.status ?? 0
    const color = statusColor(r.status)
    const ts = r.createdAt.replace('T', ' ').replace(/\..+$/, '')
    const head = `${DIM}${ts}${RESET} ${color}${String(status).padStart(3, ' ')}${RESET} ${r.method ?? '---'} ${r.route ?? '(no-route)'}`
    console.log(head)
    console.log(`  ${r.message}`)
    if (r.stack) {
      const firstLine = r.stack.split('\n').slice(0, 3).join('\n  ')
      console.log(`  ${DIM}${firstLine}${RESET}`)
    }
    if (r.extra) {
      console.log(`  ${DIM}extra: ${JSON.stringify(r.extra)}${RESET}`)
    }
    console.log('')
  }
}

async function main(): Promise<void> {
  const flags = parseArgs(process.argv.slice(2))
  const sinceIso = resolveSince(flags.since)
  const query = {
    limit: flags.limit ?? 50,
    sinceIso,
    route: flags.route,
    minStatus: flags.minStatus,
  }

  if (!flags.watch) {
    const rows = await getRecentErrors(query)
    render(rows, Boolean(flags.json))
    process.exit(0)
  }

  let lastSeenId = 0
  const rows = await getRecentErrors(query)
  render(rows, Boolean(flags.json))
  if (rows.length > 0) lastSeenId = Math.max(...rows.map(r => r.id))

  console.log(`${DIM}watching… (Ctrl-C to stop)${RESET}`)
  setInterval(async () => {
    const latest = await getRecentErrors({ ...query, limit: 100 })
    const fresh = latest.filter(r => r.id > lastSeenId)
    if (fresh.length > 0) {
      render(fresh, Boolean(flags.json))
      lastSeenId = Math.max(lastSeenId, ...fresh.map(r => r.id))
    }
  }, 5000)
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
