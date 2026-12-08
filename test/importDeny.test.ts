import { describe, expect, test } from 'bun:test'
import { importDenyVerdict, isDeniedImportPath } from '../src/core/files/importDeny.js'

describe('bulk-import PII deny list', () => {
  const denied = [
    'audiences/meta-custom-audience-all.csv',
    'audiences/google-customer-match-HIGH-VALUE.csv',
    'audiences/acme-plumbing-prospect-heatmap.html',
    'data/Audiences/anything.txt',
    'exports/customer_match_2026.csv',
    'marketing/Custom Audience Q3.xlsx',
    'lists/audience-export.json',
    'ads/lookalike-seed.csv',
    'crm/leads-export.csv',
    'crm/contacts_dump.tsv',
    'customers-list.xlsx',
    // directory rules are patterns, not exact names (security review 2026-09-08)
    'meta-audiences/export.csv',
    'client_audiences/export.csv',
    'Audiences2024/export.csv',
    'ad-platform-audiences/list.csv',
    'audience_lists/export.csv',
    'exports/customer-match/2026/all.csv',
    'ads/lookalike/seed.csv',
    'crm/leads-export/2026-08.csv',
    'crm/contacts_dump/latest.json',
    'meta-audiences/README.md', // everything under a matching directory, code and notes included
    // basename rules apply to every non-code extension, not an allowlist of data formats
    'exports/customer_match.xlsm',
    'exports/leads-export.db',
    'exports/leads-export.sqlite',
    'exports/customers-list.sqlite3',
    'exports/customer-match.numbers',
    'exports/customer-match.ods',
    'exports/leads-export.sql',
    'exports/customer-match', // no extension at all
    'exports/Customer Match 2026.XLSB',
  ]
  for (const p of denied) {
    test(`refuses ${p}`, () => {
      const v = importDenyVerdict(p)
      expect(v.denied).toBe(true)
      expect(v.reason).toBeTruthy()
      expect(isDeniedImportPath(p)).toBe(true)
    })
  }

  const allowed = [
    'services/ads-signal/gads_audit.py',
    'docs/campaigns/google-search-launch-2026-06-15.md',
    'apps/lander/index.html',
    'research/keywords/keyword-data.json',
    'audience-insights.md', // a note about audiences is not an export
    'src/components/AudienceChart.tsx',
    'crm/leads/import.ts', // "leads" alone is not an export directory
    'docs/customers/onboarding.md',
    'infra/customer-match-uploader.ts', // code named after the export it builds
    'docs/customer-match-how-to.md',
    'assets/customer-match-flow.png',
    'archive/lambda/audience_exporter.py', // code that builds exports, not an export
    'scripts/build-custom-audiences.py',
    'archive/lambda/audience-exporter-deploy.zip', // a Lambda bundle, not a data file
    'README.md',
    '',
  ]
  for (const p of allowed) {
    test(`allows ${p || '(empty)'}`, () => {
      expect(isDeniedImportPath(p)).toBe(false)
    })
  }
})
