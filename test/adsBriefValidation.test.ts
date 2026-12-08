import { describe, expect, test } from 'bun:test'
import {
  assertGeoTargetId,
  buildCampaignBudgetCreatePayload,
  validateBiddingStrategy,
} from '../src/core/integrations/googleAds'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateCampaignSpec, type AdsBrief, type AdsBriefCampaignSpec } from '../src/core/integrations/googleAdsOrchestrator'

const baseAdGroup = (): AdsBriefCampaignSpec['ad_groups'][number] => ({
  name: 'AG 1',
  keywords: [{ text: 'tile removal', match_type: 'PHRASE' }],
  ads: [{
    headlines: [{ text: 'One' }, { text: 'Two' }, { text: 'Three' }],
    descriptions: [{ text: 'First description.' }, { text: 'Second description.' }],
  }],
})

const baseCampaign = (over: Partial<AdsBriefCampaignSpec> = {}): AdsBriefCampaignSpec => ({
  name: 'Test Campaign',
  budget: { name: 'Test Budget', amount_usd: 10 },
  bidding_strategy: { type: 'MAXIMIZE_CONVERSIONS' },
  final_url: 'https://example.com',
  ad_groups: [baseAdGroup()],
  geo_target_ids: [1023191],
  ...over,
})

describe('validateBiddingStrategy', () => {
  test('accepts every valid strategy shape', () => {
    expect(validateBiddingStrategy({ type: 'MAXIMIZE_CONVERSIONS' })).toBeNull()
    expect(validateBiddingStrategy({ type: 'MANUAL_CPC' })).toBeNull()
    expect(validateBiddingStrategy({ type: 'TARGET_CPA', targetCpaUsd: 45 })).toBeNull()
    expect(validateBiddingStrategy({ type: 'MAXIMIZE_CONVERSION_VALUE', targetRoas: 3.5 })).toBeNull()
    expect(validateBiddingStrategy({ type: 'MAXIMIZE_CLICKS' })).toBeNull()
  })

  test('rejects unknown and wrong-case types with the valid list', () => {
    expect(validateBiddingStrategy({ type: 'target_cpa' })).toContain('case-sensitive')
    expect(validateBiddingStrategy({ type: 'TARGET_ROAS' })).toContain('is not one of')
    expect(validateBiddingStrategy({})).toContain('is not one of')
    expect(validateBiddingStrategy('MANUAL_CPC')).toContain('must be an object')
  })

  test('rejects the sunset enhancedCpcEnabled flag by name', () => {
    expect(validateBiddingStrategy({ type: 'MANUAL_CPC', enhancedCpcEnabled: true })).toContain('no longer supported')
  })

  test('rejects snake_case target_cpa_usd with the correct spelling', () => {
    expect(validateBiddingStrategy({ type: 'TARGET_CPA', target_cpa_usd: 45 })).toContain('targetCpaUsd')
  })

  test('rejects TARGET_CPA without a finite targetCpaUsd', () => {
    expect(validateBiddingStrategy({ type: 'TARGET_CPA' })).toContain('finite number')
    expect(validateBiddingStrategy({ type: 'TARGET_CPA', targetCpaUsd: '45' })).toBeTruthy()
    expect(validateBiddingStrategy({ type: 'TARGET_CPA', targetCpaUsd: Number.NaN })).toContain('finite number')
  })

  test('rejects unsupported extra keys', () => {
    expect(validateBiddingStrategy({ type: 'MAXIMIZE_CONVERSIONS', targetCpaUsd: 45 })).toContain('unsupported key')
  })
})

describe('assertGeoTargetId', () => {
  test('accepts bare numeric IDs as string or number', () => {
    expect(assertGeoTargetId(1023191)).toBe('1023191')
    expect(assertGeoTargetId(' 1023192 ')).toBe('1023192')
  })

  test('rejects resource names and junk', () => {
    expect(() => assertGeoTargetId('geoTargetConstants/1023191')).toThrow('numeric criterion ID')
    expect(() => assertGeoTargetId('1023191, 1023192')).toThrow()
    expect(() => assertGeoTargetId('')).toThrow()
  })
})

describe('buildCampaignBudgetCreatePayload', () => {
  test('builds the same payload shape the live path sends', () => {
    expect(buildCampaignBudgetCreatePayload({ name: 'B', amountUsd: 12.5 })).toEqual({
      create: { name: 'B', amountMicros: '12500000', deliveryMethod: 'STANDARD', explicitlyShared: false },
    })
  })

  test('refuses non-finite amounts instead of emitting "NaN"', () => {
    expect(() => buildCampaignBudgetCreatePayload({ name: 'B', amountUsd: undefined as unknown as number })).toThrow('finite dollar amount')
  })
})

describe('validateCampaignSpec', () => {
  test('a well-formed local campaign passes clean', () => {
    expect(validateCampaignSpec(baseCampaign())).toEqual([])
  })

  test('ENABLED with no geo requires explicit national opt-in', () => {
    const errors = validateCampaignSpec(baseCampaign({ status: 'ENABLED', geo_target_ids: undefined }))
    expect(errors.join(' ')).toContain('national_serving')
    expect(validateCampaignSpec(baseCampaign({ status: 'ENABLED', geo_target_ids: undefined, national_serving: true }))).toEqual([])
    expect(validateCampaignSpec(baseCampaign({ status: 'ENABLED' }))).toEqual([])
  })

  test('PAUSED with no geo is allowed (review before enabling)', () => {
    expect(validateCampaignSpec(baseCampaign({ geo_target_ids: undefined }))).toEqual([])
  })

  test('collects date, geo, budget, and bidding errors before any mutate', () => {
    const errors = validateCampaignSpec(
      baseCampaign({
        start_date: '2026-8-6',
        geo_target_ids: ['geoTargetConstants/1023191'],
        budget: { name: 'B', amount_usd: Number.NaN },
        bidding_strategy: { type: 'target_cpa' } as never,
      }),
    )
    expect(errors.length).toBe(4)
    expect(errors.join(' ')).toContain('YYYY-MM-DD')
    expect(errors.join(' ')).toContain('numeric criterion ID')
    expect(errors.join(' ')).toContain('amount_usd')
    expect(errors.join(' ')).toContain('case-sensitive')
  })

  test('rejects any status that is not exactly PAUSED or ENABLED', () => {
    // A casing typo passes the strict === 'ENABLED' checks downstream and silently
    // skips both the geo gate and the step-6 enable — must die in validation.
    expect(validateCampaignSpec(baseCampaign({ status: 'enabled' as never })).join(' ')).toContain("must be exactly 'PAUSED' or 'ENABLED'")
    expect(validateCampaignSpec(baseCampaign({ status: 'ENABLED ' as never })).join(' ')).toContain('must be exactly')
    expect(validateCampaignSpec(baseCampaign({ status: 'PAUSED' }))).toEqual([])
    expect(validateCampaignSpec(baseCampaign())).toEqual([])
  })

  test('rejects a reversed date range (orphan-budget prevention)', () => {
    const errors = validateCampaignSpec(baseCampaign({ start_date: '2026-10-01', end_date: '2026-09-01' }))
    expect(errors.join(' ')).toContain('on or before')
    expect(validateCampaignSpec(baseCampaign({ start_date: '2026-09-01', end_date: '2026-10-01' }))).toEqual([])
  })

  test('requires budget.name so the dry-run payload build cannot deref undefined', () => {
    const errors = validateCampaignSpec(baseCampaign({ budget: { amount_usd: 10 } as never }))
    expect(errors.join(' ')).toContain('budget.name')
  })

  test('rejects missing or malformed ad_groups/keywords/ads shapes', () => {
    expect(validateCampaignSpec(baseCampaign({ ad_groups: undefined as never })).join(' ')).toContain('ad_groups')
    expect(validateCampaignSpec(baseCampaign({ ad_groups: [] as never })).join(' ')).toContain('non-empty')
    const noKeywords = { ...baseAdGroup(), keywords: [] }
    expect(validateCampaignSpec(baseCampaign({ ad_groups: [noKeywords] as never })).join(' ')).toContain('keywords')
    const thinAd = { ...baseAdGroup(), ads: [{ headlines: [{ text: 'One' }], descriptions: [{ text: 'Only one.' }] }] }
    const errors = validateCampaignSpec(baseCampaign({ ad_groups: [thinAd] }))
    expect(errors.join(' ')).toContain('≥3 headlines')
    expect(errors.join(' ')).toContain('≥2 descriptions')
  })

  test('rejects zero/negative bidding numbers the builder would silently drop', () => {
    // buildBiddingFields drops falsy values via truthiness — a 0 ceiling that passed
    // validation would ship an uncapped Maximize Clicks campaign.
    expect(validateBiddingStrategy({ type: 'MAXIMIZE_CLICKS', cpcBidCeilingMicros: 0 })).toContain('positive')
    expect(validateBiddingStrategy({ type: 'MAXIMIZE_CONVERSION_VALUE', targetRoas: 0 })).toContain('positive')
    expect(validateBiddingStrategy({ type: 'TARGET_CPA', targetCpaUsd: -5 })).toContain('positive')
    expect(validateBiddingStrategy({ type: 'MAXIMIZE_CLICKS', cpcBidCeilingMicros: 500000 })).toBeNull()
  })
})

describe('briefs/example-brief.json', () => {
  const brief = JSON.parse(readFileSync(join(import.meta.dir, '..', 'briefs', 'example-brief.json'), 'utf-8')) as AdsBrief

  test('every campaign passes validation and stays paused', () => {
    expect(brief.campaigns.length).toBeGreaterThan(0)
    for (const campaign of brief.campaigns) {
      expect(validateCampaignSpec(campaign)).toEqual([])
      expect(campaign.status ?? 'PAUSED').toBe('PAUSED')
    }
  })

  test('ad text fits the responsive search ad limits', () => {
    for (const campaign of brief.campaigns) {
      for (const adGroup of campaign.ad_groups) {
        for (const ad of adGroup.ads) {
          for (const headline of ad.headlines) expect(headline.text.length).toBeLessThanOrEqual(30)
          for (const description of ad.descriptions) expect(description.text.length).toBeLessThanOrEqual(90)
          for (const path of [ad.path1, ad.path2]) expect((path ?? '').length).toBeLessThanOrEqual(15)
        }
      }
    }
  })
})
