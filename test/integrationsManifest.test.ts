import { beforeEach, describe, expect, mock, test } from 'bun:test'

let rows: Array<{ platform: string; record: unknown }> = []
let shouldThrow = false

mock.module('../src/core/storage/postgres/connection.js', () => ({
  normalizeClientKey: (client: string) => client.trim().toLowerCase(),
  withDbClient: async <T>(fn: (db: { query: () => Promise<{ rows: typeof rows; rowCount: number }> }) => Promise<T>) => {
    if (shouldThrow) throw new Error('db unavailable')
    return fn({
      query: async () => ({ rows, rowCount: rows.length }),
    })
  },
}))

const {
  invalidateManifestCache,
  loadConnectedIntegrationsManifest,
} = await import('../src/core/integrations/manifest.js')

describe('connected integrations manifest', () => {
  beforeEach(() => {
    rows = []
    shouldThrow = false
    invalidateManifestCache('owner@example.com')
    invalidateManifestCache('empty@example.com')
  })

  test('renders safe IDs and discovery hints without secret values', async () => {
    rows = [
      {
        platform: 'ga4_mp',
        record: {
          accessToken: 'ga-secret',
          extra: { measurementId: 'G-TEST123456' },
        },
      },
      {
        platform: 'meta_capi',
        record: {
          accessToken: 'meta-token',
          extra: { pixelId: '1234567890', testEventCode: 'TEST123' },
        },
      },
      {
        platform: 'google_ads',
        record: { accessToken: 'google-token', email: 'owner@example.com' },
      },
      {
        platform: 'google_apps',
        record: {
          accessToken: 'apps-token',
          email: 'owner@example.com',
          requestedApps: ['search_console', 'adsense'],
        },
      },
      {
        platform: 'tiktok',
        record: { accessToken: 'tiktok-token', extra: { advertiserIds: ['7123456789', '7987654321'] } },
      },
    ]

    const manifest = await loadConnectedIntegrationsManifest('owner@example.com')

    expect(manifest).toContain('## Connected Integrations')
    expect(manifest).toContain('measurementId G-TEST123456, apiSecret configured')
    expect(manifest).toContain('pixelId 1234567890, accessToken configured, testEventCode TEST123')
    // connectedAs() redacts the email to 'connected' so workspace PII never
    // leaks into the system-prompt manifest (see manifest.ts).
    expect(manifest).toContain('Google Ads: connected (customer ID required at call time -- use google_ads_list_accounts to discover)')
    expect(manifest).toContain('Google Search Console: connected (siteUrl required at call time -- use gsc_list_sites to discover)')
    expect(manifest).toContain('Google AdSense: connected (account ID required at call time -- use adsense_list_accounts to discover)')
    expect(manifest).toContain('TikTok Ads: advertiserIds 7123456789, 7987654321')
    expect(manifest).not.toContain('ga-secret')
    expect(manifest).not.toContain('meta-token')
    expect(manifest).not.toContain('google-token')
    expect(manifest).not.toContain('apps-token')
    expect(manifest).not.toContain('tiktok-token')
  })

  test('returns empty string for empty workspaces and database failures', async () => {
    expect(await loadConnectedIntegrationsManifest('empty@example.com')).toBe('')

    invalidateManifestCache('empty@example.com')
    shouldThrow = true
    expect(await loadConnectedIntegrationsManifest('empty@example.com')).toBe('')
  })
})
