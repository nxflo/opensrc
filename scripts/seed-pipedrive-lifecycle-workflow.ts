#!/usr/bin/env bun
/**
 * scripts/seed-pipedrive-lifecycle-workflow.ts
 *
 * Seeds the Pipedrive lead.create → lifecycle_manager reactive workflow for
 * one or more clients. Each invocation is idempotent — re-running upserts
 * the workflow row.
 *
 * Usage:
 *   bun run scripts/seed-pipedrive-lifecycle-workflow.ts --client <slug>
 *   bun run scripts/seed-pipedrive-lifecycle-workflow.ts --client example-client --client another-client
 *   bun run scripts/seed-pipedrive-lifecycle-workflow.ts --all   # every workspace that has Pipedrive connected
 *
 * Requires Postgres (NXFLO_PG_DSN or PG* env vars). Falls back to in-memory
 * workflow store when Postgres is disabled — useful in test fixtures.
 */
import { seedPipedriveLeadLifecycleWorkflow } from '../src/core/storage/postgres/workflows.js'
import { getNxfloHomeDir } from '../src/shared/config/paths.js'

function parseArgs(argv: string[]): { clients: string[]; all: boolean; help: boolean } {
  const clients: string[] = []
  let all = false
  let help = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--client' && argv[i + 1]) {
      clients.push(argv[++i])
    } else if (arg === '--all') {
      all = true
    } else if (arg === '--help' || arg === '-h') {
      help = true
    }
  }
  return { clients, all, help }
}

const HELP = `seed-pipedrive-lifecycle-workflow

  --client <slug>   Seed for one client. Repeatable.
  --all             Seed for every workspace with a Pipedrive integration.
  --help            Show this help.

Idempotent — re-runs upsert the workflow row. Workflow id:
  seed:pipedrive-lead-lifecycle:<client>
`

async function listClientsWithPipedrive(): Promise<string[]> {
  // Light-touch enumeration via the integrations directory. Avoids importing
  // the full daemon stack just to find which workspaces have Pipedrive
  // configured. Falls back to empty if the layout isn't present.
  const { readdir } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const root = getNxfloHomeDir()
  const clientsDir = join(root, 'clients')
  let entries: string[]
  try {
    entries = await readdir(clientsDir)
  } catch {
    return []
  }
  const out: string[] = []
  for (const entry of entries) {
    try {
      const integrations = await readdir(join(clientsDir, entry, 'integrations'))
      if (integrations.some(f => f.startsWith('pipedrive'))) out.push(entry)
    } catch {
      // No integrations dir — skip silently.
    }
  }
  return out
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || (!args.all && args.clients.length === 0)) {
    process.stdout.write(HELP)
    process.exit(args.help ? 0 : 1)
  }

  const targets = args.all
    ? Array.from(new Set([...args.clients, ...(await listClientsWithPipedrive())]))
    : args.clients

  if (targets.length === 0) {
    process.stderr.write('No targets. Pass --client <slug> or --all (with Pipedrive integrations on disk).\n')
    process.exit(1)
  }

  let ok = 0
  let failed = 0
  for (const client of targets) {
    try {
      const workflow = await seedPipedriveLeadLifecycleWorkflow(client)
      process.stdout.write(`✓ ${client}: ${workflow.id} (enabled=${workflow.enabled})\n`)
      ok++
    } catch (err) {
      failed++
      process.stderr.write(`✗ ${client}: ${err instanceof Error ? err.message : String(err)}\n`)
    }
  }

  process.stdout.write(`\nseeded ${ok} workflow(s)${failed > 0 ? `, ${failed} failed` : ''}\n`)
  process.exit(failed > 0 ? 1 : 0)
}

void main()
