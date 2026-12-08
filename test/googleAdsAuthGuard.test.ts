import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ORCHESTRATOR_DOMAIN_BUNDLES, toolRegistry } from '../src/core/tools/index.js'
import { analystAgent } from '../src/core/agents/builtin/analyst.js'
import { mediaBuyerAgent } from '../src/core/agents/builtin/mediaBuyer.js'
import { researcherAgent } from '../src/core/agents/builtin/researcher.js'
import { GOOGLE_ADS_REPORT_TOOL_NAMES } from '../src/core/tools/googleAdsReports.js'

// Google Ads auth in the product is per-workspace OAuth only. The ops scripts that live
// outside src/ use a shared refresh token pulled from Secret Manager; none of that may
// leak into the runtime. These strings must never appear in the runtime source files.
const FORBIDDEN_SOURCE_STRINGS = [
  'GOOGLE_ADS_REFRESH_TOKEN',
  'GOOGLE_ADS_CLIENT_ID',
  'gcloud',
  'secrets versions access',
  '1112223333',
]

const ROOT = join(import.meta.dir, '..')
const GUARDED_FILES = [
  'src/core/integrations/googleAds.ts',
  'src/core/tools/googleAdsReports.ts',
]

const GOOGLE_ADS_READ_TOOL_NAMES = [
  'google_ads_list_accounts',
  'google_ads_list_campaigns',
  'google_ads_campaign_insights',
  'google_ads_account_insights',
  'google_ads_keyword_insights',
  ...GOOGLE_ADS_REPORT_TOOL_NAMES,
]

describe('Google Ads auth stays per-workspace', () => {
  for (const file of GUARDED_FILES) {
    test(`${file} carries no shared-credential plumbing`, () => {
      const source = readFileSync(join(ROOT, file), 'utf8')
      for (const needle of FORBIDDEN_SOURCE_STRINGS) {
        expect(source.includes(needle)).toBe(false)
      }
    })
  }

  test('the read tools only ever call the workspace-token request path', () => {
    const source = readFileSync(join(ROOT, 'src/core/tools/googleAdsReports.ts'), 'utf8')
    // No direct fetch / env reads in the tool layer — everything goes through runGaql.
    expect(source).not.toMatch(/\bfetch\(/)
    expect(source).not.toMatch(/process\.env/)
    expect(source).toContain('runGaql(')
  })
})

describe('Google Ads read tools are reachable', () => {
  test('all seven report tools are registered and read-only', () => {
    expect(GOOGLE_ADS_REPORT_TOOL_NAMES).toHaveLength(7)
    for (const name of GOOGLE_ADS_REPORT_TOOL_NAMES) {
      const tool = toolRegistry.get(name)
      expect(tool, `${name} is not registered`).toBeDefined()
      expect(tool!.isReadOnly({ customerId: '1234567890', query: 'SELECT campaign.id FROM campaign' })).toBe(true)
      expect(tool!.isConcurrencySafe({ customerId: '1234567890', query: 'SELECT campaign.id FROM campaign' })).toBe(true)
    }
  })

  test('the orchestrator ads bundle exposes the report tools', () => {
    for (const name of GOOGLE_ADS_REPORT_TOOL_NAMES) {
      expect(ORCHESTRATOR_DOMAIN_BUNDLES.ads.has(name), `${name} missing from ads bundle`).toBe(true)
    }
  })

  for (const agent of [mediaBuyerAgent, analystAgent, researcherAgent]) {
    test(`${agent.agentType} lists the Google Ads read set`, () => {
      for (const name of GOOGLE_ADS_READ_TOOL_NAMES) {
        expect(agent.tools, `${agent.agentType} is missing ${name}`).toContain(name)
      }
    })

    test(`every tool name on ${agent.agentType} resolves in the registry`, () => {
      const missing = agent.tools.filter(name => toolRegistry.get(name) === undefined)
      expect(missing).toEqual([])
    })
  }
})
