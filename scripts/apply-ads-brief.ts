#!/usr/bin/env bun
/**
 * Apply a Google Ads brief from a JSON file to a Google Ads account.
 *
 * Safety: every campaign/ad group/ad is created PAUSED unless the brief
 * explicitly sets ENABLED (and even then, only under human review).
 *
 * Usage:
 *   bun run scripts/apply-ads-brief.ts <brief.json> --client=<client> --customer-id=<CID> [--dry-run] [--login-customer-id=<MCC>]
 *
 * Examples:
 *   # Dry-run against an example brief
 *   bun run scripts/apply-ads-brief.ts briefs/example-brief.json \
 *     --client=example-client --customer-id=123-456-7890 --dry-run
 *
 *   # Live create (still PAUSED on Google Ads side)
 *   bun run scripts/apply-ads-brief.ts briefs/example-brief.json \
 *     --client=example-client --customer-id=123-456-7890
 */

import { readFile } from 'fs/promises'
import { resolve } from 'path'
import { applyAdsBrief, type AdsBrief, type BriefProgressEvent } from '../src/core/integrations/googleAdsOrchestrator.js'

interface CliArgs {
  briefPath: string
  client?: string
  customerId?: string
  loginCustomerId?: string
  dryRun: boolean
  help: boolean
}

function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = { briefPath: '', dryRun: false, help: false }
  for (const a of argv) {
    if (a === '--help' || a === '-h') out.help = true
    else if (a === '--dry-run') out.dryRun = true
    else if (a.startsWith('--client=')) out.client = a.slice('--client='.length)
    else if (a.startsWith('--customer-id=')) out.customerId = a.slice('--customer-id='.length)
    else if (a.startsWith('--login-customer-id=')) out.loginCustomerId = a.slice('--login-customer-id='.length)
    else if (!a.startsWith('-') && !out.briefPath) out.briefPath = a
  }
  return out
}

function printHelp() {
  console.log(`Usage: bun run scripts/apply-ads-brief.ts <brief.json> --client=<client> --customer-id=<CID> [--dry-run] [--login-customer-id=<MCC>]

Options:
  --client=<name>           Workspace client (e.g. example-client)
  --customer-id=<CID>       Google Ads customer ID (dashes or digits)
  --login-customer-id=<CID> Manager (MCC) account ID if operating on a linked child
  --dry-run                 Validate the brief with Google without creating anything
  --help                    Show this message
`)
}

function formatEvent(e: BriefProgressEvent): string {
  switch (e.kind) {
    case 'brief_start':
      return `▶ brief ${e.briefId} ${e.dryRun ? '(dry-run)' : '(live)'}`
    case 'budget_created':
      return `  ✓ budget   ${e.name}  →  ${e.resourceName}`
    case 'campaign_created':
      return `  ✓ campaign ${e.name}  →  ${e.resourceName}`
    case 'ad_group_created':
      return `    ✓ adgroup  ${e.name}`
    case 'keywords_created':
      return `      ✓ keywords +${e.count} in ${e.adGroup}`
    case 'ad_created':
      return `      ✓ RSA       in ${e.adGroup}`
    case 'campaign_negatives_added':
      return `    ✓ negatives +${e.count} on ${e.campaign}`
    case 'locations_added':
      return `    ✓ locations +${e.count} on ${e.campaign}`
    case 'campaign_enabled':
      return `  ▶ ENABLED  ${e.campaign} — now live`
    case 'dry_run_ok':
      return `  ✓ dry-run   ${e.step} (${e.operations} op${e.operations === 1 ? '' : 's'})`
    case 'error':
      return `  ✗ ERROR     ${e.step}: ${e.error}`
    case 'brief_complete':
      return `◼ complete: ${e.status}`
    default:
      // scripts/ sit outside tsconfig's include, so exhaustiveness is not compiler-checked
      // here — a new event kind must never print as the literal string "undefined".
      return `  • ${JSON.stringify(e)}`
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  if (args.help || !args.briefPath) {
    printHelp()
    process.exit(args.help ? 0 : 2)
  }

  if (!args.client) {
    console.error('--client is required')
    process.exit(2)
  }
  if (!args.customerId) {
    console.error('--customer-id is required')
    process.exit(2)
  }

  const briefPath = resolve(args.briefPath)
  const raw = await readFile(briefPath, 'utf8')
  const parsed = JSON.parse(raw) as Partial<AdsBrief>

  const brief: AdsBrief = {
    brief_id: parsed.brief_id ?? `brief-${Date.now()}`,
    client: args.client,
    customer_id: args.customerId,
    login_customer_id: args.loginCustomerId ?? parsed.login_customer_id,
    campaigns: parsed.campaigns ?? [],
    account_level_negatives: parsed.account_level_negatives,
  }

  if (brief.campaigns.length === 0) {
    console.error('Brief has no campaigns.')
    process.exit(2)
  }

  console.log(`File:       ${briefPath}`)
  console.log(`Brief ID:   ${brief.brief_id}`)
  console.log(`Client:     ${brief.client}`)
  console.log(`Customer:   ${brief.customer_id}${brief.login_customer_id ? ` (via MCC ${brief.login_customer_id})` : ''}`)
  console.log(`Campaigns:  ${brief.campaigns.length}`)
  // The mode line is a spend-consent statement — it must tell the truth about step 6:
  // campaigns whose brief says status ENABLED are flipped live at the END of this run.
  const enabling = brief.campaigns.filter(c => c.status === 'ENABLED').map(c => c.name)
  const liveMode = enabling.length > 0
    ? `LIVE — ${enabling.length} campaign(s) will be ENABLED and SPENDING at the end of this run: ${enabling.join(', ')}`
    : 'LIVE (all campaigns land PAUSED — enable them in the Google Ads UI)'
  console.log(`Mode:       ${args.dryRun ? 'DRY RUN' : liveMode}`)
  console.log('')

  const report = await applyAdsBrief(brief, {
    dryRun: args.dryRun,
    onProgress: e => console.log(formatEvent(e)),
  })

  console.log('')
  console.log('Summary:')
  console.log(`  status:    ${report.status}`)
  console.log(`  budgets:   ${report.created.budgets.length}`)
  console.log(`  campaigns: ${report.created.campaigns.length}`)
  console.log(`  ad groups: ${report.created.adGroups.length}`)
  const totalKeywords = report.created.keywords.reduce((s, k) => s + k.count, 0)
  console.log(`  keywords:  ${totalKeywords}`)
  console.log(`  ads:       ${report.created.ads.length}`)
  const totalNegatives = report.created.negativesAdded.reduce((s, n) => s + n.count, 0)
  console.log(`  negatives: ${totalNegatives}`)
  const totalLocations = report.created.locationsAdded.reduce((s, l) => s + l.count, 0)
  console.log(`  locations: ${totalLocations}`)
  console.log(`  ENABLED (now spending): ${report.created.enabledCampaigns.length > 0 ? report.created.enabledCampaigns.join(', ') : 'none — all PAUSED'}`)
  console.log(`  errors:    ${report.errors.length}`)

  if (report.errors.length > 0) {
    console.log('')
    console.log('Errors:')
    for (const e of report.errors) {
      console.log(`  - [${e.step}] ${e.error}`)
    }
  }

  process.exit(report.status === 'failed' ? 1 : 0)
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})
