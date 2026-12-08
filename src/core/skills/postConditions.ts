/**
 * Post-conditions — code-enforced verification that runs after a skill's final turn.
 *
 * Why this exists:
 * Markdown skill specs describe a Verification section in prose, which LLMs ignore under load.
 * Post-conditions are machine-checked assertions declared in skill frontmatter that fire
 * after the skill's last turn. Failure = verification_failed, one retry, then postmortem.
 *
 * Adding a new condition type:
 * 1. Add a variant to PostCondition below
 * 2. Add a case to runOne()
 * 3. Register any new runtime dependency via PostConditionContext
 */
import { access, readFile, constants as fsConstants } from 'node:fs/promises'
import { parse as parseYaml } from 'yaml'

// --- Types ---

export type PostCondition =
  | { type: 'file_exists'; path: string }
  | { type: 'frontmatter_has'; path: string; keys: string[] }
  | { type: 'budget_under'; usd_per_invocation: number }
  | { type: 'obsidian_unresolved_count'; path: string; max: number }
  | { type: 'pg_row_exists'; table: string; where: Record<string, unknown> }
// jsonschema verification is reserved for a future version — it requires ajv
// as a dependency. Skill specs MUST NOT declare type: 'jsonschema' until this
// is implemented; the runtime handler will still fail any that slip in.

export interface PostConditionContext {
  /** Args the skill was invoked with — drives `{{inputs.x}}` interpolation. */
  inputs: Record<string, unknown>
  /** Client / workspace id. */
  client: string
  /** Cumulative USD spent during this skill invocation (tracked by model router). */
  spentUsd: number
  /** Optional pg query runner — required only for `pg_row_exists`. */
  pgQuery?: (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }>
}

export interface PostConditionResult {
  condition: PostCondition
  ok: boolean
  reason?: string
}

// --- Interpolation ---

/**
 * Replace `{{inputs.foo}}` / `{{inputs.foo.bar}}` with the corresponding value from ctx.inputs.
 * Leaves unmatched placeholders intact so failures reveal the missing binding.
 */
export function interpolate(template: string, ctx: PostConditionContext): string {
  return template.replace(/\{\{inputs\.([a-zA-Z0-9_.]+)\}\}/g, (match, path: string) => {
    const parts = path.split('.')
    let cur: unknown = ctx.inputs
    for (const p of parts) {
      if (cur && typeof cur === 'object' && p in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[p]
      } else {
        return match // leave unresolved
      }
    }
    return typeof cur === 'string' || typeof cur === 'number' ? String(cur) : match
  })
}

// --- Individual condition runners ---

async function fileExists(path: string): Promise<PostConditionResult['ok'] extends infer _ ? { ok: boolean; reason?: string } : never> {
  try {
    await access(path, fsConstants.F_OK)
    return { ok: true }
  } catch {
    return { ok: false, reason: `file not found: ${path}` }
  }
}

async function frontmatterHas(path: string, keys: string[]): Promise<{ ok: boolean; reason?: string }> {
  try {
    const content = await readFile(path, 'utf-8')
    const match = content.match(/^---\n([\s\S]*?)\n---/)
    if (!match) return { ok: false, reason: 'no frontmatter block in file' }
    const fm = parseYaml(match[1]) as Record<string, unknown> | null
    if (!fm) return { ok: false, reason: 'frontmatter parsed as null' }
    const missing = keys.filter((k) => !(k in fm))
    if (missing.length > 0) return { ok: false, reason: `missing keys: ${missing.join(', ')}` }
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: `frontmatter read failed: ${(err as Error).message}` }
  }
}

async function budgetUnder(limitUsd: number, spentUsd: number): Promise<{ ok: boolean; reason?: string }> {
  if (spentUsd <= limitUsd) return { ok: true }
  return { ok: false, reason: `spent $${spentUsd.toFixed(4)} > limit $${limitUsd.toFixed(4)}` }
}

async function obsidianUnresolvedCount(path: string, max: number): Promise<{ ok: boolean; reason?: string }> {
  // Lightweight check: look for [[wikilinks]] whose target file does not exist in the same vault.
  // For a deeper check, the `obsidian unresolved` CLI can be wired via shell-out when obsidian-cli is available.
  try {
    const content = await readFile(path, 'utf-8')
    // Count wikilinks that reference non-existent files. We can't resolve without vault scanning,
    // so this is a soft check: flag if there are any wikilinks with `/path/to/thing` format that look
    // like site paths, since those we know are publishing-layer and don't resolve in-vault.
    const sitePathLinks = [...content.matchAll(/\[\[\/[^\]|]+(?:\|[^\]]*)?\]\]/g)]
    if (sitePathLinks.length > max) {
      return { ok: false, reason: `found ${sitePathLinks.length} site-path wikilinks > ${max}` }
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, reason: `unresolved check failed: ${(err as Error).message}` }
  }
}

async function pgRowExists(
  table: string,
  where: Record<string, unknown>,
  pgQuery: PostConditionContext['pgQuery'],
): Promise<{ ok: boolean; reason?: string }> {
  if (!pgQuery) return { ok: false, reason: 'pg_row_exists required but no pgQuery provided' }
  // Whitelist simple identifier characters to avoid SQL injection via table/column names.
  const idOk = /^[a-z_][a-z0-9_]*$/i
  if (!idOk.test(table)) return { ok: false, reason: `invalid table name: ${table}` }
  const conditions: string[] = []
  const params: unknown[] = []
  let i = 1
  for (const [col, val] of Object.entries(where)) {
    if (!idOk.test(col)) return { ok: false, reason: `invalid column name: ${col}` }
    conditions.push(`${col} = $${i}`)
    params.push(val)
    i++
  }
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
  const sql = `SELECT 1 FROM ${table} ${whereClause} LIMIT 1`
  try {
    const result = await pgQuery(sql, params)
    if (result.rows.length > 0) return { ok: true }
    return { ok: false, reason: `no row in ${table} matching ${JSON.stringify(where)}` }
  } catch (err) {
    return { ok: false, reason: `pg query failed: ${(err as Error).message}` }
  }
}

// --- Dispatcher ---

async function runOne(cond: PostCondition, ctx: PostConditionContext): Promise<PostConditionResult> {
  switch (cond.type) {
    case 'file_exists': {
      const res = await fileExists(interpolate(cond.path, ctx))
      return { condition: cond, ...res }
    }
    case 'frontmatter_has': {
      const res = await frontmatterHas(interpolate(cond.path, ctx), cond.keys)
      return { condition: cond, ...res }
    }
    case 'budget_under': {
      const res = await budgetUnder(cond.usd_per_invocation, ctx.spentUsd)
      return { condition: cond, ...res }
    }
    case 'obsidian_unresolved_count': {
      const res = await obsidianUnresolvedCount(interpolate(cond.path, ctx), cond.max)
      return { condition: cond, ...res }
    }
    case 'pg_row_exists': {
      const res = await pgRowExists(cond.table, cond.where, ctx.pgQuery)
      return { condition: cond, ...res }
    }
    default: {
      const _exhaustive: never = cond
      return {
        condition: _exhaustive as PostCondition,
        ok: false,
        reason: `unknown post-condition type: ${(cond as { type?: string }).type ?? 'missing'}`,
      }
    }
  }
}

/**
 * Run all post-conditions for a skill invocation. Returns results in declaration order.
 *
 * Callers: the orchestrator after a skill's final turn. If any result has `ok: false`,
 * the orchestrator retries the skill once with the failure reasons included in the
 * next turn's prompt. Second failure → mark invocation `verification_failed` + call
 * the postmortem skill.
 */
export async function runPostConditions(
  conditions: PostCondition[],
  ctx: PostConditionContext,
): Promise<PostConditionResult[]> {
  const results: PostConditionResult[] = []
  for (const cond of conditions) {
    results.push(await runOne(cond, ctx))
  }
  return results
}

/** Convenience: true if every condition passed. */
export function allPassed(results: PostConditionResult[]): boolean {
  return results.every((r) => r.ok)
}

/** Render failures as a compact string suitable for injection into a retry prompt. */
export function formatFailures(results: PostConditionResult[]): string {
  const failed = results.filter((r) => !r.ok)
  if (failed.length === 0) return ''
  return failed
    .map((r) => `- [${r.condition.type}] ${r.reason ?? 'failed'}`)
    .join('\n')
}
