/**
 * Google Ads campaign-brief orchestrator.
 *
 * Given a JSON brief describing one or more Search campaigns (budget,
 * bidding, ad groups, keywords, RSAs, negatives), walk the brief in
 * dependency order and create every resource via the mutate wrappers.
 *
 * Safety:
 *  - Every spend-capable resource is CREATED paused. A campaign whose brief
 *    says status: 'ENABLED' is then flipped to ENABLED as the FINAL step of
 *    its own apply (step 6, after budget/targeting/ads all landed). Its ad
 *    groups and ads stay PAUSED, so nothing serves until a human enables
 *    those in the UI. Campaigns without status ENABLED stay paused too.
 *  - dryRun=true checks every field locally (validateCampaignSpec) and sends
 *    only the budget payload to the Google Ads API with validateOnly=true.
 *    Nothing is created.
 *  - Partial progress is reported via onProgress callback so the
 *    caller (CLI or SPA SSE) can show what succeeded before any error.
 *
 * Rollback policy: we intentionally do NOT auto-delete created
 * resources on error. All created resources are PAUSED so there's no
 * accidental spend, and destroy operations would cascade in ways that
 * are hard to reason about from automation. The report includes every
 * resource name created so manual cleanup is trivial.
 */

import {
  createCampaignBudget,
  createSearchCampaign,
  createAdGroup,
  createKeywords,
  createResponsiveSearchAd,
  addCampaignNegativeKeywords,
  addCampaignLocationTargets,
  updateCampaignStatus,
  validateOperations,
  assertGaqlDate,
  assertGeoTargetId,
  buildCampaignBudgetCreatePayload,
  validateBiddingStrategy,
  type BiddingStrategy,
  type KeywordSpec,
  type ResponsiveSearchAdSpec,
} from './googleAds.js'

export interface AdsBriefAdSpec {
  headlines: Array<{ text: string; pinned?: 1 | 2 | 3 }>
  descriptions: Array<{ text: string; pinned?: 1 | 2 }>
  path1?: string
  path2?: string
}

export interface AdsBriefKeywordSpec {
  text: string
  match_type: 'EXACT' | 'PHRASE' | 'BROAD'
  cpc_bid_usd?: number
}

export interface AdsBriefAdGroupSpec {
  name: string
  cpc_bid_usd?: number
  keywords: AdsBriefKeywordSpec[]
  ads: AdsBriefAdSpec[]
}

export interface AdsBriefCampaignSpec {
  name: string
  budget: { name: string; amount_usd: number }
  bidding_strategy: BiddingStrategy
  start_date?: string // YYYY-MM-DD
  end_date?: string
  final_url: string
  ad_groups: AdsBriefAdGroupSpec[]
  campaign_negatives?: Array<{ text: string; match_type: 'EXACT' | 'PHRASE' | 'BROAD' }>
  /**
   * Google Ads geo target constant IDs. OMITTING THIS SERVES THE CAMPAIGN NATIONALLY —
   * there is no implicit local default. Resolve real IDs via geoTargetConstants:suggest.
   */
  geo_target_ids?: Array<string | number>
  /**
   * Explicit opt-in to national serving. An ENABLED campaign with no geo_target_ids is
   * rejected unless this is literally true — omitting geo must be a decision, not a typo.
   */
  national_serving?: boolean
  /** Defaults to PAUSED. Only set ENABLED if the brief is reviewed and ready to spend. */
  status?: 'PAUSED' | 'ENABLED'
}

export interface AdsBrief {
  brief_id: string
  client: string
  customer_id: string
  login_customer_id?: string
  campaigns: AdsBriefCampaignSpec[]
  /** Optional account-level negatives applied as a shared set. Not wired in v1. */
  account_level_negatives?: Array<{ text: string; match_type: 'EXACT' | 'PHRASE' | 'BROAD' }>
}

export type BriefProgressEvent =
  | { kind: 'brief_start'; briefId: string; dryRun: boolean }
  | { kind: 'budget_created'; name: string; resourceName: string }
  | { kind: 'campaign_created'; name: string; resourceName: string }
  | { kind: 'ad_group_created'; campaign: string; name: string; resourceName: string }
  | { kind: 'keywords_created'; adGroup: string; count: number }
  | { kind: 'ad_created'; adGroup: string; resourceName: string }
  | { kind: 'campaign_negatives_added'; campaign: string; count: number }
  | { kind: 'locations_added'; campaign: string; count: number }
  | { kind: 'campaign_enabled'; campaign: string }
  | { kind: 'dry_run_ok'; step: string; operations: number }
  | { kind: 'error'; step: string; error: string }
  | { kind: 'brief_complete'; status: 'success' | 'partial' | 'failed' | 'dry_run_ok' }

export interface BriefApplyReport {
  briefId: string
  customerId: string
  dryRun: boolean
  status: 'success' | 'partial' | 'failed' | 'dry_run_ok'
  created: {
    budgets: Array<{ name: string; resourceName: string }>
    campaigns: Array<{ name: string; resourceName: string }>
    adGroups: Array<{ campaign: string; name: string; resourceName: string }>
    keywords: Array<{ adGroup: string; count: number }>
    ads: Array<{ adGroup: string; resourceName: string }>
    negativesAdded: Array<{ campaign: string; count: number }>
    locationsAdded: Array<{ campaign: string; count: number }>
    enabledCampaigns: string[]
  }
  errors: Array<{ step: string; error: string }>
}

const PIN_HEADLINE: Record<1 | 2 | 3, 'HEADLINE_1' | 'HEADLINE_2' | 'HEADLINE_3'> = {
  1: 'HEADLINE_1',
  2: 'HEADLINE_2',
  3: 'HEADLINE_3',
}
const PIN_DESCRIPTION: Record<1 | 2, 'DESCRIPTION_1' | 'DESCRIPTION_2'> = {
  1: 'DESCRIPTION_1',
  2: 'DESCRIPTION_2',
}

function mapAdSpec(ad: AdsBriefAdSpec, adGroupResourceName: string, finalUrl: string, status: 'PAUSED' | 'ENABLED'): ResponsiveSearchAdSpec {
  return {
    adGroupResourceName,
    finalUrl,
    status,
    headlines: ad.headlines.map(h => ({
      text: h.text,
      ...(h.pinned ? { pinnedField: PIN_HEADLINE[h.pinned] } : {}),
    })),
    descriptions: ad.descriptions.map(d => ({
      text: d.text,
      ...(d.pinned ? { pinnedField: PIN_DESCRIPTION[d.pinned] } : {}),
    })),
    ...(ad.path1 ? { path1: ad.path1 } : {}),
    ...(ad.path2 ? { path2: ad.path2 } : {}),
  }
}

function mapKeywords(keywords: AdsBriefKeywordSpec[]): KeywordSpec[] {
  return keywords.map(k => ({
    text: k.text,
    matchType: k.match_type,
    cpcBidUsd: k.cpc_bid_usd,
  }))
}

/**
 * Local pre-flight for one campaign spec, run before ANY mutate in both the dry-run and
 * live paths. Briefs are raw JSON that isAdsBrief barely shapes, so everything the type
 * system claims must be re-checked here: every failure this catches would otherwise
 * surface only AFTER the budget (and possibly the campaign) already exists live — or
 * worse, not surface at all and serve nationally.
 */
export function validateCampaignSpec(campaign: AdsBriefCampaignSpec): string[] {
  const errors: string[] = []

  const biddingError = validateBiddingStrategy(campaign.bidding_strategy)
  if (biddingError) errors.push(biddingError)

  // status gates BOTH the national-serving check below and the step-6 enable via strict
  // === 'ENABLED' comparisons — a casing typo would silently skip them, so reject it here.
  if (campaign.status !== undefined && campaign.status !== 'PAUSED' && campaign.status !== 'ENABLED') {
    errors.push(`status must be exactly 'PAUSED' or 'ENABLED' (got '${String(campaign.status)}').`)
  }

  if (!campaign.budget || typeof campaign.budget.name !== 'string' || !campaign.budget.name.trim()) {
    errors.push('budget.name is required.')
  }
  if (typeof campaign.budget?.amount_usd !== 'number' || !Number.isFinite(campaign.budget.amount_usd) || campaign.budget.amount_usd <= 0) {
    errors.push('budget.amount_usd must be a positive finite number of dollars.')
  }

  for (const [key, value] of [['start_date', campaign.start_date], ['end_date', campaign.end_date]] as const) {
    if (value !== undefined) {
      try {
        assertGaqlDate(value, key)
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err))
      }
    }
  }
  // Lexical compare is correct for two valid YYYY-MM-DD strings; a reversed range passes
  // the remote budget-only validateOnly and would otherwise fail live AFTER the budget
  // mutate — the exact orphan-budget case the pre-flight exists to prevent.
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
  if (typeof campaign.start_date === 'string' && typeof campaign.end_date === 'string'
    && DATE_RE.test(campaign.start_date) && DATE_RE.test(campaign.end_date)
    && campaign.start_date > campaign.end_date) {
    errors.push('start_date must be on or before end_date.')
  }

  // Shape-check everything the apply loops iterate — raw JSON can omit any of these, and
  // an unguarded `for (const x of undefined)` would throw mid-apply (live: after the
  // budget and campaign already exist).
  if (!Array.isArray(campaign.ad_groups) || campaign.ad_groups.length === 0) {
    errors.push('ad_groups must be a non-empty array.')
  } else {
    for (const adGroup of campaign.ad_groups) {
      const agName = typeof adGroup?.name === 'string' ? adGroup.name : '(unnamed)'
      if (!Array.isArray(adGroup?.keywords) || adGroup.keywords.length === 0) {
        errors.push(`adgroup ${agName}: keywords must be a non-empty array.`)
      }
      if (!Array.isArray(adGroup?.ads) || adGroup.ads.length === 0) {
        errors.push(`adgroup ${agName}: ads must be a non-empty array.`)
      } else {
        for (const ad of adGroup.ads) {
          if (!Array.isArray(ad?.headlines) || ad.headlines.length < 3) errors.push(`ad in ${agName}: RSA requires ≥3 headlines.`)
          else if (ad.headlines.length > 15) errors.push(`ad in ${agName}: RSA allows ≤15 headlines.`)
          if (!Array.isArray(ad?.descriptions) || ad.descriptions.length < 2) errors.push(`ad in ${agName}: RSA requires ≥2 descriptions.`)
          else if (ad.descriptions.length > 4) errors.push(`ad in ${agName}: RSA allows ≤4 descriptions.`)
        }
      }
    }
  }

  for (const id of campaign.geo_target_ids ?? []) {
    try {
      assertGeoTargetId(id)
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err))
    }
  }

  // The one hazard this file exists to prevent: an ENABLED campaign with no location
  // criterion serves the entire country. Going national must be said out loud.
  const hasGeo = (campaign.geo_target_ids?.length ?? 0) > 0
  if (campaign.status === 'ENABLED' && !hasGeo && campaign.national_serving !== true) {
    errors.push('status ENABLED requires geo_target_ids, or national_serving: true to explicitly opt in to serving the whole country.')
  }

  return errors
}

export async function applyAdsBrief(
  brief: AdsBrief,
  options: {
    dryRun?: boolean
    onProgress?: (e: BriefProgressEvent) => void
  } = {},
): Promise<BriefApplyReport> {
  const dryRun = Boolean(options.dryRun)
  const emit = options.onProgress ?? (() => { /* noop */ })

  const report: BriefApplyReport = {
    briefId: brief.brief_id,
    customerId: brief.customer_id,
    dryRun,
    status: 'success',
    created: { budgets: [], campaigns: [], adGroups: [], keywords: [], ads: [], negativesAdded: [], locationsAdded: [], enabledCampaigns: [] },
    errors: [],
  }

  emit({ kind: 'brief_start', briefId: brief.brief_id, dryRun })

  // Every recorded error also reaches the event stream — emit-on-error is the only path,
  // so the CLI/SPA progress surfaces can never silently miss an error class.
  const recordError = (step: string, error: string) => {
    const err = { step, error }
    report.errors.push(err)
    emit({ kind: 'error', ...err })
  }

  // Dry-run path: local pre-flight on every campaign field the live path consumes
  // (bidding, status, dates, geo IDs, budget shape, ad-group/RSA shapes — all inside
  // validateCampaignSpec, shared with the live path so the two cannot drift), plus a
  // remote validateOnly for the budget payload of campaigns that passed locally.
  if (dryRun) {
    for (const campaign of brief.campaigns) {
      const specErrors = validateCampaignSpec(campaign)
      for (const specError of specErrors) recordError(`validate_campaign:${campaign.name}`, specError)
      // A locally-rejected campaign gets no remote round-trip: its budget payload may not
      // even be buildable (dollarsToMicros throws on non-finite amounts), and validating a
      // campaign that can never apply just burns API quota. Mirrors the live loop.
      if (specErrors.length > 0) continue
      try {
        const budgetResult = await validateOperations(
          brief.client,
          brief.customer_id,
          'campaignBudgets',
          [buildCampaignBudgetCreatePayload({ name: campaign.budget.name, amountUsd: campaign.budget.amount_usd, deliveryMethod: 'STANDARD' })],
          brief.login_customer_id,
        )
        if (!budgetResult.ok) {
          recordError(`validate_budget:${campaign.budget.name}`, budgetResult.error)
        } else {
          emit({ kind: 'dry_run_ok', step: `budget:${campaign.budget.name}`, operations: 1 })
        }
      } catch (err) {
        // The dry run must ALWAYS complete with a report — a throw here (network, payload
        // builder) becomes a recorded error, never an aborted brief.
        recordError(`validate_budget:${campaign.budget.name}`, err instanceof Error ? err.message : String(err))
      }
    }
    report.status = report.errors.length === 0 ? 'dry_run_ok' : 'failed'
    emit({ kind: 'brief_complete', status: report.status })
    return report
  }

  // Live create path.
  for (const campaign of brief.campaigns) {
    // 0. Local pre-flight — BEFORE any mutate, so an invalid campaign spec creates nothing
    // (no orphan budget, no campaign). Same checks the dry-run runs.
    const specErrors = validateCampaignSpec(campaign)
    if (specErrors.length > 0) {
      for (const specError of specErrors) recordError(`validate_campaign:${campaign.name}`, specError)
      report.status = 'partial'
      continue
    }
    try {
      // 1. Budget
      const budget = await createCampaignBudget(
        brief.client,
        brief.customer_id,
        { name: campaign.budget.name, amountUsd: campaign.budget.amount_usd, deliveryMethod: 'STANDARD' },
        brief.login_customer_id,
      )
      report.created.budgets.push({ name: campaign.budget.name, resourceName: budget.resourceName })
      emit({ kind: 'budget_created', name: campaign.budget.name, resourceName: budget.resourceName })

      // 2. Campaign — ALWAYS created PAUSED, even when the brief says ENABLED. The enable
      // is step 6, after geo/negatives/ad groups have all landed, so a failure anywhere in
      // between leaves a PAUSED campaign instead of a live untargeted one.
      const createdCampaign = await createSearchCampaign(
        brief.client,
        brief.customer_id,
        {
          name: campaign.name,
          budgetResourceName: budget.resourceName,
          biddingStrategy: campaign.bidding_strategy,
          startDate: campaign.start_date,
          endDate: campaign.end_date,
          status: 'PAUSED',
        },
        brief.login_customer_id,
      )
      report.created.campaigns.push({ name: campaign.name, resourceName: createdCampaign.resourceName })
      emit({ kind: 'campaign_created', name: campaign.name, resourceName: createdCampaign.resourceName })

      // 3. Location targeting. Deliberately BEFORE negatives and ad groups: a campaign with no
      // location criterion serves nationally, so this is the step that must not be skippable
      // by an error later in the brief.
      if (campaign.geo_target_ids && campaign.geo_target_ids.length > 0) {
        const geoResources = await addCampaignLocationTargets(
          brief.client,
          brief.customer_id,
          {
            campaignResourceName: createdCampaign.resourceName,
            geoTargetIds: campaign.geo_target_ids,
          },
          brief.login_customer_id,
        )
        report.created.locationsAdded.push({ campaign: campaign.name, count: geoResources.length })
        emit({ kind: 'locations_added', campaign: campaign.name, count: geoResources.length })
      }

      // 4. Campaign-level negatives (numbering continues: 5 = ad groups, 6 = enable)
      if (campaign.campaign_negatives && campaign.campaign_negatives.length > 0) {
        const negResources = await addCampaignNegativeKeywords(
          brief.client,
          brief.customer_id,
          {
            campaignResourceName: createdCampaign.resourceName,
            keywords: campaign.campaign_negatives.map(n => ({ text: n.text, matchType: n.match_type })),
          },
          brief.login_customer_id,
        )
        report.created.negativesAdded.push({ campaign: campaign.name, count: negResources.length })
        emit({ kind: 'campaign_negatives_added', campaign: campaign.name, count: negResources.length })
      }

      // 5. Ad groups → keywords → RSAs
      for (const adGroup of campaign.ad_groups) {
        const createdAdGroup = await createAdGroup(
          brief.client,
          brief.customer_id,
          {
            name: adGroup.name,
            campaignResourceName: createdCampaign.resourceName,
            cpcBidUsd: adGroup.cpc_bid_usd,
            status: 'PAUSED',
          },
          brief.login_customer_id,
        )
        report.created.adGroups.push({ campaign: campaign.name, name: adGroup.name, resourceName: createdAdGroup.resourceName })
        emit({ kind: 'ad_group_created', campaign: campaign.name, name: adGroup.name, resourceName: createdAdGroup.resourceName })

        if (adGroup.keywords.length > 0) {
          const keywordResources = await createKeywords(
            brief.client,
            brief.customer_id,
            createdAdGroup.resourceName,
            mapKeywords(adGroup.keywords),
            brief.login_customer_id,
          )
          report.created.keywords.push({ adGroup: adGroup.name, count: keywordResources.length })
          emit({ kind: 'keywords_created', adGroup: adGroup.name, count: keywordResources.length })
        }

        for (const ad of adGroup.ads) {
          const adSpec = mapAdSpec(ad, createdAdGroup.resourceName, campaign.final_url, 'PAUSED')
          const createdAd = await createResponsiveSearchAd(brief.client, brief.customer_id, adSpec, brief.login_customer_id)
          report.created.ads.push({ adGroup: adGroup.name, resourceName: createdAd.resourceName })
          emit({ kind: 'ad_created', adGroup: adGroup.name, resourceName: createdAd.resourceName })
        }
      }

      // 6. Enable — last, and only when the brief asked for it. Everything above landed, so
      // flipping to ENABLED now can't produce a live campaign missing its targeting.
      if (campaign.status === 'ENABLED') {
        await updateCampaignStatus(brief.client, brief.customer_id, createdCampaign.resourceName, 'ENABLED', brief.login_customer_id)
        report.created.enabledCampaigns.push(campaign.name)
        emit({ kind: 'campaign_enabled', campaign: campaign.name })
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      report.errors.push({ step: `campaign:${campaign.name}`, error: message })
      emit({ kind: 'error', step: `campaign:${campaign.name}`, error: message })
      report.status = 'partial'
      // Continue to next campaign — don't abort the whole brief. Every campaign is created
      // PAUSED and only enabled as its own final step, so an error here always leaves a
      // PAUSED (non-spending) campaign, never a live untargeted one.
    }
  }

  if (report.errors.length > 0 && report.created.campaigns.length === 0) {
    report.status = 'failed'
  } else if (report.errors.length > 0) {
    report.status = 'partial'
  } else {
    report.status = 'success'
  }

  emit({ kind: 'brief_complete', status: report.status })
  return report
}
