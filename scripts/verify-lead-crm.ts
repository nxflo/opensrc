#!/usr/bin/env bun
import {
  resolveLeadCrmSourceId,
  verifyLeadCrmMirror,
  type LeadCrmVerificationResult,
} from '../src/core/storage/postgres/crmVerification.js'

interface CliOptions {
  client: string | null
  sourceId: string | null
  submissionId: string | null
  sourceIdPrefix: string | null
  json: boolean
}

function usage(): void {
  console.log(`Usage:
  bun run ops:verify:lead-crm -- --source-id <source-id>
  bun run ops:verify:lead-crm -- --submission-id <id> [--source-id-prefix website_form]

Workspace scope:
  --client <workspace-client>       Explicit workspace client.
  NXFLO_WORKSPACE_CLIENT            Preferred env fallback.
  WORKSPACE_CLIENT, NXFLO_CLIENT,
  CRM_CLIENT, NXFLO_CRM_CLIENT      Additional env fallbacks.

Options:
  --source-id <source-id>           Exact lead/CRM source id, e.g. website_form:abc123.
  --submission-id <id>              Raw form submission id; combined with source-id-prefix.
  --source-id-prefix <prefix>       Prefix for submission ids. Default: env override or <client>_site.
  --json                            Print machine-readable JSON.
`)
}

function clean(value: string | undefined | null): string | null {
  const text = value?.trim()
  return text ? text : null
}

function envClient(): string | null {
  return clean(process.env.NXFLO_WORKSPACE_CLIENT)
    ?? clean(process.env.WORKSPACE_CLIENT)
    ?? clean(process.env.NXFLO_CLIENT)
    ?? clean(process.env.CRM_CLIENT)
    ?? clean(process.env.NXFLO_CRM_CLIENT)
}

function envSourceIdPrefix(): string | null {
  return clean(process.env.NXFLO_LEAD_SOURCE_ID_PREFIX)
    ?? clean(process.env.NXFLO_FORM_SOURCE_ID_PREFIX)
}

function defaultSourceIdPrefix(client: string | null): string {
  const normalized = client
    ?.toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '')
  return normalized ? `${normalized}_site` : 'website_form'
}

function readFlagValue(argv: string[], index: number, flag: string, inlineValue?: string): { value: string; nextIndex: number } {
  const value = inlineValue ?? argv[index + 1]
  if (!value) throw new Error(`${flag} requires a value.`)
  return { value, nextIndex: inlineValue == null ? index + 1 : index }
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    client: envClient(),
    sourceId: null,
    submissionId: null,
    sourceIdPrefix: envSourceIdPrefix(),
    json: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const [flag, inlineValue] = arg.split('=', 2)

    if (arg === '--help' || arg === '-h') {
      usage()
      process.exit(0)
    }
    if (arg === '--json') {
      opts.json = true
      continue
    }
    if (flag === '--client' || flag === '--workspace-client') {
      const parsed = readFlagValue(argv, i, flag, inlineValue)
      opts.client = parsed.value
      i = parsed.nextIndex
      continue
    }
    if (flag === '--source-id') {
      const parsed = readFlagValue(argv, i, flag, inlineValue)
      opts.sourceId = parsed.value
      i = parsed.nextIndex
      continue
    }
    if (flag === '--submission-id' || flag === '--lead-id') {
      const parsed = readFlagValue(argv, i, flag, inlineValue)
      opts.submissionId = parsed.value
      i = parsed.nextIndex
      continue
    }
    if (flag === '--source-id-prefix' || flag === '--prefix') {
      const parsed = readFlagValue(argv, i, flag, inlineValue)
      opts.sourceIdPrefix = parsed.value
      i = parsed.nextIndex
      continue
    }

    throw new Error(`Unknown option: ${arg}`)
  }

  opts.client = clean(opts.client)
  opts.sourceId = clean(opts.sourceId)
  opts.submissionId = clean(opts.submissionId)
  opts.sourceIdPrefix = clean(opts.sourceIdPrefix) ?? defaultSourceIdPrefix(opts.client)
  return opts
}

function printText(result: LeadCrmVerificationResult): void {
  console.log(`[verify] client=${result.client}`)
  console.log(`[verify] source_id=${result.sourceId}`)
  printStatus('lead disposition', result.found.lead, result.lead?.id)
  printStatus('CRM deal', result.found.deal, result.deal?.id)
  printStatus('CRM external link', result.found.externalLink, result.externalLinks[0]?.entityId)

  if (!result.ok) {
    console.log('[fail] Lead intake did not fully mirror into CRM for this workspace.')
    return
  }

  const contact = result.deal?.contactName ?? result.lead?.contactName ?? '<unknown>'
  const status = result.deal?.status ?? result.lead?.disposition ?? '<unknown>'
  console.log(`[ok] CRM mirror verified for ${contact} (${status}).`)
}

function printStatus(label: string, ok: boolean, id?: string): void {
  const suffix = id ? ` id=${id}` : ''
  console.log(`[${ok ? 'ok' : 'missing'}] ${label}${suffix}`)
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2))
  if (!opts.client) {
    console.error('[error] Refusing to verify without a workspace client. Set NXFLO_WORKSPACE_CLIENT or pass --client.')
    process.exitCode = 2
    return
  }

  let sourceId = ''
  try {
    sourceId = resolveLeadCrmSourceId(opts)
  } catch (err) {
    console.error(`[error] ${err instanceof Error ? err.message : String(err)}`)
    process.exitCode = 2
    return
  }

  const result = await verifyLeadCrmMirror({
    client: opts.client,
    sourceId,
  })

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    printText(result)
  }

  process.exitCode = result.ok ? 0 : 1
}

main().catch(err => {
  console.error(`[error] ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
})
