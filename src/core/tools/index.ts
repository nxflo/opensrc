import type Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'
import { capiConfigureTool, capiStatusTool, capiSendEventTool, capiTestTool, capiDisconnectTool } from './capi.js'
import { ga4ConfigureTool, ga4StatusTool, ga4SendEventTool, ga4TestTool, ga4DisconnectTool } from './ga4.js'
import { gtmListTagsTool, gtmListTriggersTool, gtmListVariablesTool, gtmCreateTagTool, gtmCreateTriggerTool, gtmCreateVariableTool, gtmCreateGA4TagTool, gtmCreateMetaPixelTagTool, gtmCreateGoogleAdsTagTool, gtmDeleteTagTool, gtmPublishTool } from './gtm.js'
import {
  createGoogleDriveFile,
  createGoogleCalendarEvent,
  disconnectGoogleCalendar,
  getGoogleCalendarConnectionStatus,
  getGoogleCalendarFreeBusy,
  listGoogleDriveFiles,
  listGoogleGmailMessages,
  listGoogleCalendarEvents,
  readGoogleSheetsValues,
  sendGoogleGmailMessage,
  triggerGoogleCalendarSyncFunction,
  writeGoogleSheetsValues,
} from '../integrations/googleCalendar.js'
import { listGoogleCalendarAuditEvents } from '../integrations/googleCalendarAudit.js'
import { ToolRegistry } from './registry.js'
import { defineTool, toolError, toolOk } from './types.js'
import type { MarketingTool } from './types.js'
import { AGENT_TYPE_NAMES, AgentClarificationRequested } from '../agents/types.js'
import { SkillRegistry } from '../skills/registry.js'
import { campaignBuilderSkill } from '../skills/builtin/campaignBuilder.js'
import { adAuditSkill } from '../skills/builtin/adAudit.js'
import { abTestSkill } from '../skills/builtin/abTest.js'
import { brandOnboardSkill } from '../skills/builtin/brandOnboard.js'
import { seoIndexSkill } from '../skills/builtin/seoIndex.js'
import { fullFunnelSkill } from '../skills/builtin/fullFunnel.js'
import { launchPlaybookSkill } from '../skills/builtin/launchPlaybook.js'
import { performanceReviewSkill } from '../skills/builtin/performanceReview.js'
import { contentEngineSkill } from '../skills/builtin/contentEngine.js'
import { crisisResponseSkill } from '../skills/builtin/crisisResponse.js'
import { getBrandVoiceTool, saveBrandVoiceTool } from './brandVoice.js'
import { getPersonasTool, savePersonaTool } from './personas.js'
import { saveOfferTool } from './offers.js'
import { saveCompetitorTool } from './competitors.js'
import { buildCampaignBriefTool } from './campaignBrief.js'
import { listCampaignsTool, saveCampaignTool } from './contentLibrary.js'
import { getAdPerformanceTool, saveAdPerformanceTool } from './adPerformance.js'
import { deployTrackingTool } from './pixelDeploy.js'
import {
  getMetaAdsConnectionStatus,
  listAdAccounts,
  listCampaigns as listMetaCampaigns,
  getCampaignInsights,
  getAdAccountInsights,
  getAdSetInsights,
  getAudienceSizes,
} from '../integrations/metaAds.js'
import { createWebhook, listWebhooks, deleteWebhook, fireOutboundWebhook, sendWebhook } from '../integrations/webhooks.js'
import { getGoogleAdsConnectionStatus, listGoogleAdsAccounts, listGoogleAdsCampaigns, getGoogleAdsCampaignInsights, getGoogleAdsAccountInsights, getGoogleAdsKeywordInsights } from '../integrations/googleAds.js'
import { GOOGLE_ADS_READ_TOOL_NAMES, GOOGLE_ADS_REPORT_TOOLS } from './googleAdsReports.js'
import { applySkillToolGrants } from './skillToolGrants.js'
import { getTiktokConnectionStatus, listTiktokAdAccounts, listTiktokCampaigns, getTiktokInsights } from '../integrations/tiktokAds.js'
import { getPinterestConnectionStatus, listPinterestAdAccounts, listPinterestCampaigns, getPinterestInsights } from '../integrations/pinterestAds.js'
import { getLinkedinConnectionStatus, listLinkedinAdAccounts, listLinkedinCampaigns, getLinkedinInsights } from '../integrations/linkedinAds.js'
import { getSnapchatConnectionStatus, listSnapchatOrganizations, listSnapchatAdAccounts, listSnapchatCampaigns, getSnapchatCampaignStats } from '../integrations/snapchatAds.js'
import { adsenseListAccountsTool, adsenseEarningsTool, adsenseReportTool } from './adsense.js'
import { gscListSitesTool, gscInspectUrlTool, gscIndexCoverageTool, gscListSitemapsTool, gscSearchAnalyticsTool } from './searchConsole.js'
import { googleAnalyticsStatusTool, googleAnalyticsListPropertiesTool, googleAnalyticsRunReportTool, googleAnalyticsTrafficSummaryTool } from './googleAnalytics.js'
import { wordpressStatusTool, wordpressConnectTool, wordpressDisconnectTool, wordpressListPagesTool, wordpressGetPageTool, wordpressUpdatePageTool, wordpressAuditSchemaTool, wordpressPurgeCacheTool } from './wordpress.js'
import { narrateTool, listVoicesTool, voiceUsageTool } from './narrate.js'
import { webSearchTool } from './webSearch.js'
import { groundClaimTool } from './groundClaim.js'
import { retrieveKnowledgeTool } from './knowledge.js'
import { getPublicHostname, getPublicUrl } from '../../shared/config/deployment.js'
import { cloudRunListRevisionsTool, cloudRunSetTrafficTool, cloudSqlQueryTool } from './cloudOps.js'
import { metaCreateCampaignTool, metaPauseCampaignTool, metaUpdateCampaignTool } from './metaAdsWrites.js'
import {
  adcpBuildMediaPlanTool,
  adcpGetProductsTool,
  adcpListSellersTool,
  adcpStatusTool,
} from './adcp.js'
import {
  crmCreateActivityTool,
  crmCreateContactTool,
  crmCreateDealTool,
  crmListContactsTool,
  crmListDealsTool,
  crmPipelineTool,
  crmUpdateDealTool,
} from './crm.js'

type DnsProvider = 'cloudflare' | 'route53'

const VALID_HOSTNAME_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/
const VALID_IPV4_RE = /^(\d{1,3}\.){3}\d{1,3}$/
const VALID_IPV6_RE = /^[0-9a-f:]+$/i

function normalizeDomain(raw: string): string {
  return raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^\.+/, '').replace(/\.+$/, '')
}

function isValidHostname(domain: string): boolean {
  return VALID_HOSTNAME_RE.test(domain) && domain.length <= 253
}

function isValidIpv4(ip: string): boolean {
  if (!VALID_IPV4_RE.test(ip)) return false
  return ip.split('.').every(octet => { const n = Number(octet); return n >= 0 && n <= 255 })
}

function isValidIpv6(ip: string): boolean {
  return VALID_IPV6_RE.test(ip) && ip.length <= 45
}

function sanitizeIpList(ips: string[] | undefined, validator: (ip: string) => boolean): string[] {
  if (!ips?.length) return []
  return ips.map(ip => ip.trim()).filter(ip => ip && validator(ip))
}

function clampTtl(ttl: number | undefined): number {
  if (!ttl || !Number.isFinite(ttl)) return 300
  return Math.max(60, Math.min(86400, Math.floor(ttl)))
}

function buildDnsConnectLinks(provider: DnsProvider, domain: string, workspaceHost: string, appTarget: string): string[] {
  const providerSpecific = provider === 'cloudflare'
    ? ['[Cloudflare Dashboard (DNS)](https://dash.cloudflare.com/)']
    : ['[AWS Route 53 Hosted Zones](https://console.aws.amazon.com/route53/v2/hostedzones#)']

  return [
    ...providerSpecific,
    '[Google Domains](https://domains.google.com/registrar)',
    '[GoDaddy DNS](https://dcc.godaddy.com/control/dns)',
    '[Namecheap Domains](https://ap.www.namecheap.com/domains/domain-list/domain/)',
    '',
    `Target host: \`${workspaceHost}\``,
    `Points to app: \`${appTarget}\``,
    `Primary domain: \`${domain}\``,
  ]
}

function buildDnsRecordLines(params: {
  domain: string
  workspaceSubdomain: string
  appTarget: string
  includeRootARecords?: boolean
  includeRootAAAARecords?: boolean
  includeMailboxRecords?: boolean
  includeVerificationRecords?: boolean
  ttlSeconds?: number
  apexARecords?: string[]
  apexAAAARecords?: string[]
  verificationToken?: string
}): string[] {
  const domain = params.domain
  const workspaceHost = `${params.workspaceSubdomain}.${domain}`
  const ttl = clampTtl(params.ttlSeconds)
  const lines: string[] = [
    '### Required records',
    `- **CNAME** \`${workspaceHost}\` → \`${params.appTarget}\` (TTL ${ttl}s)`,
  ]

  if (params.includeRootARecords) {
    const records = sanitizeIpList(params.apexARecords, isValidIpv4)
    if (records.length === 0) {
      lines.push('- **A** `@` → replace with your workspace ingress IPv4')
    } else {
      for (const ip of records) {
        lines.push(`- **A** \`@\` → \`${ip}\` (TTL ${ttl}s)`)
      }
    }
  }

  if (params.includeRootAAAARecords) {
    const records = sanitizeIpList(params.apexAAAARecords, isValidIpv6)
    if (records.length === 0) {
      lines.push('- **AAAA** `@` → replace with your workspace ingress IPv6')
    } else {
      for (const ip of records) {
        lines.push(`- **AAAA** \`@\` → \`${ip}\` (TTL ${ttl}s)`)
      }
    }
  }

  if (params.includeMailboxRecords) {
    lines.push('- **MX** `@` → `10 ASPMX.L.GOOGLE.COM`')
    lines.push('- **MX** `@` → `20 ALT1.ASPMX.L.GOOGLE.COM`')
    lines.push('- **MX** `@` → `30 ASPMX2.GOOGLEMAIL.COM`')
    lines.push('- **TXT** `@` → `"v=spf1 include:_spf.google.com ~all"`')
    lines.push(`- **TXT** \`_dmarc\` → "v=DMARC1; p=none; rua=mailto:dmarc-reports@${domain}"`)
  }

  if (params.includeVerificationRecords) {
    const token = (params.verificationToken || 'replace-with-your-verify-token').trim()
    lines.push(`- **TXT** \`@\` → \`google-site-verification=${token}\``)
    lines.push(`- **CNAME** \`_acme-challenge.${workspaceHost}\` → \`_acme-challenge.${params.appTarget}\``)
  }

  return lines
}

const generateContentCalendarTool = defineTool({
  name: 'generate_content_calendar',
  description: 'Generate a social media content calendar for a given timeframe and platform. Returns a ready-to-use posting schedule with captions, content types, and posting times.',
  inputSchema: z.object({
    platform: z.enum(['instagram', 'facebook', 'both']),
    weeks: z.number(),
    postsPerWeek: z.number(),
    theme: z.string().optional(),
    offer: z.string().optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: (input) => {
    return toolOk(
      `Generate a ${input.weeks}-week content calendar for ${input.platform} at ${input.postsPerWeek} posts/week${input.theme ? ` focused on "${input.theme}"` : ''}${input.offer ? ` featuring the offer: ${input.offer}` : ''}. Format as a table: Week | Day | Post Type | Caption | Hashtags | Best Time to Post.`
    )
  },
})

const googleAdsCopyTool = defineTool({
  name: 'google_ads_copy',
  description: 'Generate Google Search ad copy — 15 headlines and 4 descriptions — for a specific service or offer. All copy respects Google character limits (30 chars headlines, 90 chars descriptions).',
  inputSchema: z.object({
    service: z.string(),
    keywords: z.string(),
    location: z.string().optional(),
    usp: z.string().optional(),
    cta: z.string().optional(),
    displayPath: z.string().optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: (input) => {
    return toolOk(
      `Generate Google Search ad copy for "${input.service}"${input.location ? ` in ${input.location}` : ''}. Keywords: ${input.keywords}. USP: ${input.usp ?? 'not specified'}. CTA: ${input.cta ?? 'not specified'}. Display path: ${input.displayPath ?? 'not specified'}. Format: 15 headlines (<=30 chars each, labeled H1-H15) and 4 descriptions (<=90 chars each, labeled D1-D4). Flag any that are over the character limit.`
    )
  },
})

const smsCampaignTool = defineTool({
  name: 'sms_campaign',
  description: 'Write an SMS marketing campaign — single blast or multi-message sequence. All messages stay under 160 characters including opt-out language.',
  inputSchema: z.object({
    goal: z.string(),
    offer: z.string(),
    count: z.number().optional(),
    urgency: z.string().optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: (input) => {
    const count = input.count ?? 1
    return toolOk(
      `Write ${count === 1 ? 'a single SMS' : `a ${count}-message SMS sequence`} for goal: "${input.goal}". Offer: ${input.offer}${input.urgency ? `. Urgency: ${input.urgency}` : ''}. Each message must be <=160 chars including "Reply STOP to opt out" and brand name. Show character count for each.`
    )
  },
})

const dnsSetupPlanTool = defineTool({
  name: 'dns_setup_plan',
  description: 'Build a concrete DNS setup plan with a provider-agnostic record checklist plus one-click DNS dashboard links.',
  inputSchema: z.object({
    domain: z.string(),
    workspaceSubdomain: z.string().optional(),
    appTargetHostname: z.string().optional(),
    includeRootARecords: z.boolean().optional(),
    includeRootAAAARecords: z.boolean().optional(),
    includeMailboxRecords: z.boolean().optional(),
    includeVerificationRecords: z.boolean().optional(),
    ttlSeconds: z.number().optional(),
    apexARecords: z.array(z.string()).optional(),
    apexAAAARecords: z.array(z.string()).optional(),
    verificationToken: z.string().optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: (input, ctx) => {
    const domain = normalizeDomain(input.domain)
    const workspaceSubdomain = (input.workspaceSubdomain || ctx.client).trim().toLowerCase().replace(/[^a-z0-9-]/g, '-')
    const appTarget = (input.appTargetHostname || getPublicHostname()).trim()

    if (!isValidHostname(domain)) return toolError('Invalid domain. Provide a valid hostname like "example.com".')

    const records = buildDnsRecordLines({
      domain,
      workspaceSubdomain,
      appTarget,
      includeRootARecords: input.includeRootARecords,
      includeRootAAAARecords: input.includeRootAAAARecords,
      includeMailboxRecords: input.includeMailboxRecords,
      includeVerificationRecords: input.includeVerificationRecords,
      ttlSeconds: input.ttlSeconds,
      apexARecords: input.apexARecords,
      apexAAAARecords: input.apexAAAARecords,
      verificationToken: input.verificationToken,
    })
    const links = buildDnsConnectLinks('cloudflare', domain, `${workspaceSubdomain}.${domain}`, appTarget)

    return toolOk([
      `## DNS setup checklist for \`${workspaceSubdomain}.${domain}\``,
      '',
      'Open your DNS provider from these links, then add the records below.',
      '',
      ...records,
      '',
      '### Quick links',
      ...links.map(link => `- ${link}`),
      '',
      '- Add the CNAME first, then wait for propagation before validating.',
      '- Keep TTL 60–300 seconds for first rollout, then raise once stable.',
    ].join('\n'))
  },
})

const dnsConnectLinksToolSchema = z.object({
  domain: z.string(),
  workspaceSubdomain: z.string().optional(),
  appTargetHostname: z.string().optional(),
  provider: z.enum(['cloudflare', 'route53']),
  zoneName: z.string().optional(),
  includeRootARecords: z.boolean().optional(),
  includeRootAAAARecords: z.boolean().optional(),
  includeMailboxRecords: z.boolean().optional(),
  includeVerificationRecords: z.boolean().optional(),
  ttlSeconds: z.number().optional(),
  verificationToken: z.string().optional(),
  apexARecords: z.array(z.string()).optional(),
  apexAAAARecords: z.array(z.string()).optional(),
})

const createDnsConnectLinksToolResult = (input: {
  domain: string
  workspaceSubdomain?: string
  appTargetHostname?: string
  provider: DnsProvider
  zoneName?: string
  includeRootARecords?: boolean
  includeRootAAAARecords?: boolean
  includeMailboxRecords?: boolean
  includeVerificationRecords?: boolean
  ttlSeconds?: number
  verificationToken?: string
  apexARecords?: string[]
  apexAAAARecords?: string[]
}): ReturnType<typeof toolOk> => {
  const domain = normalizeDomain(input.domain)
  const workspaceSubdomain = (input.workspaceSubdomain || 'client').trim().toLowerCase().replace(/[^a-z0-9-]/g, '-')
  const appTarget = (input.appTargetHostname || getPublicHostname()).trim()

  if (!isValidHostname(domain)) return toolError('domain must be a valid hostname (for example "example.com").')

  const records = buildDnsRecordLines({
    domain,
    workspaceSubdomain,
    appTarget,
    includeRootARecords: input.includeRootARecords,
    includeRootAAAARecords: input.includeRootAAAARecords,
    includeMailboxRecords: input.includeMailboxRecords,
    includeVerificationRecords: input.includeVerificationRecords,
    ttlSeconds: input.ttlSeconds,
    apexARecords: input.apexARecords,
    apexAAAARecords: input.apexAAAARecords,
    verificationToken: input.verificationToken,
  })
  const links = buildDnsConnectLinks(input.provider, domain, `${workspaceSubdomain}.${domain}`, appTarget)
  const heading = input.provider === 'route53' ? 'AWS Route53' : 'Cloudflare'
  const zoneHint = input.zoneName
    ? `Target zone: ${input.zoneName}.`
    : 'Target zone: choose the matching zone for this customer in the provider console.'

  return toolOk([
    `## ${heading} DNS setup links for \`${workspaceSubdomain}.${domain}\``,
    '',
    zoneHint,
    '',
    ...records,
    '',
    '### One-click links',
    ...links.map(link => `- ${link}`),
    '',
    '- Add records to the matching zone, then verify DNS propagation before continuing.',
    '- Click the provider link first, then use the checklist above inside their DNS records editor.',
  ].join('\n'))
}

const dnsConnectLinksTool = defineTool({
  name: 'dns_connect_links',
  description: 'Generate provider-specific one-click DNS setup links and exact record checklist (no code to paste).',
  inputSchema: dnsConnectLinksToolSchema,
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: (input) => {
    return createDnsConnectLinksToolResult({
      ...input,
      provider: input.provider === 'route53' ? 'route53' : 'cloudflare',
    })
  },
})

const analyzeCopyTool = defineTool({
  name: 'analyze_copy',
  description: "Score and critique existing copy against the client's brand voice and direct-response best practices. Returns specific rewrites for weak elements.",
  inputSchema: z.object({
    copy: z.string(),
    type: z.enum(['ad', 'email', 'landing_page', 'social', 'sms', 'other']),
    goal: z.string().optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: (input) => {
    return toolOk(
      `Analyze this ${input.type} copy against the client's brand voice and direct-response best practices:\n\n"${input.copy}"\n\nGoal: ${input.goal ?? 'not specified'}\n\nProvide: (1) Overall score /10, (2) What's working, (3) What's weak and why, (4) Specific rewrite suggestions for the 3 weakest elements.`
    )
  },
})

const generateEmailSequenceTool = defineTool({
  name: 'generate_email_sequence',
  description: 'Write a complete multi-email sequence and save it to the campaign library. Use for welcome flows, nurture sequences, promotional campaigns, or re-engagement.',
  inputSchema: z.object({
    sequenceType: z.enum(['welcome', 'nurture', 'promotional', 'reengagement', 'post_purchase', 'custom']),
    emailCount: z.number(),
    offer: z.string(),
    audience: z.string().optional(),
    tone: z.string().optional(),
    save: z.boolean().optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: (input) => {
    const save = input.save !== false
    return toolOk(
      `Write a ${input.emailCount}-email ${input.sequenceType} sequence for offer: "${input.offer}". Audience: ${input.audience ?? 'per brand context'}. Tone notes: ${input.tone ?? 'per brand voice'}. Format each email as: Subject Line | Preview Text | Body. ${save ? 'After writing, save the full sequence to the campaign library.' : ''}`
    )
  },
})

const googleCalendarConnectionStatusTool = defineTool({
  name: 'google_calendar_connection_status',
  description: 'Check whether Google apps are connected for this workspace and return connection metadata.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    const status = await getGoogleCalendarConnectionStatus(ctx.client)
    if (!status.connected) return toolOk('Google apps are not connected for this workspace.')
    return toolOk([
      'Google apps are connected.',
      status.email ? `Email: ${status.email}` : '',
      status.calendarId ? `Calendar ID: ${status.calendarId}` : '',
      status.scope ? `Scope: ${status.scope}` : '',
      status.expiresAt ? `Access token expires: ${status.expiresAt}` : '',
      Array.isArray(status.requestedApps) && status.requestedApps.length > 0
        ? `Requested apps: ${status.requestedApps.join(', ')}`
        : '',
    ].filter(Boolean).join('\n'))
  },
})

const googleAppsAccessMatrixTool = defineTool({
  name: 'google_apps_access_matrix',
  description: 'Show Google app-by-app access status for this workspace (requested, granted, missing scopes, and auth mode).',
  inputSchema: z.object({
    onlyMissing: z.boolean().optional(),
    showScopes: z.boolean().optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    const status = await getGoogleCalendarConnectionStatus(ctx.client)
    const requested = new Set(status.requestedApps ?? [])
    const appAccess: Record<string, boolean> = status.appAccess ? { ...status.appAccess } : {}
    const available = status.availableApps ?? []
    const onlyMissing = input.onlyMissing === true
    const showScopes = input.showScopes === true

    const lines: string[] = []
    lines.push(status.connected
      ? `Google apps connection: connected${status.email ? ` (${status.email})` : ''}`
      : 'Google apps connection: disconnected')
    if (status.connectedAt) lines.push(`Connected at: ${status.connectedAt}`)
    if (status.updatedAt) lines.push(`Updated at: ${status.updatedAt}`)
    if (Array.isArray(status.grantedScopes)) {
      lines.push(`Granted scopes: ${status.grantedScopes.length}`)
    }
    lines.push('')
    lines.push('App access matrix:')

    let rendered = 0
    for (const app of available) {
      const isRequested = requested.has(app.key)
      const isGranted = Boolean(appAccess[app.key])
      if (onlyMissing && (!isRequested || isGranted)) continue

      let state = 'missing'
      if (!isRequested) state = 'not-requested'
      if (isRequested && isGranted) state = 'granted'
      const row = [`- ${app.key}`, `state: ${state}`, `auth: ${app.authMode}`]
      if (app.notes) row.push(`notes: ${app.notes}`)
      if (showScopes && app.requiredScopes.length > 0) {
        row.push(`scopes: ${app.requiredScopes.join(', ')}`)
      }
      lines.push(row.join(' | '))
      rendered++
    }

    if (rendered === 0) {
      lines.push('- No rows matched current filters.')
    }

    return toolOk(lines.join('\n'))
  },
})

const googleGmailListMessagesTool = defineTool({
  name: 'google_gmail_list_messages',
  description: 'List recent Gmail messages for the connected workspace account.',
  inputSchema: z.object({
    query: z.string().optional(),
    maxResults: z.number().optional(),
    labels: z.array(z.string()).optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    return toolOk(await listGoogleGmailMessages(ctx.client, input))
  },
})

const googleDriveListFilesTool = defineTool({
  name: 'google_drive_list_files',
  description: 'List Google Drive files for the connected workspace account.',
  inputSchema: z.object({
    query: z.string().optional(),
    pageSize: z.number().optional(),
    sharedWithMe: z.boolean().optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    return toolOk(await listGoogleDriveFiles(ctx.client, input))
  },
})

const googleSheetsReadValuesTool = defineTool({
  name: 'google_sheets_read_values',
  description: 'Read values from a Google Sheet range.',
  inputSchema: z.object({
    spreadsheetId: z.string(),
    range: z.string().optional(),
    majorDimension: z.enum(['ROWS', 'COLUMNS']).optional(),
    valueRenderOption: z.enum(['FORMATTED_VALUE', 'UNFORMATTED_VALUE', 'FORMULA']).optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    return toolOk(await readGoogleSheetsValues(ctx.client, input))
  },
})

const googleGmailSendMessageTool = defineTool({
  name: 'google_gmail_send_message',
  description: 'Send an email via Gmail for the connected workspace account.',
  inputSchema: z.object({
    to: z.union([z.string(), z.array(z.string())]),
    cc: z.union([z.string(), z.array(z.string())]).optional(),
    bcc: z.union([z.string(), z.array(z.string())]).optional(),
    subject: z.string(),
    textBody: z.string().optional(),
    htmlBody: z.string().optional(),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    return toolOk(await sendGoogleGmailMessage(ctx.client, input))
  },
})

const googleDriveCreateFileTool = defineTool({
  name: 'google_drive_create_file',
  description: 'Create a file in Google Drive for the connected workspace account.',
  inputSchema: z.object({
    name: z.string(),
    mimeType: z.string().optional(),
    folderId: z.string().optional(),
    description: z.string().optional(),
    content: z.string().optional(),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    return toolOk(await createGoogleDriveFile(ctx.client, input))
  },
})

const googleSheetsWriteValuesTool = defineTool({
  name: 'google_sheets_write_values',
  description: 'Write a 2D value array into a Google Sheet range.',
  inputSchema: z.object({
    spreadsheetId: z.string(),
    range: z.string(),
    values: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
    majorDimension: z.enum(['ROWS', 'COLUMNS']).optional(),
    valueInputOption: z.enum(['RAW', 'USER_ENTERED']).optional(),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    return toolOk(await writeGoogleSheetsValues(ctx.client, input))
  },
})

const googleCalendarListEventsTool = defineTool({
  name: 'google_calendar_list_events',
  description: 'List Google Calendar events for a time window. Requires workspace Google Calendar OAuth connection.',
  inputSchema: z.object({
    calendarId: z.string().optional(),
    timeMin: z.string().optional(),
    timeMax: z.string().optional(),
    maxResults: z.number().optional(),
    query: z.string().optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    return toolOk(await listGoogleCalendarEvents(ctx.client, input))
  },
})

const googleCalendarCreateEventTool = defineTool({
  name: 'google_calendar_create_event',
  description: 'Create a Google Calendar event for this workspace.',
  inputSchema: z.object({
    summary: z.string(),
    start: z.string(),
    end: z.string(),
    timeZone: z.string().optional(),
    description: z.string().optional(),
    location: z.string().optional(),
    attendees: z.array(z.string()).optional(),
    calendarId: z.string().optional(),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    return toolOk(await createGoogleCalendarEvent(ctx.client, input))
  },
})

const googleCalendarFreeBusyTool = defineTool({
  name: 'google_calendar_freebusy',
  description: 'Return busy blocks for one or more Google calendars in a time window.',
  inputSchema: z.object({
    timeMin: z.string(),
    timeMax: z.string(),
    timeZone: z.string().optional(),
    calendarIds: z.array(z.string()).optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    return toolOk(await getGoogleCalendarFreeBusy(ctx.client, input))
  },
})

const googleCloudScheduleSyncTool = defineTool({
  name: 'google_cloud_schedule_sync',
  description: 'Invoke a configured Google Cloud Function to run asynchronous calendar sync/scheduling work.',
  inputSchema: z.object({
    reason: z.string().optional(),
    dryRun: z.boolean().optional(),
    from: z.string().optional(),
    to: z.string().optional(),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    return toolOk(await triggerGoogleCalendarSyncFunction(ctx.client, input))
  },
})

const googleCalendarDisconnectTool = defineTool({
  name: 'google_calendar_disconnect',
  description: 'Disconnect Google Calendar for this workspace by removing stored OAuth tokens.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (_input, ctx) => {
    const removed = await disconnectGoogleCalendar(ctx.client)
    return toolOk(removed
      ? 'Google Calendar disconnected for this workspace.'
      : 'Google Calendar was not connected for this workspace.')
  },
})

const googleCalendarAuditLogTool = defineTool({
  name: 'google_calendar_audit_log',
  description: 'List recent Google Calendar integration audit events for this workspace.',
  inputSchema: z.object({
    limit: z.number().optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    const limit = input.limit === undefined
      ? 10
      : Math.max(1, Math.min(50, Math.floor(input.limit)))
    const events = await listGoogleCalendarAuditEvents(ctx.client, limit)
    if (events.length === 0) return toolOk('No Google Calendar audit events found for this workspace.')

    return toolOk(events.map(event => {
      const bits = [`- ${event.at}`, event.action]
      if (event.source) bits.push(`source: ${event.source}`)
      if (event.actor) bits.push(`actor: ${event.actor}`)
      if (event.email) bits.push(`email: ${event.email}`)
      if (event.detail) bits.push(`detail: ${event.detail}`)
      return bits.join(' | ')
    }).join('\n'))
  },
})

const skillRegistry = new SkillRegistry()
skillRegistry
  .register({ ...campaignBuilderSkill, provenance: 'builtin' })
  .register({ ...adAuditSkill, provenance: 'builtin' })
  .register({ ...abTestSkill, provenance: 'builtin' })
  .register({ ...brandOnboardSkill, provenance: 'builtin' })
  .register({ ...seoIndexSkill, provenance: 'builtin' })
  .register({ ...fullFunnelSkill, provenance: 'builtin' })
  .register({ ...launchPlaybookSkill, provenance: 'builtin' })
  .register({ ...performanceReviewSkill, provenance: 'builtin' })
  .register({ ...contentEngineSkill, provenance: 'builtin' })
  .register({ ...crisisResponseSkill, provenance: 'builtin' })

/**
 * Register markdown skills from `src/core/skills/vault-skills/` (a symlink into the vault
 * at `90 Meta/Skills/`). Called at daemon boot; NOT synchronous because it does file I/O.
 *
 * On skill_id collision: markdown wins (vault is source of truth). Any collision is logged
 * so it's visible at boot-time — if a markdown file accidentally names itself the same as
 * a builtin, you'll see it in the startup output.
 *
 * Errors in individual files are logged but do not block boot — the daemon keeps running
 * with the skills that did load successfully.
 */
export async function registerMarkdownSkills(dir?: string): Promise<{
  loaded: string[]
  overrode: string[]
  duplicates: string[]
  skipped: { file: string; reason: string }[]
  errors: { file: string; reason: string }[]
}> {
  const { loadMarkdownSkills } = await import('../skills/markdownLoader.js')
  const resolvedDir = dir ?? new URL('../skills/vault-skills/', import.meta.url).pathname
  const result = await loadMarkdownSkills(resolvedDir)

  // Skill `tools:` grants are filtered at boot to KNOWN + READ-ONLY tool names
  // (Phase 3 read-diagnostics parity). Anything else is stripped here so the
  // runtime grant path (agentRunner skill interception) never sees it.
  for (const report of applySkillToolGrants(result.skills, toolRegistry)) {
    if (report.dropped.length > 0) {
      console.warn(`[skills] ${report.skill}: dropped tool grants ${report.dropped
        .map((d) => `${d.name} (${d.reason})`).join(', ')}`)
    }
  }

  const loaded: string[] = []
  const overrode: string[] = []
  const duplicates: string[] = []
  const seenInVault = new Set<string>()

  for (const skill of result.skills) {
    if (seenInVault.has(skill.name)) {
      // Two vault files claim the same skill_id. Keep the first; warn on the
      // duplicate so it surfaces at boot instead of silently overwriting.
      duplicates.push(skill.name)
      continue
    }
    seenInVault.add(skill.name)
    const existing = skillRegistry.get(skill.name)
    if (existing) {
      overrode.push(skill.name)
    }
    skillRegistry.register(skill, { overwrite: true })
    loaded.push(skill.name)
  }

  return { loaded, overrode, duplicates, skipped: result.skipped, errors: result.errors }
}

type SkillToolInput = {
  name: string
  args?: Record<string, unknown>
}

const SkillToolInputSchema: z.ZodType<SkillToolInput> = z.object({
  name: z.string().min(1),
  args: z.record(z.string(), z.unknown()).optional(),
})

function getSkillNames(): string[] {
  return skillRegistry.list().map(skill => skill.name).sort()
}

function getSkillToolDescription(): string {
  const names = getSkillNames()
  const suffix = names.length > 0
    ? ` Available skills: ${names.join(', ')}.`
    : ''
  return `Run a packaged workflow. Markdown vault skills and TypeScript builtins are registered at daemon boot.${suffix}`
}

const skillTool: MarketingTool<SkillToolInput> = {
  name: 'skill',
  description: getSkillToolDescription(),
  inputSchema: SkillToolInputSchema,
  isConcurrencySafe: () => true,
  isReadOnly: () => false,
  execute: () => {
    // Team skills are orchestrated by agentRunner, not dispatched directly
    return toolError('Skill tool is orchestrated by the runner and cannot be dispatched directly.')
  },
  toAnthropicTool: () => {
    const inputSchema = z.toJSONSchema(SkillToolInputSchema) as Record<string, unknown>
    delete inputSchema.$schema
    const properties = inputSchema.properties as Record<string, Record<string, unknown>> | undefined
    const nameProperty = properties?.name
    const names = getSkillNames()
    if (nameProperty) {
      nameProperty.description = names.length > 0
        ? `Skill id to invoke. Available: ${names.join(', ')}.`
        : 'Skill id to invoke.'
      if (names.length > 0) nameProperty.enum = names
    }
    return {
      name: 'skill',
      description: getSkillToolDescription(),
      input_schema: inputSchema as Anthropic.Tool.InputSchema,
    }
  },
}

export { skillRegistry }

const agentTool = defineTool({
  name: 'agent',
  description: 'Request a bounded sub-agent artifact for a self-contained task. Use for parallel research, review, drafts, or A/B variants. The orchestrator owns final execution; sub-agents run read-only by default and propose actions for the orchestrator to confirm. To let a specialist actually execute writes (send email, publish campaign, mutate CRM), set `confirmedWrite: true` — but ONLY after the user has explicitly confirmed the action in the current conversation.',
  inputSchema: z.object({
    description: z.string(),
    prompt: z.string(),
    agentType: z.enum(AGENT_TYPE_NAMES).optional(),
    confirmedWrite: z.boolean().optional().describe('Set true ONLY after the user has explicitly confirmed the destination, payload, and side-effect of the action in the current conversation. Default (false) restricts the specialist to read-only tools — write attempts will be silently filtered. For external_write tools, the runtime user-approval card is still the final gate even with confirmedWrite=true.'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => false,
  execute: () => {
    return toolError('Agent tool is orchestrated by the runner and cannot be dispatched directly.')
  },
})

/**
 * Specialists call this when they cannot complete the task without more
 * information from the orchestrator or user. execute() throws an
 * `AgentClarificationRequested` sentinel; the runAgent loop catches it and
 * converts to a structured `{ status: 'needs_clarification', ... }` outcome
 * instead of treating it as a tool error. The orchestrator then surfaces the
 * question to the user, gets an answer, and re-invokes the specialist with
 * the answer prepended to the prompt.
 *
 * This tool is auto-added to every specialist's allowlist by the runner so
 * specialists don't need to opt in — it's a harness primitive, not a
 * capability.
 */
const requestClarificationTool = defineTool({
  name: 'request_clarification',
  description: 'Halt this task and ask the orchestrator a question. Use ONLY when you genuinely cannot complete the task without more information (missing audience details, ambiguous offer terms, decision required from the user). Do not use for normal tool-use exploration — only when you would otherwise have to invent an answer or guess. Calling this terminates your turn cleanly; the orchestrator will surface your question to the user and re-invoke you with the answer.',
  inputSchema: z.object({
    question: z.string().describe('A single concrete question for the orchestrator/user. One question at a time. Do not enumerate alternatives — pick the most important blocker.'),
    partial_findings: z.string().optional().describe('Optional summary of what you DID complete so far. The orchestrator surfaces this to the user so they understand the partial progress before answering.'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async ({ question, partial_findings }) => {
    // Throw the sentinel — the runner's terminal-outcome wrapper catches this.
    // The string return below never actually surfaces because the throw above
    // is caught and converted to AgentRunOutcome before any tool_result block
    // gets emitted.
    throw new AgentClarificationRequested(question, partial_findings)
  },
})

/**
 * `consult_oracle` — Haiku orchestrator calls this for decisions that need
 * Opus-level judgment. Architectural pattern: cheap Haiku handles the bulk
 * of chat turns + routing; expensive Opus is reserved for the four classes
 * of decision listed below.
 *
 * Implementation note: like `agent` and `team`, this tool is orchestrated by
 * the runner (see agentRunner.ts handleOracleConsult). The runner spins a
 * one-shot Opus call with no tools, max 1 turn, returns the answer as the
 * tool_result body. Each call is recorded in nxflo_agent_invocations with
 * kind='oracle' for cost rollups.
 */
const consultOracleTool = defineTool({
  name: 'consult_oracle',
  description: 'Call when you need Opus-level reasoning for: (1) ambiguous routing — unclear which specialist or whether to delegate at all; (2) synthesis — merging divergent outputs from 2+ specialists; (3) write_confirmation — judging whether the user has GENUINELY confirmed a write (not just acknowledged); (4) planning — designing a multi-specialist DAG with dependencies. Do NOT call for trivial questions, mechanical routing, or anything you can handle directly. Per-session budget applies — use sparingly.',
  inputSchema: z.object({
    decision_type: z.enum(['routing', 'synthesis', 'write_confirmation', 'planning']).describe('Which class of decision you need help with.'),
    question: z.string().describe('A single concrete question for the oracle. Be specific.'),
    context: z.string().describe('All relevant context the oracle needs — chat excerpts, partial findings from specialists, the proposed action being confirmed. The oracle cannot see your session history; you must include what matters.'),
    intended_specialist: z.string().optional().describe('For decision_type=write_confirmation: the agentType value (e.g. "ops_engineer", "workspace_ops") of the specialist that will execute the writes. The runtime binds the resulting approval to this agentType. When set TOGETHER WITH task_prompt, the runtime AUTO-DISPATCHES the specialist immediately after recording approval — the tool_result returns BOTH the oracle verdict AND the specialist execution output. You do NOT need a separate agent tool call.'),
    task_prompt: z.string().optional().describe('For decision_type=write_confirmation with intended_specialist: the task prompt the runtime will send to the specialist for auto-dispatch. Phrase as an imperative ("Deploy 7 Google Ads conversion tags into GTM container GTM-XXX, then publish"). If omitted, no auto-dispatch happens; the orchestrator must dispatch the agent tool itself within the 60s approval TTL.'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: () => {
    return toolError('consult_oracle is orchestrated by the runner and cannot be dispatched directly.')
  },
})

const teamTool = defineTool({
  name: 'team',
  description: 'Run multiple specialist sub-agents as a dependency-graph workflow (DAG). Use when a request needs more than one specialist with ordering — e.g. "research → write 3 ad variants → score". For a single specialist use the `agent` tool. For trivial reads call the tool directly. Sub-agents run read-only and propose actions; the orchestrator executes confirmed writes.',
  inputSchema: z.object({
    description: z.string().describe('Short label for the team run.'),
    prompt: z.string().describe('Shared context for the entire team (each task also has its own prompt below).'),
    tasks: z.array(z.object({
      id: z.string().describe('Unique task ID within this team (e.g. "research", "draft-ads").'),
      name: z.string().describe('Human-readable task name.'),
      agentType: z.enum(AGENT_TYPE_NAMES).describe('Which specialist runs this task.'),
      prompt: z.string().describe('Self-contained task prompt for the sub-agent.'),
      dependsOn: z.array(z.string()).optional().describe('Other task IDs that must complete before this one. Omit for tasks that can run in parallel.'),
      expectedOutput: z.string().optional().describe('What artifact the orchestrator expects back from this task.'),
    })).min(2).describe('At least 2 tasks. For a single-specialist task use the `agent` tool instead.'),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: () => {
    return toolError('Team tool is orchestrated by the runner and cannot be dispatched directly.')
  },
})

// ── Meta Ads tools (read-only) ──────────────────────────────────────

const metaAdsStatusTool = defineTool({
  name: 'meta_ads_status',
  description: 'Check Meta Ads connection status and list connected ad accounts.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    const status = await getMetaAdsConnectionStatus(ctx.client)
    if (!status.connected) return toolOk('Meta Ads is not connected. Use + → Connect Meta Ads to get started.')
    const accounts = status.adAccounts?.map(a => `- ${a.name} (${a.id}, ${a.currency})`).join('\n') ?? 'No ad accounts found.'
    return toolOk(`Meta Ads connected as ${status.userName ?? status.email ?? 'unknown'}.\n\nAd accounts:\n${accounts}`)
  },
})

const metaAdAccountsTool = defineTool({
  name: 'meta_list_ad_accounts',
  description: 'List all Meta/Facebook ad accounts accessible by this workspace.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    const accounts = await listAdAccounts(ctx.client)
    if (accounts.length === 0) return toolOk('No ad accounts found. Make sure the connected Meta account has access to at least one ad account.')
    const lines = accounts.map(a => {
      let status = `code ${a.status}`
      if (a.status === 1) status = 'Active'
      if (a.status === 2) status = 'Disabled'
      return `- **${a.name}** (${a.id}) — ${a.currency}, status: ${status}`
    })
    return toolOk(`## Ad Accounts (${accounts.length})\n\n${lines.join('\n')}`)
  },
})

const metaListCampaignsTool = defineTool({
  name: 'meta_list_campaigns',
  description: 'List all campaigns in a Meta/Facebook ad account. Requires the ad account ID.',
  inputSchema: z.object({
    adAccountId: z.string().describe('Ad account ID (with or without act_ prefix)'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    const campaigns = await listMetaCampaigns(ctx.client, input.adAccountId)
    if (campaigns.length === 0) return toolOk('No campaigns found in this ad account.')
    const lines = campaigns.map(c => {
      const name = c.name ?? 'Unnamed'
      const status = c.status ?? 'UNKNOWN'
      const objective = c.objective ?? ''
      let budget = 'no budget set'
      if (c.daily_budget) budget = `$${Number(c.daily_budget) / 100}/day`
      if (!c.daily_budget && c.lifetime_budget) budget = `$${Number(c.lifetime_budget) / 100} lifetime`
      return `- **${name}** (${c.id}) — ${status}, ${objective}, ${budget}`
    })
    return toolOk(`## Campaigns (${campaigns.length})\n\n${lines.join('\n')}`)
  },
})

const metaCampaignInsightsTool = defineTool({
  name: 'meta_campaign_insights',
  description: 'Get performance insights for a specific Meta/Facebook campaign. Returns impressions, reach, clicks, spend, CPC, CPM, CTR.',
  inputSchema: z.object({
    campaignId: z.string().describe('Campaign ID'),
    datePreset: z.enum(['today', 'yesterday', 'last_3d', 'last_7d', 'last_14d', 'last_28d', 'last_30d', 'last_90d', 'this_month', 'last_month']).optional(),
    since: z.string().optional().describe('Start date (YYYY-MM-DD) for custom range'),
    until: z.string().optional().describe('End date (YYYY-MM-DD) for custom range'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    const timeRange = input.since && input.until ? { since: input.since, until: input.until } : undefined
    const insights = await getCampaignInsights(ctx.client, input.campaignId, input.datePreset, timeRange)
    if (insights.length === 0) return toolOk('No insights data available for this campaign and date range.')
    return toolOk(`## Campaign Insights\n\n\`\`\`json\n${JSON.stringify(insights, null, 2)}\n\`\`\``)
  },
})

const metaAccountInsightsTool = defineTool({
  name: 'meta_account_insights',
  description: 'Get aggregate performance insights across an entire Meta/Facebook ad account.',
  inputSchema: z.object({
    adAccountId: z.string().describe('Ad account ID (with or without act_ prefix)'),
    datePreset: z.enum(['today', 'yesterday', 'last_3d', 'last_7d', 'last_14d', 'last_28d', 'last_30d', 'last_90d', 'this_month', 'last_month']).optional(),
    since: z.string().optional().describe('Start date (YYYY-MM-DD)'),
    until: z.string().optional().describe('End date (YYYY-MM-DD)'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    const timeRange = input.since && input.until ? { since: input.since, until: input.until } : undefined
    const insights = await getAdAccountInsights(ctx.client, input.adAccountId, input.datePreset, timeRange)
    if (insights.length === 0) return toolOk('No insights data available for this account and date range.')
    return toolOk(`## Account Insights\n\n\`\`\`json\n${JSON.stringify(insights, null, 2)}\n\`\`\``)
  },
})

const metaAdSetInsightsTool = defineTool({
  name: 'meta_adset_insights',
  description: 'Get performance insights broken down by ad set within a Meta/Facebook ad account.',
  inputSchema: z.object({
    adAccountId: z.string().describe('Ad account ID (with or without act_ prefix)'),
    datePreset: z.enum(['today', 'yesterday', 'last_3d', 'last_7d', 'last_14d', 'last_28d', 'last_30d', 'last_90d', 'this_month', 'last_month']).optional(),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    const insights = await getAdSetInsights(ctx.client, input.adAccountId, input.datePreset)
    if (insights.length === 0) return toolOk('No ad set insights available for this account and date range.')
    return toolOk(`## Ad Set Insights\n\n\`\`\`json\n${JSON.stringify(insights, null, 2)}\n\`\`\``)
  },
})

const metaAudiencesTool = defineTool({
  name: 'meta_list_audiences',
  description: 'List custom audiences in a Meta/Facebook ad account with approximate sizes.',
  inputSchema: z.object({
    adAccountId: z.string().describe('Ad account ID (with or without act_ prefix)'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    const audiences = await getAudienceSizes(ctx.client, input.adAccountId)
    if (audiences.length === 0) return toolOk('No custom audiences found in this ad account.')
    const lines = audiences.map(a => `- **${a.name}** (${a.id}) — ~${Number(a.approximate_count ?? 0).toLocaleString()} people`)
    return toolOk(`## Custom Audiences (${audiences.length})\n\n${lines.join('\n')}`)
  },
})

// ── Webhook tools ───────────────────────────────────────────────────

const webhookSendTool = defineTool({
  name: 'webhook_send',
  description: 'Send data to any URL via HTTP POST. Use this to push notifications, reports, or data to Slack, Zapier, Make, n8n, or any external service. Just provide the URL and what to send.',
  inputSchema: z.object({
    url: z.string().describe('The URL to send data to (e.g. a Slack webhook URL, Zapier catch hook, or any HTTP endpoint)'),
    data: z.record(z.string(), z.unknown()).describe('The data to send as JSON'),
    headers: z.record(z.string(), z.string()).optional().describe('Optional HTTP headers'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => false,
  execute: async (input) => {
    const result = await sendWebhook(input.url, input.data, input.headers)
    return result.ok
      ? toolOk(`Sent successfully (HTTP ${result.status}).${result.body ? `\n\nResponse: ${result.body}` : ''}`)
      : toolError(`Failed (HTTP ${result.status}). Response: ${result.body}`)
  },
})

const webhookCreateTool = defineTool({
  name: 'webhook_create',
  description: 'Create a reusable webhook connection. Inbound webhooks give you a URL that external services can POST to. Outbound webhooks save a target URL for repeated use.',
  inputSchema: z.object({
    name: z.string().describe('A friendly name for this webhook (e.g. "Slack notifications", "New lead alert")'),
    description: z.string().describe('What this webhook does in plain English'),
    direction: z.enum(['inbound', 'outbound']).describe('inbound = external services send data TO nxflo. outbound = nxflo sends data OUT to a URL.'),
    targetUrl: z.string().optional().describe('For outbound: the URL to send data to'),
    headers: z.record(z.string(), z.string()).optional().describe('For outbound: optional HTTP headers to include'),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    const webhook = await createWebhook(ctx.client, input)
    if (webhook.direction === 'inbound') {
      const publicUrl = getPublicUrl()
      return toolOk([
        `## Webhook Created: ${webhook.name}`,
        '',
        `**Webhook URL:** \`${publicUrl}/api/webhooks/${webhook.id}\``,
        `**Secret:** \`${webhook.secret}\``,
        '',
        'Send this URL to the service you want to connect. They should POST JSON to this URL with the header `X-Webhook-Secret` set to the secret above.',
        '',
        'When data arrives, I can process it automatically.',
      ].join('\n'))
    }
    return toolOk(`Outbound webhook "${webhook.name}" created (ID: ${webhook.id}). Target: ${webhook.targetUrl}. Use webhook_fire to send data.`)
  },
})

const webhookListTool = defineTool({
  name: 'webhook_list',
  description: 'List all configured webhooks for this workspace.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    const hooks = await listWebhooks(ctx.client)
    if (hooks.length === 0) return toolOk('No webhooks configured yet. Use webhook_create to set one up.')
    const lines = hooks.map(h => {
      const status = h.enabled ? '●' : '○'
      const dir = h.direction === 'inbound' ? '← inbound' : '→ outbound'
      const triggers = h.triggerCount > 0 ? `, ${h.triggerCount} triggers` : ''
      return `- ${status} **${h.name}** (${h.id}) — ${dir}${triggers}`
    })
    return toolOk(`## Webhooks (${hooks.length})\n\n${lines.join('\n')}`)
  },
})

const webhookFireTool = defineTool({
  name: 'webhook_fire',
  description: 'Fire a saved outbound webhook with data. Use this to send a report, alert, or notification to a previously configured webhook.',
  inputSchema: z.object({
    webhookId: z.string().describe('The webhook ID to fire'),
    data: z.record(z.string(), z.unknown()).describe('The data payload to send'),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    const result = await fireOutboundWebhook(ctx.client, input.webhookId, input.data)
    return result.ok
      ? toolOk(`Webhook fired successfully (HTTP ${result.status}).`)
      : toolError(`Webhook failed (HTTP ${result.status}). Response: ${result.body}`)
  },
})

const webhookDeleteTool = defineTool({
  name: 'webhook_delete',
  description: 'Delete a webhook connection.',
  inputSchema: z.object({
    webhookId: z.string().describe('The webhook ID to delete'),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    const ok = await deleteWebhook(ctx.client, input.webhookId)
    return ok ? toolOk('Webhook deleted.') : toolError('Webhook not found.')
  },
})

// ── Google Ads tools ────────────────────────────────────────────────

const googleAdsStatusTool = defineTool({ name: 'google_ads_status', description: 'Check Google Ads connection status.', inputSchema: z.object({}), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (_i, ctx) => { const s = await getGoogleAdsConnectionStatus(ctx.client); return toolOk(s.connected ? `Google Ads connected${s.email ? ` as ${s.email}` : ''}.` : 'Google Ads not connected. Use + → Integrations → Connect Google Ads.') } })
const googleAdsAccountsTool = defineTool({ name: 'google_ads_list_accounts', description: 'List all accessible Google Ads accounts (customer IDs).', inputSchema: z.object({}), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (_i, ctx) => { const a = await listGoogleAdsAccounts(ctx.client); return a.length === 0 ? toolOk('No Google Ads accounts found.') : toolOk(a.map(x => `- **${x.name}** (${x.id}) ${x.currency ?? ''} — ${x.status ?? ''}`).join('\n')) } })
const googleAdsCampaignsTool = defineTool({ name: 'google_ads_list_campaigns', description: 'List campaigns in a Google Ads account.', inputSchema: z.object({ customerId: z.string().describe('Google Ads customer ID (with or without dashes)') }), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (i, ctx) => { const c = await listGoogleAdsCampaigns(ctx.client, i.customerId); return toolOk(`\`\`\`json\n${JSON.stringify(c, null, 2)}\n\`\`\``) } })
const googleAdsCampaignInsightsTool = defineTool({ name: 'google_ads_campaign_insights', description: 'Get performance insights for Google Ads campaigns. Returns impressions, clicks, cost, conversions, CTR, CPC, CPM.', inputSchema: z.object({ customerId: z.string(), startDate: z.string().describe('YYYY-MM-DD'), endDate: z.string().describe('YYYY-MM-DD') }), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (i, ctx) => { const d = await getGoogleAdsCampaignInsights(ctx.client, i.customerId, { start: i.startDate, end: i.endDate }); return toolOk(`\`\`\`json\n${JSON.stringify(d, null, 2)}\n\`\`\``) } })
const googleAdsAccountInsightsTool = defineTool({ name: 'google_ads_account_insights', description: 'Get aggregate performance insights for an entire Google Ads account.', inputSchema: z.object({ customerId: z.string(), startDate: z.string().describe('YYYY-MM-DD'), endDate: z.string().describe('YYYY-MM-DD') }), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (i, ctx) => { const d = await getGoogleAdsAccountInsights(ctx.client, i.customerId, { start: i.startDate, end: i.endDate }); return toolOk(`\`\`\`json\n${JSON.stringify(d, null, 2)}\n\`\`\``) } })
const googleAdsKeywordsTool = defineTool({ name: 'google_ads_keyword_insights', description: 'Get keyword-level performance data from a Google Ads account. Shows which search terms are driving clicks and conversions.', inputSchema: z.object({ customerId: z.string(), startDate: z.string().describe('YYYY-MM-DD'), endDate: z.string().describe('YYYY-MM-DD') }), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (i, ctx) => { const d = await getGoogleAdsKeywordInsights(ctx.client, i.customerId, { start: i.startDate, end: i.endDate }); return toolOk(`\`\`\`json\n${JSON.stringify(d, null, 2)}\n\`\`\``) } })

// ── TikTok Ads tools ────────────────────────────────────────────────

const tiktokStatusTool = defineTool({ name: 'tiktok_ads_status', description: 'Check TikTok Ads connection status.', inputSchema: z.object({}), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (_i, ctx) => { const s = await getTiktokConnectionStatus(ctx.client); return toolOk(s.connected ? 'TikTok Ads connected.' : 'TikTok Ads not connected. Use + → Connect TikTok Ads.') } })
const tiktokAccountsTool = defineTool({ name: 'tiktok_list_ad_accounts', description: 'List TikTok ad accounts.', inputSchema: z.object({}), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (_i, ctx) => { const a = await listTiktokAdAccounts(ctx.client); return a.length === 0 ? toolOk('No TikTok ad accounts found.') : toolOk(a.map(x => `- **${x.name}** (${x.id})`).join('\n')) } })
const tiktokCampaignsTool = defineTool({ name: 'tiktok_list_campaigns', description: 'List campaigns in a TikTok ad account.', inputSchema: z.object({ advertiserId: z.string() }), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (i, ctx) => { const c = await listTiktokCampaigns(ctx.client, i.advertiserId); return toolOk(`\`\`\`json\n${JSON.stringify(c, null, 2)}\n\`\`\``) } })
const tiktokInsightsTool = defineTool({ name: 'tiktok_campaign_insights', description: 'Get TikTok campaign performance insights.', inputSchema: z.object({ advertiserId: z.string(), startDate: z.string().describe('YYYY-MM-DD'), endDate: z.string().describe('YYYY-MM-DD') }), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (i, ctx) => { const d = await getTiktokInsights(ctx.client, i.advertiserId, { start: i.startDate, end: i.endDate }); return toolOk(`\`\`\`json\n${JSON.stringify(d, null, 2)}\n\`\`\``) } })

// ── Pinterest Ads tools ─────────────────────────────────────────────

const pinterestStatusTool = defineTool({ name: 'pinterest_ads_status', description: 'Check Pinterest Ads connection status.', inputSchema: z.object({}), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (_i, ctx) => { const s = await getPinterestConnectionStatus(ctx.client); return toolOk(s.connected ? 'Pinterest Ads connected.' : 'Pinterest Ads not connected. Use + → Connect Pinterest Ads.') } })
const pinterestAccountsTool = defineTool({ name: 'pinterest_list_ad_accounts', description: 'List Pinterest ad accounts.', inputSchema: z.object({}), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (_i, ctx) => { const a = await listPinterestAdAccounts(ctx.client); return a.length === 0 ? toolOk('No Pinterest ad accounts found.') : toolOk(a.map(x => `- **${x.name}** (${x.id}) ${x.currency ?? ''}`).join('\n')) } })
const pinterestCampaignsTool = defineTool({ name: 'pinterest_list_campaigns', description: 'List campaigns in a Pinterest ad account.', inputSchema: z.object({ adAccountId: z.string() }), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (i, ctx) => { const c = await listPinterestCampaigns(ctx.client, i.adAccountId); return toolOk(`\`\`\`json\n${JSON.stringify(c, null, 2)}\n\`\`\``) } })
const pinterestInsightsTool = defineTool({ name: 'pinterest_account_insights', description: 'Get Pinterest ad account analytics.', inputSchema: z.object({ adAccountId: z.string(), startDate: z.string().describe('YYYY-MM-DD'), endDate: z.string().describe('YYYY-MM-DD') }), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (i, ctx) => { const d = await getPinterestInsights(ctx.client, i.adAccountId, i.startDate, i.endDate); return toolOk(`\`\`\`json\n${JSON.stringify(d, null, 2)}\n\`\`\``) } })

// ── LinkedIn Ads tools ──────────────────────────────────────────────

const linkedinStatusTool = defineTool({ name: 'linkedin_ads_status', description: 'Check LinkedIn Ads connection status.', inputSchema: z.object({}), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (_i, ctx) => { const s = await getLinkedinConnectionStatus(ctx.client); return toolOk(s.connected ? `LinkedIn Ads connected${s.userName ? ` as ${s.userName}` : ''}.` : 'LinkedIn Ads not connected. Use + → Connect LinkedIn Ads.') } })
const linkedinAccountsTool = defineTool({ name: 'linkedin_list_ad_accounts', description: 'List LinkedIn ad accounts.', inputSchema: z.object({}), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (_i, ctx) => { const a = await listLinkedinAdAccounts(ctx.client); return a.length === 0 ? toolOk('No LinkedIn ad accounts found.') : toolOk(a.map(x => `- **${x.name}** (${x.id}) ${x.currency ?? ''} — ${x.status ?? ''}`).join('\n')) } })
const linkedinCampaignsTool = defineTool({ name: 'linkedin_list_campaigns', description: 'List campaigns in a LinkedIn ad account.', inputSchema: z.object({ accountId: z.string() }), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (i, ctx) => { const c = await listLinkedinCampaigns(ctx.client, i.accountId); return toolOk(`\`\`\`json\n${JSON.stringify(c, null, 2)}\n\`\`\``) } })
const linkedinInsightsTool = defineTool({ name: 'linkedin_account_insights', description: 'Get LinkedIn ad account analytics.', inputSchema: z.object({ accountId: z.string(), startDate: z.string().describe('YYYY-MM-DD'), endDate: z.string().describe('YYYY-MM-DD') }), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (i, ctx) => { const d = await getLinkedinInsights(ctx.client, i.accountId, { start: i.startDate, end: i.endDate }); return toolOk(`\`\`\`json\n${JSON.stringify(d, null, 2)}\n\`\`\``) } })

// ── Snapchat Ads tools ──────────────────────────────────────────────

const snapchatStatusTool = defineTool({ name: 'snapchat_ads_status', description: 'Check Snapchat Ads connection status.', inputSchema: z.object({}), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (_i, ctx) => { const s = await getSnapchatConnectionStatus(ctx.client); return toolOk(s.connected ? 'Snapchat Ads connected.' : 'Snapchat Ads not connected. Use + → Connect Snapchat Ads.') } })
const snapchatOrgsTool = defineTool({ name: 'snapchat_list_organizations', description: 'List Snapchat organizations.', inputSchema: z.object({}), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (_i, ctx) => { const o = await listSnapchatOrganizations(ctx.client); return o.length === 0 ? toolOk('No Snapchat organizations found.') : toolOk(o.map(x => `- **${x.name}** (${x.id})`).join('\n')) } })
const snapchatAccountsTool = defineTool({ name: 'snapchat_list_ad_accounts', description: 'List Snapchat ad accounts in an organization.', inputSchema: z.object({ orgId: z.string() }), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (i, ctx) => { const a = await listSnapchatAdAccounts(ctx.client, i.orgId); return a.length === 0 ? toolOk('No Snapchat ad accounts found.') : toolOk(a.map(x => `- **${x.name}** (${x.id}) ${x.currency ?? ''}`).join('\n')) } })
const snapchatCampaignsTool = defineTool({ name: 'snapchat_list_campaigns', description: 'List campaigns in a Snapchat ad account.', inputSchema: z.object({ adAccountId: z.string() }), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (i, ctx) => { const c = await listSnapchatCampaigns(ctx.client, i.adAccountId); return toolOk(`\`\`\`json\n${JSON.stringify(c, null, 2)}\n\`\`\``) } })
const snapchatCampaignInsightsTool = defineTool({ name: 'snapchat_campaign_insights', description: 'Get Snapchat campaign performance totals including impressions, swipes, spend, video views, and screen time.', inputSchema: z.object({ campaignId: z.string(), startTime: z.string().describe('ISO timestamp, e.g. 2026-04-01T00:00:00Z'), endTime: z.string().describe('ISO timestamp, e.g. 2026-04-30T23:59:59Z') }), isConcurrencySafe: () => true, isReadOnly: () => true, execute: async (i, ctx) => { const d = await getSnapchatCampaignStats(ctx.client, i.campaignId, i.startTime, i.endTime); return toolOk(`\`\`\`json\n${JSON.stringify(d, null, 2)}\n\`\`\``) } })

export const toolRegistry = new ToolRegistry()

function registerTools(): void {
  toolRegistry
    .register(groundClaimTool)
    .register(retrieveKnowledgeTool)
    .register(cloudRunListRevisionsTool)
    .register(cloudRunSetTrafficTool)
    .register(cloudSqlQueryTool)
    .register(webSearchTool)
    .register(dnsSetupPlanTool)
    .register(dnsConnectLinksTool)
    .register(saveBrandVoiceTool)
    .register(getBrandVoiceTool)
    .register(savePersonaTool)
    .register(getPersonasTool)
    .register(saveOfferTool)
    .register(saveCompetitorTool)
    .register(generateContentCalendarTool)
    .register(googleAdsCopyTool)
    .register(smsCampaignTool)
    .register(analyzeCopyTool)
    .register(generateEmailSequenceTool)
    .register(saveCampaignTool)
    .register(listCampaignsTool)
    .register(crmPipelineTool)
    .register(crmListDealsTool)
    .register(crmListContactsTool)
    .register(crmCreateContactTool)
    .register(crmCreateDealTool)
    .register(crmUpdateDealTool)
    .register(crmCreateActivityTool)
    .register(adcpStatusTool)
    .register(adcpListSellersTool)
    .register(adcpGetProductsTool)
    .register(adcpBuildMediaPlanTool)
    .register(saveAdPerformanceTool)
    .register(getAdPerformanceTool)
    .register(buildCampaignBriefTool)
    .register(deployTrackingTool)
    .register(googleCalendarConnectionStatusTool)
    .register(googleAppsAccessMatrixTool)
    .register(googleGmailListMessagesTool)
    .register(googleGmailSendMessageTool)
    .register(googleDriveListFilesTool)
    .register(googleDriveCreateFileTool)
    .register(googleSheetsReadValuesTool)
    .register(googleSheetsWriteValuesTool)
    .register(googleCalendarListEventsTool)
    .register(googleCalendarCreateEventTool)
    .register(googleCalendarFreeBusyTool)
    .register(googleCloudScheduleSyncTool)
    .register(googleCalendarDisconnectTool)
    .register(googleCalendarAuditLogTool)
    .register(webhookSendTool).register(webhookCreateTool).register(webhookListTool).register(webhookFireTool).register(webhookDeleteTool)
    .register(googleAdsStatusTool).register(googleAdsAccountsTool).register(googleAdsCampaignsTool).register(googleAdsCampaignInsightsTool).register(googleAdsAccountInsightsTool).register(googleAdsKeywordsTool)
  // Google Ads read-diagnostics (GAQL, read-only, per-workspace auth). Single
  // source is GOOGLE_ADS_REPORT_TOOLS in googleAdsReports.ts — never list them here.
  // The tuple is a union of MarketingTool<TInput> instantiations that register<TInput>
  // cannot infer one TInput from, so widen to the registry's own storage type.
  for (const tool of GOOGLE_ADS_REPORT_TOOLS) {
    toolRegistry.register(tool as unknown as MarketingTool<Record<string, unknown>>)
  }
  toolRegistry
    .register(tiktokStatusTool).register(tiktokAccountsTool).register(tiktokCampaignsTool).register(tiktokInsightsTool)
    .register(pinterestStatusTool).register(pinterestAccountsTool).register(pinterestCampaignsTool).register(pinterestInsightsTool)
    .register(linkedinStatusTool).register(linkedinAccountsTool).register(linkedinCampaignsTool).register(linkedinInsightsTool)
    .register(snapchatStatusTool).register(snapchatOrgsTool).register(snapchatAccountsTool).register(snapchatCampaignsTool).register(snapchatCampaignInsightsTool)
    .register(adsenseListAccountsTool).register(adsenseEarningsTool).register(adsenseReportTool)
    .register(gscListSitesTool).register(gscInspectUrlTool).register(gscIndexCoverageTool).register(gscListSitemapsTool).register(gscSearchAnalyticsTool)
    .register(googleAnalyticsStatusTool).register(googleAnalyticsListPropertiesTool).register(googleAnalyticsRunReportTool).register(googleAnalyticsTrafficSummaryTool)
    .register(wordpressStatusTool).register(wordpressConnectTool).register(wordpressDisconnectTool).register(wordpressListPagesTool).register(wordpressGetPageTool).register(wordpressUpdatePageTool).register(wordpressAuditSchemaTool).register(wordpressPurgeCacheTool)
    .register(metaAdsStatusTool)
    .register(metaAdAccountsTool)
    .register(metaListCampaignsTool)
    .register(metaCampaignInsightsTool)
    .register(metaAccountInsightsTool)
    .register(metaAdSetInsightsTool)
    .register(metaAudiencesTool)
    .register(metaCreateCampaignTool)
    .register(metaUpdateCampaignTool)
    .register(metaPauseCampaignTool)
    .register(capiConfigureTool).register(capiStatusTool).register(capiSendEventTool).register(capiTestTool).register(capiDisconnectTool)
    .register(ga4ConfigureTool).register(ga4StatusTool).register(ga4SendEventTool).register(ga4TestTool).register(ga4DisconnectTool)
    .register(gtmListTagsTool).register(gtmListTriggersTool).register(gtmListVariablesTool).register(gtmCreateTagTool).register(gtmCreateTriggerTool).register(gtmCreateVariableTool).register(gtmCreateGA4TagTool).register(gtmCreateMetaPixelTagTool).register(gtmCreateGoogleAdsTagTool).register(gtmDeleteTagTool).register(gtmPublishTool)
    .register(narrateTool).register(listVoicesTool).register(voiceUsageTool)
    .register(skillTool)
    .register(agentTool)
    .register(teamTool)
    .register(requestClarificationTool)
    .register(consultOracleTool)
    .alias('dns_terraform_snippet', 'dns_connect_links')
}

registerTools()

/**
 * Tools the orchestrator (Haiku, coordinator=true) is allowed to see.
 *
 * Two-layer model (D-031 follow-up):
 *
 * 1. CORE — always visible. Orchestration primitives + brand-context reads
 *    that every conversation may need.
 *
 * 2. DOMAIN BUNDLES — added based on conversation classification. A "write me
 *    an ad" turn doesn't need CRM tools loaded; a "where's my lead at" turn
 *    doesn't need ad-platform status tools loaded.
 *
 * Domain classification is rule-based (keyword scan on the last 3 user
 * messages). Misses fall through to CORE-only, which forces consult_oracle
 * for ambiguous routing — exactly the desired behavior.
 *
 * Every other tool the orchestrator wants is reachable only via the `agent`
 * tool dispatching a specialist. This is the structural delegation gate.
 */
export const ORCHESTRATOR_CORE_TOOL_NAMES = new Set<string>([
  // Orchestration primitives
  'agent', 'team', 'consult_oracle', 'request_clarification', 'skill',
  // Brand context — universally relevant for routing/dispatch decisions
  'get_brand_voice', 'get_personas',
  // Knowledge retrieval — doctrine + workspace corpus, read-only, routing-relevant
  'retrieve_knowledge',
])

export type OrchestratorDomain = 'ads' | 'content' | 'crm' | 'seo' | 'analytics' | 'brand' | 'ops'

export const ORCHESTRATOR_DOMAIN_BUNDLES: Record<OrchestratorDomain, Set<string>> = {
  ads: new Set([
    'meta_ads_status', 'google_ads_status', 'tiktok_ads_status',
    'linkedin_ads_status', 'pinterest_ads_status', 'snapchat_ads_status',
    'list_campaigns', 'save_campaign',
    // Full Google Ads read set (legacy wrappers + GAQL read-diagnostics), read-only,
    // no approval needed. Carrying every skill-grantable name here keeps skill
    // grants a no-op in the common case so the live tools array doesn't mutate
    // mid-message (prompt-cache stability). Single source: googleAdsReports.ts.
    ...GOOGLE_ADS_READ_TOOL_NAMES,
  ]),
  content: new Set([
    'list_campaigns', 'save_campaign', 'get_offers', 'save_offer',
  ]),
  crm: new Set([
    'crm_pipeline', 'crm_list_contacts', 'crm_list_deals',
    'crm_create_contact', 'crm_create_deal', 'crm_create_activity',
  ]),
  seo: new Set([
    // SEO work is specialist-only (seo_specialist agent). No orchestrator-level
    // SEO tools — the bundle exists so the classifier can confidently route
    // SEO prompts to a specialist without expanding the tool surface.
  ]),
  analytics: new Set([
    'ga4_status', 'gtm_list_tags', 'capi_status',
  ]),
  brand: new Set([
    'save_brand_voice', 'save_persona', 'save_offer', 'save_competitor',
    'get_offers', 'get_competitors',
  ]),
  ops: new Set([
    'google_apps_access_matrix', 'google_calendar_connection_status',
    // Cloud ops read tools — direct orchestrator dispatch for superuser
    // sessions. Customer workspaces are still blocked at the RBAC layer
    // (toolRequiresSuperuser in rbac.ts), so visibility ≠ access.
    // Writes (cloud_run_set_traffic) stay opsEngineer-only.
    'cloud_run_list_revisions', 'cloud_sql_query',
  ]),
}

const DOMAIN_KEYWORDS: Record<OrchestratorDomain, RegExp[]> = {
  ads: [
    /\b(ad|ads|advertis\w*|campaign|campaigns|adset|ad set|creative)\b/i,
    /\b(spend|budget|bid|cpa|cpc|ctr|roas|impressions|conversions|cpm)\b/i,
    /\b(meta|facebook|instagram|google ads|tiktok ads|linkedin ads|pinterest ads|snapchat ads)\b/i,
    // Google Ads diagnostics vocabulary (search terms, IS, bidding, pacing, conversion actions, change history)
    /\b(search terms?|negative keywords?|wasted spend|impression share|bidding|budget pacing|pacing|conversion actions?|change history|gaql)\b/i,
  ],
  content: [
    /\b(content|post|posts|blog|article|copy|write|draft|headline|caption)\b/i,
    /\b(email|newsletter|nurture|sequence|drip)\b/i,
    /\b(calendar|editorial|schedule posts)\b/i,
  ],
  crm: [
    /\b(crm|lead|leads|contact|contacts|deal|deals|pipeline|stage|account|opportunity)\b/i,
    /\b(follow ?up|outreach|prospect|qualify)\b/i,
  ],
  seo: [
    /\b(seo|aeo|gsc|search console|sitemap|schema|indexing|robots|crawl)\b/i,
    /\b(keyword|keywords|serp|rank|ranking|organic search)\b/i,
  ],
  analytics: [
    /\b(analytics|ga4|tracking|pixel|capi|gtm|tag manager|attribution|funnel)\b/i,
    /\b(measure|metrics|conversion tracking|event|events)\b/i,
  ],
  brand: [
    /\b(brand|voice|tone|persona|personas|positioning|messaging)\b/i,
    /\b(competitor|competitors|differentiat\w*|moat)\b/i,
  ],
  ops: [
    /\b(calendar|meeting|invite|event)\b/i,
    /\b(gmail|send (an? )?email|drive|spreadsheet|doc)\b/i,
    // Production infrastructure ops — Cloud Run, Cloud SQL, deploys, rollbacks
    /\b(cloud run|cloud sql|revision|revisions|rollback|roll back)\b/i,
    /\b(deploy|deployed|deployment|deploys|production|prod)\b/i,
    /\b(traffic|serving|cutover|cut over)\b/i,
  ],
}

/**
 * Rule-based classifier over the last N user messages. Returns the union
 * of matched domains. Empty result = no clear domain → orchestrator gets
 * CORE only, which encourages consult_oracle for routing.
 */
export function classifyOrchestratorDomains(messages: { role: string; content: unknown }[]): Set<OrchestratorDomain> {
  const recentUserText = messages
    .filter((m) => m.role === 'user')
    .slice(-3)
    .map((m) => (typeof m.content === 'string' ? m.content : ''))
    .join(' ')
  const matched = new Set<OrchestratorDomain>()
  for (const [domain, patterns] of Object.entries(DOMAIN_KEYWORDS) as Array<[OrchestratorDomain, RegExp[]]>) {
    for (const pattern of patterns) {
      if (pattern.test(recentUserText)) {
        matched.add(domain)
        break
      }
    }
  }
  return matched
}

export function getOrchestratorTools(
  _client: string,
  messages?: { role: string; content: unknown }[],
): Anthropic.Tool[] {
  const allowed = new Set<string>(ORCHESTRATOR_CORE_TOOL_NAMES)
  if (messages && messages.length > 0) {
    const domains = classifyOrchestratorDomains(messages)
    for (const d of domains) {
      for (const name of ORCHESTRATOR_DOMAIN_BUNDLES[d]) {
        allowed.add(name)
      }
    }
  } else {
    // No conversation context (e.g. cold harness call) — include all bundles
    // to preserve test reproducibility.
    for (const bundle of Object.values(ORCHESTRATOR_DOMAIN_BUNDLES)) {
      for (const name of bundle) allowed.add(name)
    }
  }
  return toolRegistry.getAnthropicTools().filter((t) => allowed.has(t.name))
}
