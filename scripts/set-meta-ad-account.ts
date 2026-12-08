#!/usr/bin/env bun
import {
  setMetaAdsPreferredAdAccount,
  setMetaAdsPreferredAdAccountWithoutProviderValidation,
} from '../src/core/integrations/metaAds.js'

interface Options {
  adAccountId: string | null
  allowStaleToken: boolean
  client: string | null
  json: boolean
}

function clean(value: string | undefined | null): string | null {
  const text = value?.trim()
  return text ? text : null
}

function usage(): void {
  console.log(`Usage:
  bun run ops:set-meta-ad-account -- --client example-client --ad-account-id act_123456789

Options:
  --client <workspace-client>         Workspace client. Defaults to NXFLO_WORKSPACE_CLIENT.
  --ad-account-id <id>                Meta ad account ID, with or without act_ prefix.
  --allow-stale-token                 Save the ID without provider validation when reconnect is pending.
  --json                              Print machine-readable output.
`)
}

function readFlagValue(argv: string[], index: number, flag: string, inlineValue?: string): { value: string; nextIndex: number } {
  const value = inlineValue ?? argv[index + 1]
  if (!value) throw new Error(`${flag} requires a value.`)
  return { value, nextIndex: inlineValue == null ? index + 1 : index }
}

function parseArgs(argv: string[]): Options {
  const opts: Options = {
    adAccountId: clean(process.env.NXFLO_META_AD_ACCOUNT_ID),
    allowStaleToken: process.env.NXFLO_META_ALLOW_STALE_TOKEN === '1',
    client: clean(process.env.NXFLO_WORKSPACE_CLIENT) ?? clean(process.env.WORKSPACE_CLIENT),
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
    if (arg === '--allow-stale-token') {
      opts.allowStaleToken = true
      continue
    }
    if (flag === '--client' || flag === '--workspace-client') {
      const parsed = readFlagValue(argv, i, flag, inlineValue)
      opts.client = clean(parsed.value)
      i = parsed.nextIndex
      continue
    }
    if (flag === '--ad-account-id' || flag === '--account-id') {
      const parsed = readFlagValue(argv, i, flag, inlineValue)
      opts.adAccountId = clean(parsed.value)
      i = parsed.nextIndex
      continue
    }

    throw new Error(`Unknown option: ${arg}`)
  }

  return opts
}

const opts = parseArgs(process.argv.slice(2))
if (!opts.client) throw new Error('Refusing to update Meta Ads settings without a workspace client.')
if (!opts.adAccountId) throw new Error('Refusing to update Meta Ads settings without --ad-account-id.')

const setPreferredAccount = opts.allowStaleToken
  ? setMetaAdsPreferredAdAccountWithoutProviderValidation
  : setMetaAdsPreferredAdAccount
const status = await setPreferredAccount(opts.client, opts.adAccountId)
const output = {
  ok: true,
  client: opts.client,
  adAccountId: status.adAccountId,
  providerValidated: !opts.allowStaleToken,
  connected: status.connected,
  accounts: status.adAccounts?.map(account => ({
    id: account.id,
    name: account.name,
    currency: account.currency,
    status: account.status,
    selected: account.id.replace(/^act_/, '') === status.adAccountId?.replace(/^act_/, ''),
  })) ?? [],
}

if (opts.json) {
  console.log(JSON.stringify(output, null, 2))
} else {
  console.log(`[ok] Meta Ads preferred ad account for ${opts.client}: ${output.adAccountId}`)
  if (!output.providerValidated) console.log('[warn] Saved without provider validation; reconnect Meta Ads before reads/writes will work.')
  for (const account of output.accounts) {
    const marker = account.selected ? '*' : '-'
    console.log(`${marker} ${account.name} (${account.id}) ${account.currency} status=${account.status}`)
  }
}
