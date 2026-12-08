#!/usr/bin/env bun
/**
 * place-workspace-tier.ts — Admin script to put a workspace on a pricing tier.
 *
 * Applies the locked tier defaults (from TIER_DEFAULTS in tierPolicy) to the
 * workspace's nxflo_workspaces row. Idempotent — re-running with the same tier
 * is a no-op; upgrading tiers walks the knobs forward.
 *
 * Target selection (pick exactly one):
 *   --id=<workspace token>    exact-match the token column — always targets at
 *                             most one row.
 *   --client=<client key>     match by client — may target multiple rows when a
 *                             single client has multiple workspaces. Requires
 *                             --all-for-client to actually update more than one
 *                             row; otherwise errors out.
 *
 * Legacy:
 *   --workspace=<value>       resolved at runtime. If the value exact-matches a
 *                             token → treated as --id. Else if exactly one row
 *                             has client=value → treated as --client. Else
 *                             errors. Prefer the explicit flags in new scripts.
 *
 * Usage:
 *   bun scripts/place-workspace-tier.ts --id=<token> --tier=<tier>
 *   bun scripts/place-workspace-tier.ts --client=example-client --tier=pro-byok --endpoint=http://10.0.0.5:11434/v1
 *   bun scripts/place-workspace-tier.ts --client=example-client --tier=scale-local --endpoint=http://your-host.lan:11434/v1 --all-for-client
 *   bun scripts/place-workspace-tier.ts --list
 *   bun scripts/place-workspace-tier.ts --unset --id=<token>
 *
 * Required for BYOK tiers (pro-byok, pro-concierge): client must configure
 * their API key in Secret Manager and pass --secret-ref=<full secret path>.
 * Required for scale-local: --endpoint=<ollama url>.
 */
import { withDbClient } from '../src/core/storage/postgres/connection.js'
import { TIER_DEFAULTS, type Tier } from '../src/core/pricing/tierPolicy.js'

interface Args {
  id?: string
  client?: string
  workspace?: string
  tier?: Tier
  endpoint?: string
  'secret-ref'?: string
  'monthly-budget'?: string
  list?: boolean
  unset?: boolean
  'all-for-client'?: boolean
  'dry-run'?: boolean
}

function parseArgs(argv: string[]): Args {
  const out: Record<string, string | boolean> = {}
  for (const a of argv) {
    if (!a.startsWith('--')) continue
    const eq = a.indexOf('=')
    if (eq === -1) {
      out[a.slice(2)] = true
    } else {
      out[a.slice(2, eq)] = a.slice(eq + 1)
    }
  }
  return out as Args
}

type TargetKind = 'token' | 'client'
interface Target {
  kind: TargetKind
  value: string
}

/**
 * Resolve the target from CLI args. Preserves a single source of truth:
 * downstream SQL will use either `WHERE token = $1` or `WHERE client = $1`
 * based on `kind` — never the ambiguous `OR` form that can accidentally
 * update a whole cohort.
 */
async function resolveTarget(args: Args): Promise<Target> {
  const flagsProvided = [args.id, args.client, args.workspace].filter(Boolean).length
  if (flagsProvided === 0) {
    throw new Error('target required: pass --id=<token> or --client=<client>')
  }
  if (flagsProvided > 1) {
    throw new Error('pass exactly one of --id, --client, or --workspace (legacy)')
  }
  if (args.id) return { kind: 'token', value: args.id.trim() }
  if (args.client) return { kind: 'client', value: args.client.trim() }

  // Legacy --workspace=<value>. Resolve via a read-only lookup.
  const legacyValue = (args.workspace ?? '').trim()
  if (!legacyValue) throw new Error('--workspace=<value> cannot be empty')
  return await withDbClient(async (db) => {
    const tokenHit = await db.query<{ token: string }>(
      `SELECT token FROM nxflo_workspaces WHERE token = $1 LIMIT 1`,
      [legacyValue],
    )
    if (tokenHit.rowCount === 1) {
      console.warn(`[legacy] --workspace=${legacyValue} resolved to --id; prefer --id= in new scripts`)
      return { kind: 'token', value: legacyValue }
    }
    const clientHit = await db.query<{ token: string }>(
      `SELECT token FROM nxflo_workspaces WHERE client = $1`,
      [legacyValue],
    )
    if (clientHit.rowCount === 0) {
      throw new Error(`No workspace found with token or client = "${legacyValue}"`)
    }
    if (clientHit.rowCount === 1) {
      console.warn(`[legacy] --workspace=${legacyValue} resolved to --client; prefer --client= in new scripts`)
      return { kind: 'client', value: legacyValue }
    }
    const tokens = clientHit.rows.map(r => r.token).join(', ')
    throw new Error(
      `--workspace=${legacyValue} is ambiguous (matches ${clientHit.rowCount} workspaces: ${tokens}). ` +
      `Use --id=<token> to target one, or --client=${legacyValue} --all-for-client to target the whole cohort.`,
    )
  })
}

function targetWhereClause(target: Target): { sql: string; params: [string] } {
  if (target.kind === 'token') return { sql: 'token = $1', params: [target.value] }
  return { sql: 'client = $1', params: [target.value] }
}

/**
 * For client-scoped targets, count matches first and refuse to update more than
 * one row unless --all-for-client is set. Token-scoped targets skip this check
 * since `token` is unique.
 */
async function assertTargetSafety(target: Target, args: Args): Promise<number> {
  if (target.kind === 'token') return 1
  return await withDbClient(async (db) => {
    const count = await db.query<{ count: string; tokens: string[] }>(
      `SELECT COUNT(*)::text AS count, COALESCE(array_agg(token ORDER BY token), ARRAY[]::text[]) AS tokens
       FROM nxflo_workspaces
       WHERE client = $1`,
      [target.value],
    )
    const row = count.rows[0]
    const n = parseInt(row?.count ?? '0', 10)
    if (n === 0) throw new Error(`No workspace found with client = "${target.value}"`)
    if (n > 1 && !args['all-for-client']) {
      const tokens = (row?.tokens ?? []).join(', ')
      throw new Error(
        `--client=${target.value} matches ${n} workspaces (${tokens}). ` +
        `Pass --all-for-client to update all of them, or pick one with --id=<token>.`,
      )
    }
    return n
  })
}

async function list(): Promise<void> {
  await withDbClient(async (db) => {
    const r = await db.query<{
      token: string
      client: string
      tier: string | null
      inference_provider: string | null
      daily_invocation_cap: number | null
      monthly_budget_usd: string | null
      platform_fee_usd: string | null
    }>(
      `SELECT token, client, tier, inference_provider, daily_invocation_cap,
              monthly_budget_usd::text, platform_fee_usd::text
       FROM nxflo_workspaces
       ORDER BY client, token`,
    )
    if (r.rows.length === 0) {
      console.log('(no workspaces)')
      return
    }
    console.log(
      'client'.padEnd(20),
      'token'.padEnd(20),
      'tier'.padEnd(16),
      'provider'.padEnd(22),
      'cap'.padEnd(6),
      'budget'.padEnd(10),
      'fee',
    )
    for (const row of r.rows) {
      console.log(
        (row.client ?? '').padEnd(20),
        (row.token ?? '').padEnd(20),
        (row.tier ?? '(unset)').padEnd(16),
        (row.inference_provider ?? '-').padEnd(22),
        String(row.daily_invocation_cap ?? '-').padEnd(6),
        String(row.monthly_budget_usd ?? '-').padEnd(10),
        String(row.platform_fee_usd ?? '-'),
      )
    }
  })
}

async function unset(args: Args): Promise<void> {
  const target = await resolveTarget(args)
  const expected = await assertTargetSafety(target, args)
  const where = targetWhereClause(target)
  await withDbClient(async (db) => {
    const r = await db.query(
      `UPDATE nxflo_workspaces
       SET tier = NULL,
           inference_provider = NULL,
           inference_endpoint = NULL,
           inference_secret_ref = NULL,
           daily_invocation_cap = NULL,
           model_tier = NULL,
           platform_fee_usd = NULL,
           setup_fee_paid_at = NULL,
           updated_at = NOW()
       WHERE ${where.sql}
       RETURNING token`,
      where.params,
    )
    const n = r.rowCount ?? 0
    if (target.kind === 'client' && n !== expected) {
      console.warn(`[warn] expected to unset ${expected} rows but updated ${n}`)
    }
    console.log(`unset tier on ${n} row(s) matching ${target.kind}=${target.value}`)
  })
}

async function place(args: Args): Promise<void> {
  const target = await resolveTarget(args)
  if (!args.tier) throw new Error('--tier=<starter|pro-byok|pro-concierge|scale-local> required')
  const defaults = TIER_DEFAULTS[args.tier]
  if (!defaults) throw new Error(`unknown tier: ${args.tier}`)

  // Tier-specific required args.
  if (args.tier === 'scale-local' && !args.endpoint) {
    throw new Error('--endpoint=<ollama url> required for scale-local')
  }
  if ((args.tier === 'pro-byok' || args.tier === 'pro-concierge') && !args['secret-ref']) {
    console.warn(`[warn] --secret-ref not provided for ${args.tier}; inference will fail at runtime until set.`)
  }

  const expected = await assertTargetSafety(target, args)

  const params = {
    target: `${target.kind}=${target.value}`,
    tier: args.tier,
    inferenceProvider: defaults.inferenceProvider,
    inferenceEndpoint: args.endpoint ?? null,
    inferenceSecretRef: args['secret-ref'] ?? null,
    dailyInvocationCap: defaults.dailyInvocationCap,
    modelTier: defaults.modelTier,
    platformFeeUsd: defaults.platformFeeUsd,
    monthlyBudgetUsd: args['monthly-budget'] ? parseFloat(args['monthly-budget']) : null,
  }

  console.log(`\nPlacing ${expected} workspace row(s) matching ${target.kind}=${target.value} on tier "${args.tier}":`)
  for (const [k, v] of Object.entries(params)) console.log(`  ${k.padEnd(22)} = ${v}`)
  console.log(`  setup_fee_usd          = ${defaults.setupFeeUsd} (one-time, tracked separately)`)

  if (args['dry-run']) {
    console.log('\n[dry-run] no DB change applied')
    return
  }

  const where = targetWhereClause(target)
  await withDbClient(async (db) => {
    const r = await db.query<{ token: string }>(
      `UPDATE nxflo_workspaces
       SET tier = $2,
           inference_provider = $3,
           inference_endpoint = COALESCE($4, inference_endpoint),
           inference_secret_ref = COALESCE($5, inference_secret_ref),
           daily_invocation_cap = $6,
           model_tier = $7,
           platform_fee_usd = $8,
           monthly_budget_usd = COALESCE($9, monthly_budget_usd),
           updated_at = NOW()
       WHERE ${where.sql}
       RETURNING token`,
      [
        where.params[0],
        args.tier,
        defaults.inferenceProvider,
        args.endpoint ?? null,
        args['secret-ref'] ?? null,
        defaults.dailyInvocationCap,
        defaults.modelTier,
        defaults.platformFeeUsd,
        args['monthly-budget'] ? parseFloat(args['monthly-budget']) : null,
      ],
    )
    const n = r.rowCount ?? 0
    if (n === 0) {
      throw new Error(`No workspace found matching ${target.kind}=${target.value}`)
    }
    if (target.kind === 'client' && n !== expected) {
      console.warn(`[warn] expected to place ${expected} rows but updated ${n}`)
    }
    console.log(`\n✓ placed ${n} row(s) on tier "${args.tier}"`)
  })
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  if (args.list) {
    await list()
    return
  }
  if (args.unset) {
    await unset(args)
    return
  }
  await place(args)
}

main().catch((err) => {
  console.error('[error]', err instanceof Error ? err.message : String(err))
  process.exit(1)
})
