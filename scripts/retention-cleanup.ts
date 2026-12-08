#!/usr/bin/env bun
import { mkdir, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import {
  DEFAULT_RETENTION_POLICY_DAYS,
  runPostgresRetentionCleanup,
  type RetentionPolicyDays,
} from '../src/core/privacy/retention.js'

type CliOptions = {
  dryRun: boolean
  yes: boolean
  json: boolean
  verbose: boolean
  reportPath: string | null
  policy: Partial<RetentionPolicyDays>
}

const POLICY_FLAGS: Record<string, keyof RetentionPolicyDays> = {
  '--workflow-payload-days': 'workflowPayloadDays',
  '--workflow-run-days': 'workflowRunDays',
  '--workflow-node-attempt-days': 'workflowNodeAttemptDays',
  '--invite-record-days': 'inviteRecordDays',
  '--auth-session-days': 'authSessionDays',
  '--audit-log-days': 'auditLogDays',
  '--lead-record-days': 'leadRecordDays',
  '--generated-content-days': 'generatedContentDays',
}

function usage(): void {
  console.log(`Usage:
  bun run ops:retention:dry-run
  bun run ops:retention:apply -- --yes

Options:
  --dry-run                         Preview cleanup statements without deleting data. Default.
  --apply                           Execute cleanup. Must be paired with --yes.
  --yes                             Confirm destructive retention cleanup.
  --json                            Print JSON output.
  --verbose                         Include SQL in text output.
  --report <path>                   Write JSON report to a path.
  --no-report                       Do not write a dry-run report file.
  --workflow-payload-days <days>    Override workflow payload minimization window.
  --workflow-run-days <days>        Override workflow run deletion window.
  --workflow-node-attempt-days <days>
  --invite-record-days <days>
  --auth-session-days <days>
  --audit-log-days <days>
  --lead-record-days <days>
  --generated-content-days <days>
`)
}

function parsePositiveInt(raw: string | undefined, flag: string): number {
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${flag} must be a positive number of days.`)
  }
  return Math.floor(value)
}

function defaultReportPath(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return join(process.cwd(), 'output', 'retention', `retention-dry-run-${stamp}.json`)
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    dryRun: true,
    yes: false,
    json: false,
    verbose: false,
    reportPath: defaultReportPath(),
    policy: {},
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      usage()
      process.exit(0)
    }
    if (arg === '--dry-run' || arg === '--check') {
      opts.dryRun = true
      continue
    }
    if (arg === '--apply' || arg === '--execute') {
      opts.dryRun = false
      continue
    }
    if (arg === '--yes' || arg === '-y') {
      opts.yes = true
      continue
    }
    if (arg === '--json') {
      opts.json = true
      continue
    }
    if (arg === '--verbose') {
      opts.verbose = true
      continue
    }
    if (arg === '--no-report') {
      opts.reportPath = null
      continue
    }
    if (arg === '--report') {
      const next = argv[i + 1]
      if (!next) throw new Error('--report requires a file path.')
      opts.reportPath = next
      i += 1
      continue
    }

    const [flag, inlineValue] = arg.split('=', 2)
    const policyKey = POLICY_FLAGS[flag]
    if (policyKey) {
      const value = inlineValue ?? argv[i + 1]
      opts.policy[policyKey] = parsePositiveInt(value, flag)
      if (!inlineValue) i += 1
      continue
    }

    throw new Error(`Unknown option: ${arg}`)
  }

  if (!opts.dryRun) opts.reportPath = null
  return opts
}

async function writeReport(path: string, data: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(data, null, 2)}\n`, 'utf-8')
}

function printText(result: Awaited<ReturnType<typeof runPostgresRetentionCleanup>>, opts: CliOptions): void {
  const mode = result.dryRun ? 'dry-run' : 'apply'
  console.log(`[${mode}] postgres: ${result.postgresEnabled ? 'enabled' : 'disabled'}`)
  console.log('[policy] days:')
  const policy = { ...DEFAULT_RETENTION_POLICY_DAYS, ...opts.policy }
  for (const [key, value] of Object.entries(policy)) {
    console.log(`  ${key}: ${value}`)
  }
  console.log(`[${mode}] statements: ${result.statements.length}`)
  for (const statement of result.statements) {
    const cutoff = typeof statement.values[0] === 'string' ? statement.values[0] : '<none>'
    const affected = statement.affectedRows === null ? 'preview' : `${statement.affectedRows} row(s)`
    console.log(`  ${statement.action.padEnd(8)} ${statement.dataset.padEnd(24)} before ${cutoff} -> ${affected}`)
    if (opts.verbose) {
      console.log(`    ${statement.description}`)
      console.log(`    ${statement.sql.replace(/\s+/g, ' ').trim()}`)
    }
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2))
  if (!opts.dryRun && !opts.yes) {
    console.error('[error] Refusing to execute retention cleanup without --yes.')
    process.exitCode = 1
    return
  }

  const result = await runPostgresRetentionCleanup({
    dryRun: opts.dryRun,
    policy: opts.policy,
  })

  if (!result.postgresEnabled) {
    console.error('[error] Postgres storage is disabled. Set NXFLO_PG_DSN, DATABASE_URL, or PGHOST/PGDATABASE.')
    process.exitCode = 1
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    mode: result.dryRun ? 'dry-run' : 'apply',
    policy: { ...DEFAULT_RETENTION_POLICY_DAYS, ...opts.policy },
    result,
  }

  if (opts.reportPath) {
    await writeReport(opts.reportPath, payload)
    if (!opts.json) console.log(`[report] ${opts.reportPath}`)
  }

  if (opts.json) {
    console.log(JSON.stringify(payload, null, 2))
  } else {
    printText(result, opts)
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exitCode = 1
})
