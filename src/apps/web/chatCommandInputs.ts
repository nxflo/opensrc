export interface ChatCommandInputTarget {
  code: string
  tool: string
  label: string
  example: string
  requiresInput: boolean
}

export type NaturalToolInputResult =
  | { toolInput: Record<string, unknown> }
  | { error: string }

const EMPTY_INPUT_TOOLS = new Set([
  'get_brand_voice',
  'list_voices',
  'voice_usage',
  'get_personas',
  'list_campaigns',
  'google_calendar_connection_status',
  'google_calendar_disconnect',
  'google_analytics_status',
  'google_analytics_list_properties',
  'google_ads_status',
  'google_ads_list_accounts',
  'tiktok_ads_status',
  'tiktok_list_ad_accounts',
  'snapchat_ads_status',
  'snapchat_list_organizations',
])

const VOICE_PRESETS = ['nova', 'rachel', 'adam', 'bella', 'antoni', 'josh']
const CONTENT_TYPES = ['email_sequence', 'landing_page', 'google_ads', 'content_calendar', 'email', 'ad_copy', 'social', 'brief', 'sms', 'other'] as const

export function buildNaturalToolInput(
  command: ChatCommandInputTarget,
  argsRaw: string,
): NaturalToolInputResult {
  const args = cleanText(argsRaw)
  const legacy = parseLegacyStructuredInput(args)
  if (legacy) return legacy

  // Dynamic skill commands surfaced from /api/skills (e.g. `/campaignBuilder`,
  // `/01-research`) all route to the `skill` tool, with the command code as the
  // skill name and any plain-English text as the prompt. `/op-skill-pack` keeps
  // its bespoke parser (skill name parsed from the args).
  if (command.tool === 'skill' && command.code !== '/op-skill-pack') {
    return { toolInput: { name: command.code.replace(/^\//, ''), args: { prompt: args } } }
  }

  if (!args && EMPTY_INPUT_TOOLS.has(command.tool)) return { toolInput: {} }
  if (!args && command.code !== '/intake' && command.requiresInput) {
    return { error: `Add a plain-English instruction after ${command.code}. Try: ${command.example}` }
  }

  switch (command.code) {
    case '/intake':
      return intakeInput(args)
    case '/op-voice-save':
      return { toolInput: { voice: args, audience: phraseAfter(args, ['audience', 'for']) } }
    case '/op-voiceover':
      return narrateInput(args)
    case '/op-persona-lock':
      return { toolInput: { name: titleFromText(args, 'Persona'), notes: args } }
    case '/op-offer-arm':
      return { toolInput: { name: titleFromText(args, 'Offer'), description: args } }
    case '/op-rival-map':
      return { toolInput: { name: titleFromText(args, 'Competitor'), notes: args } }
    case '/op-calendar-grid':
      return contentCalendarInput(args)
    case '/op-ads-strike':
      return googleAdsCopyInput(args)
    case '/op-sms-salvo':
      return smsInput(args)
    case '/op-copy-audit':
      return copyAuditInput(args)
    case '/op-email-drill':
      return emailSequenceInput(args)
    case '/op-archive-stow':
      return archiveInput(args)
    case '/op-metrics-log':
      return adPerformanceInput(args)
    case '/op-metrics-pull':
      return { toolInput: args ? { period: args } : {} }
    case '/op-brief-command':
      return campaignBriefInput(args)
    case '/op-dns-plan':
      return dnsInput(args, false)
    case '/op-dns-connect':
      return dnsInput(args, true)
    case '/op-tracking-deploy':
      return trackingInput(args)
    case '/op-gapps-status':
      return { toolInput: { onlyMissing: hasAny(args, ['missing', 'gaps', 'not connected']), showScopes: hasAny(args, ['scope', 'scopes']) } }
    case '/op-gmail-list':
      return { toolInput: listInput(args, 'query', 'maxResults') }
    case '/op-gmail-send':
      return gmailSendInput(args)
    case '/op-drive-list':
      return { toolInput: listInput(args, 'query', 'pageSize') }
    case '/op-drive-create':
      return driveCreateInput(args)
    case '/op-sheets-read':
      return sheetsReadInput(args)
    case '/op-sheets-write':
      return sheetsWriteInput(args)
    case '/op-gcal-list':
      return calendarListInput(args)
    case '/op-gcal-create':
      return calendarCreateInput(args)
    case '/op-gcal-freebusy':
      return freeBusyInput(args)
    case '/op-gcf-sync':
      return { toolInput: { reason: args || 'manual UI sync', dryRun: hasAny(args, ['dry run', 'preview']) } }
    case '/op-gcal-audit':
      return { toolInput: limitInput(args) }
    case '/op-ga-traffic':
      return gaTrafficInput(args)
    case '/op-ga-report':
      return gaReportInput(args)
    case '/op-gads-campaigns':
      return idRequiredInput(args, 'customerId', 'Google Ads customer ID', { customerId: extractCustomerId(args) })
    case '/op-gads-insights':
    case '/op-gads-account':
    case '/op-gads-keywords':
      return googleAdsInsightInput(args)
    case '/op-meta-create-campaign':
      return metaCreateInput(args)
    case '/op-meta-update-campaign':
      return metaUpdateInput(args)
    case '/op-meta-pause-campaign':
      return idRequiredInput(args, 'campaignId', 'Meta campaign ID', { campaignId: extractFirstId(args, [/campaign\s+(?:id\s+)?([A-Za-z0-9_-]+)/i]) })
    case '/op-tiktok-campaigns':
      return idRequiredInput(args, 'advertiserId', 'TikTok advertiser ID', { advertiserId: extractFirstId(args, [/advertiser\s+(?:id\s+)?([A-Za-z0-9_-]+)/i]) })
    case '/op-tiktok-insights':
      return datedIdInput(args, 'advertiserId', 'TikTok advertiser ID', 'startDate', 'endDate')
    case '/op-snap-accounts':
      return idRequiredInput(args, 'orgId', 'Snapchat organization ID', { orgId: extractFirstId(args, [/org(?:anization)?\s+(?:id\s+)?([A-Za-z0-9_-]+)/i]) })
    case '/op-snap-campaigns':
      return idRequiredInput(args, 'adAccountId', 'Snapchat ad account ID', { adAccountId: extractAdAccountId(args) })
    case '/op-snap-insights':
      return snapchatInsightInput(args)
    case '/op-skill-pack':
      return skillInput(args)
    case '/op-task-force':
      return agentInput(args)
    default:
      return EMPTY_INPUT_TOOLS.has(command.tool) ? { toolInput: {} } : { toolInput: args ? { query: args } : {} }
  }
}

function parseLegacyStructuredInput(args: string): NaturalToolInputResult | null {
  if (!args.startsWith('{')) return null
  try {
    const parsed = JSON.parse(args) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { error: 'That structured command input is not usable. Rephrase it as a normal sentence.' }
    }
    return { toolInput: parsed as Record<string, unknown> }
  } catch {
    return { error: 'That structured command input did not parse. Rephrase it as a normal sentence.' }
  }
}

function intakeInput(args: string): NaturalToolInputResult {
  if (!args) {
    return { error: '/intake needs raw notes after the command. Try: /intake Brand: your company. Audience: founders. Offer: AI campaign ops.' }
  }
  return {
    toolInput: {
      name: 'onboard',
      args: {
        notes: args,
        includeLaunchBundle: true,
      },
    },
  }
}

function narrateInput(args: string): NaturalToolInputResult {
  if (!args) return { error: 'Add the voiceover script after /op-voiceover.' }
  const voice = VOICE_PRESETS.find(preset => new RegExp(`\\b${preset}\\b`, 'i').test(args))
  const name = nameCue(args) ?? slugFromText(args, 'voiceover')
  const text = textAfterColon(args) ?? quotedText(args) ?? phraseAfter(args, ['script', 'text', 'say']) ?? stripDirectivePhrases(args)
  return { toolInput: { text, name, ...(voice ? { voice } : {}) } }
}

function contentCalendarInput(args: string): NaturalToolInputResult {
  return {
    toolInput: {
      platform: inferSocialPlatform(args),
      weeks: extractNumberNear(args, ['week', 'weeks']) ?? 2,
      postsPerWeek: extractNumberNear(args, ['posts per week', 'posts/week', 'posts']) ?? 4,
      theme: args,
    },
  }
}

function googleAdsCopyInput(args: string): NaturalToolInputResult {
  return {
    toolInput: {
      service: phraseAfter(args, ['service', 'for']) ?? titleFromText(args, 'Service'),
      keywords: phraseAfter(args, ['keywords', 'keyword']) ?? args,
      location: phraseAfter(args, ['in', 'location']),
      usp: phraseAfter(args, ['usp', 'differentiator']),
      cta: phraseAfter(args, ['cta', 'call to action']),
    },
  }
}

function smsInput(args: string): NaturalToolInputResult {
  return {
    toolInput: {
      goal: phraseAfter(args, ['goal', 'for']) ?? args,
      offer: phraseAfter(args, ['offer', 'promo']) ?? args,
      count: extractNumberNear(args, ['message', 'messages', 'sms']),
      urgency: phraseAfter(args, ['urgency', 'urgent because']),
    },
  }
}

function copyAuditInput(args: string): NaturalToolInputResult {
  return {
    toolInput: {
      copy: quotedText(args) ?? args,
      type: inferCopyType(args),
      goal: phraseAfter(args, ['goal', 'objective']),
    },
  }
}

function emailSequenceInput(args: string): NaturalToolInputResult {
  return {
    toolInput: {
      sequenceType: inferSequenceType(args),
      emailCount: extractNumberNear(args, ['email', 'emails', 'message', 'messages']) ?? 3,
      offer: phraseAfter(args, ['offer', 'for']) ?? args,
      audience: phraseAfter(args, ['audience', 'to']),
      tone: phraseAfter(args, ['tone']),
      save: !hasAny(args, ['do not save', "don't save", 'draft only']),
    },
  }
}

function archiveInput(args: string): NaturalToolInputResult {
  return {
    toolInput: {
      name: titleFromText(args, 'Campaign Asset'),
      type: inferContentType(args),
      content: args,
    },
  }
}

function adPerformanceInput(args: string): NaturalToolInputResult {
  const campaign = segmentAfter(args, ['campaign']) ?? titleFromText(args, 'Campaign')
  const spend = extractMoney(args, ['spend', 'spent'])
  const reach = extractNumberNear(args, ['reach'])
  const impressions = extractNumberNear(args, ['impressions', 'impression'])
  const linkClicks = extractNumberNear(args, ['link clicks', 'clicks'])
  const ctrAll = extractPercent(args, ['ctr']) ?? 0
  const cpm = extractMoney(args, ['cpm']) ?? 0
  if (spend === undefined || reach === undefined || impressions === undefined || linkClicks === undefined) {
    return { error: 'Include campaign, spend, reach, impressions, and clicks in plain English so the report can be saved.' }
  }
  const clicksAll = extractNumberNear(args, ['all clicks', 'total clicks']) ?? linkClicks
  return {
    toolInput: {
      account: phraseAfter(args, ['account']) ?? 'Main',
      currency: 'USD',
      period: segmentAfter(args, ['period', 'for']) ?? monthYear(args) ?? currentMonthLabel(),
      notes: args,
      rows: [{
        campaign,
        platform: inferMetaPlatform(args),
        spend,
        reach,
        impressions,
        frequency: extractNumberNear(args, ['frequency']) ?? 0,
        linkClicks,
        cpcLinkClick: extractMoney(args, ['cpc', 'cost per click']) ?? null,
        clicksAll,
        cpcAll: extractMoney(args, ['all cpc']) ?? null,
        ctrAll,
        cpm,
      }],
    },
  }
}

function campaignBriefInput(args: string): NaturalToolInputResult {
  return {
    toolInput: {
      goal: phraseAfter(args, ['goal', 'objective']) ?? args,
      product: phraseAfter(args, ['product', 'offer', 'for']) ?? titleFromText(args, 'Current Offer'),
      channels: inferChannels(args),
      timeline: phraseAfter(args, ['timeline']),
      budget: phraseAfter(args, ['budget']),
      kpis: phraseAfter(args, ['kpi', 'kpis', 'success']),
    },
  }
}

function dnsInput(args: string, includeProvider: boolean): NaturalToolInputResult {
  const domain = extractDomain(args)
  if (!domain) return { error: 'Include the customer domain in plain English, like: set up DNS for example.com on Cloudflare.' }
  return {
    toolInput: {
      domain,
      workspaceSubdomain: phraseAfter(args, ['workspace', 'subdomain']),
      appTargetHostname: phraseAfter(args, ['target', 'points to']),
      includeRootARecords: hasAny(args, ['root records', 'apex', 'root a']),
      includeMailboxRecords: hasAny(args, ['mail', 'mailbox', 'mx']),
      includeVerificationRecords: hasAny(args, ['verification', 'google-site-verification']),
      ...(includeProvider ? { provider: hasAny(args, ['route53', 'aws']) ? 'route53' : 'cloudflare' } : {}),
    },
  }
}

function trackingInput(args: string): NaturalToolInputResult {
  const gtmId = firstMatch(args, /\bGTM-[A-Z0-9]+\b/i)
  if (!gtmId) return { error: 'Include the GTM container ID in plain English, like: deploy tracking for GTM-XXXXXXX on Shopify.' }
  return {
    toolInput: {
      gtmId: gtmId.toUpperCase(),
      ga4Id: firstMatch(args, /\bG-[A-Z0-9]+\b/i)?.toUpperCase(),
      googleAdsId: firstMatch(args, /\bAW-\d+\b/i)?.toUpperCase(),
      googleAdsLabel: phraseAfter(args, ['conversion label', 'label']),
      platform: inferWebsitePlatform(args),
      conversionEvents: phraseAfter(args, ['events', 'conversions', 'track']),
    },
  }
}

function gmailSendInput(args: string): NaturalToolInputResult {
  const emails = extractEmails(args)
  if (emails.length === 0) return { error: 'Include at least one recipient email address.' }
  const subject = subjectFromArgs(args) ?? titleFromText(args, 'Quick follow-up')
  return {
    toolInput: {
      to: emails,
      subject,
      textBody: phraseAfter(args, ['body', 'message', 'saying', 'say']) ?? args,
    },
  }
}

function driveCreateInput(args: string): NaturalToolInputResult {
  return {
    toolInput: {
      name: phraseAfter(args, ['named', 'called', 'file']) ?? titleFromText(args, 'Campaign Notes'),
      mimeType: inferMimeType(args),
      content: phraseAfter(args, ['content', 'with']) ?? args,
      description: phraseAfter(args, ['description']),
    },
  }
}

function sheetsReadInput(args: string): NaturalToolInputResult {
  const spreadsheetId = extractSpreadsheetId(args)
  if (!spreadsheetId) return { error: 'Include the Google Sheet ID or URL.' }
  return { toolInput: { spreadsheetId, range: extractSheetRange(args) ?? 'Sheet1!A1:Z100' } }
}

function sheetsWriteInput(args: string): NaturalToolInputResult {
  const spreadsheetId = extractSpreadsheetId(args)
  const range = extractSheetRange(args)
  const value = phraseAfter(args, ['write', 'put', 'value', 'values']) ?? quotedText(args)
  if (!spreadsheetId || !range || !value) {
    return { error: 'Include the Google Sheet ID or URL, the range, and the value to write.' }
  }
  return { toolInput: { spreadsheetId, range, values: [[value]], valueInputOption: 'USER_ENTERED' } }
}

function calendarListInput(args: string): NaturalToolInputResult {
  const dates = dateRangeInput(args)
  return { toolInput: { ...dates, query: args || undefined, maxResults: extractNumberNear(args, ['max', 'limit']) ?? 10 } }
}

function calendarCreateInput(args: string): NaturalToolInputResult {
  const times = extractDateTimes(args)
  if (times.length === 0) {
    return { error: 'Include the start time in plain English, like: Campaign Review on May 20 2026 at 2:00 PM for 30 minutes.' }
  }
  const start = times[0]
  const end = times[1] ?? addMinutes(start, extractNumberNear(args, ['minute', 'minutes']) ?? 30)
  return {
    toolInput: {
      summary: phraseBeforeDate(args) ?? titleFromText(args, 'Calendar Event'),
      start,
      end,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Chicago',
      description: args,
      attendees: extractEmails(args),
    },
  }
}

function freeBusyInput(args: string): NaturalToolInputResult {
  const dates = dateRangeInput(args, 1)
  return { toolInput: { ...dates, calendarIds: ['primary'], timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Chicago' } }
}

function gaTrafficInput(args: string): NaturalToolInputResult {
  const propertyId = firstMatch(args, /\b\d{5,}\b/)
  if (!propertyId) return { error: 'Include the GA4 property ID.' }
  return { toolInput: { propertyId, ...analyticsDateRange(args) } }
}

function gaReportInput(args: string): NaturalToolInputResult {
  const propertyId = firstMatch(args, /\b\d{5,}\b/)
  if (!propertyId) return { error: 'Include the GA4 property ID.' }
  return {
    toolInput: {
      propertyId,
      ...analyticsDateRange(args),
      dimensions: splitList(phraseAfter(args, ['dimensions'])) ?? ['sessionSourceMedium'],
      metrics: splitList(phraseAfter(args, ['metrics'])) ?? ['sessions', 'conversions'],
      limit: extractNumberNear(args, ['limit', 'rows']) ?? 25,
    },
  }
}

function googleAdsInsightInput(args: string): NaturalToolInputResult {
  const customerId = extractCustomerId(args)
  if (!customerId) return { error: 'Include the Google Ads customer ID.' }
  return { toolInput: { customerId, ...dateRangeInput(args, 30, 'startDate', 'endDate') } }
}

function metaCreateInput(args: string): NaturalToolInputResult {
  const adAccountId = extractAdAccountId(args)
  if (!adAccountId) return { error: 'Include the Meta ad account ID.' }
  const name = nameCue(args) ?? phraseAfter(args, ['called', 'campaign']) ?? titleFromText(args, 'Meta Campaign')
  return {
    toolInput: {
      adAccountId,
      name,
      objective: inferMetaObjective(args),
      idempotencyKey: `ui-${Date.now().toString(36)}-${slugFromText(name, 'campaign')}`,
      dailyBudgetCents: extractMoneyCents(args, ['daily budget', 'budget']) ?? extractFirstMoneyCents(args),
    },
  }
}

function metaUpdateInput(args: string): NaturalToolInputResult {
  const campaignId = extractFirstId(args, [/campaign\s+(?:id\s+)?([A-Za-z0-9_-]+)/i])
  if (!campaignId) return { error: 'Include the Meta campaign ID.' }
  return {
    toolInput: {
      campaignId,
      name: phraseAfter(args, ['rename to', 'name']),
      status: inferMetaStatus(args),
      dailyBudgetCents: extractMoneyCents(args, ['daily budget', 'budget']),
    },
  }
}

function datedIdInput(
  args: string,
  field: string,
  label: string,
  startField: string,
  endField: string,
): NaturalToolInputResult {
  const id = extractFirstId(args, [new RegExp(`${label.replace(/\s+/g, '\\s+')}\\s+([A-Za-z0-9_-]+)`, 'i'), /\b([A-Za-z0-9_-]{6,})\b/])
  if (!id) return { error: `Include the ${label}.` }
  return { toolInput: { [field]: id, ...dateRangeInput(args, 30, startField, endField) } }
}

function snapchatInsightInput(args: string): NaturalToolInputResult {
  const campaignId = extractFirstId(args, [/campaign\s+(?:id\s+)?([A-Za-z0-9_-]+)/i])
  if (!campaignId) return { error: 'Include the Snapchat campaign ID.' }
  return { toolInput: { campaignId, ...dateRangeInput(args, 30, 'startTime', 'endTime') } }
}

function skillInput(args: string): NaturalToolInputResult {
  const words = args.split(/\s+/)
  const name = phraseAfter(args, ['skill']) ?? words[0] ?? 'campaign'
  return { toolInput: { name, args: { prompt: args } } }
}

function agentInput(args: string): NaturalToolInputResult {
  return {
    toolInput: {
      description: titleFromText(args, 'Worker'),
      prompt: args,
      agentType: inferAgentType(args),
    },
  }
}

function idRequiredInput(
  args: string,
  field: string,
  label: string,
  input: Record<string, string | undefined>,
): NaturalToolInputResult {
  if (!input[field]) return { error: `Include the ${label}.` }
  return { toolInput: input as Record<string, unknown> }
}

function listInput(args: string, queryField: string, limitField: string): Record<string, unknown> {
  if (!args) return {}
  return {
    [queryField]: args,
    [limitField]: extractNumberNear(args, ['max', 'limit', 'latest', 'recent']),
  }
}

function limitInput(args: string): Record<string, unknown> {
  const limit = extractNumberNear(args, ['limit', 'latest', 'recent'])
  return limit ? { limit } : {}
}

function dateRangeInput(
  args: string,
  defaultDays = 7,
  startField = 'timeMin',
  endField = 'timeMax',
): Record<string, string> {
  if (startField.endsWith('Date') || endField.endsWith('Date')) {
    const dates = extractDateOnly(args)
    if (dates.length >= 2) return { [startField]: dates[0], [endField]: dates[1] }
    return { [startField]: dateOnlyDaysAgo(defaultDays), [endField]: dateOnlyToday() }
  }
  const dates = extractDateTimes(args)
  if (dates.length >= 2) return { [startField]: dates[0], [endField]: dates[1] }
  if (dates.length === 1) return { [startField]: dates[0], [endField]: addDays(dates[0], defaultDays) }
  return { [startField]: isoDaysAgo(defaultDays), [endField]: new Date().toISOString() }
}

function analyticsDateRange(args: string): Record<string, string> {
  const dates = extractDateOnly(args)
  if (dates.length >= 2) return { startDate: dates[0], endDate: dates[1] }
  return { startDate: '30daysAgo', endDate: 'today' }
}

function extractDateTimes(args: string): string[] {
  const relativeRange = relativeDayRange(args)
  if (relativeRange.length > 0) return relativeRange

  const iso = args.match(/\d{4}-\d{2}-\d{2}(?:[T\s]\d{1,2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?/g) ?? []
  const parsedIso = iso.map(toIsoDateTime).filter(Boolean)
  if (parsedIso.length > 0) return parsedIso

  const natural = args.match(/\b(?:today|tomorrow|[A-Z][a-z]+ \d{1,2}(?:,? \d{4})?)\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?/gi) ?? []
  return natural.map(toIsoDateTime).filter(Boolean)
}

function relativeDayRange(args: string): string[] {
  const match = args.match(/\b(today|tomorrow)\b.*?\bfrom\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s+to\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i)
  if (!match) return []
  const day = match[1]
  const start = toIsoDateTime(`${day} ${match[2]}`)
  const end = toIsoDateTime(`${day} ${match[3]}`)
  return [start, end].filter(Boolean)
}

function extractDateOnly(args: string): string[] {
  return args.match(/\d{4}-\d{2}-\d{2}/g) ?? []
}

function toIsoDateTime(value: string): string {
  const now = new Date()
  let normalized = value.trim()
  if (/^today\b/i.test(normalized)) {
    normalized = normalized.replace(/^today\b/i, now.toDateString())
  }
  if (/^tomorrow\b/i.test(normalized)) {
    const tomorrow = new Date(now)
    tomorrow.setDate(now.getDate() + 1)
    normalized = normalized.replace(/^tomorrow\b/i, tomorrow.toDateString())
  }
  if (!/\b\d{4}\b/.test(normalized) && /^[A-Z][a-z]+ \d{1,2}/.test(normalized)) {
    normalized = normalized.replace(/^([A-Z][a-z]+ \d{1,2})\b/, `$1 ${now.getFullYear()}`)
  }
  const parsed = new Date(normalized)
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString()
}

function addMinutes(iso: string, minutes: number): string {
  const date = new Date(iso)
  date.setMinutes(date.getMinutes() + minutes)
  return date.toISOString()
}

function addDays(iso: string, days: number): string {
  const date = new Date(iso)
  date.setDate(date.getDate() + days)
  return date.toISOString()
}

function isoDaysAgo(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() - days)
  return date.toISOString()
}

function dateOnlyDaysAgo(days: number): string {
  return isoDaysAgo(days).slice(0, 10)
}

function dateOnlyToday(): string {
  return new Date().toISOString().slice(0, 10)
}

function phraseBeforeDate(args: string): string | undefined {
  const idx = args.search(/\b(?:today|tomorrow|[A-Z][a-z]+ \d{1,2}|\d{4}-\d{2}-\d{2})\b/i)
  if (idx <= 0) return undefined
  return cleanText(args.slice(0, idx).replace(/\b(on|at|from|between)\s*$/i, ''))
}

function phraseAfter(args: string, labels: string[]): string | undefined {
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = args.match(new RegExp(`\\b${escaped}\\b\\s*[:=-]?\\s*([^.;\\n]+)`, 'i'))
    const value = cleanText(match?.[1] ?? '')
    if (value) return value
  }
  return undefined
}

function nameCue(args: string): string | undefined {
  const value = args.match(/\b(?:save as|named|name)\b\s*[:=-]?\s*([^:.;\n]+)/i)?.[1]
  return cleanText((value ?? '').split(/\bwith\b/i)[0] ?? '') || undefined
}

function textAfterColon(args: string): string | undefined {
  const index = args.indexOf(':')
  if (index < 0) return undefined
  return cleanText(args.slice(index + 1)) || undefined
}

function segmentAfter(args: string, labels: string[]): string | undefined {
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const value = args.match(new RegExp(`\\b${escaped}\\b\\s*[:=-]?\\s*([^,.;\\n]+)`, 'i'))?.[1]
    const cleaned = cleanText(value ?? '')
    if (cleaned) return cleaned
  }
  return undefined
}

function subjectFromArgs(args: string): string | undefined {
  const value = phraseAfter(args, ['subject'])
  if (!value) return undefined
  return cleanText(value.split(/\b(?:and say|body|message|saying)\b/i)[0] ?? '') || undefined
}

function monthYear(args: string): string | undefined {
  return args.match(/\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}\b/i)?.[0]
}

function titleFromText(args: string, fallback: string): string {
  const quoted = quotedText(args)
  if (quoted) return truncateTitle(quoted)
  const beforeBreak = cleanText(args.split(/[.;\n]/, 1)[0] ?? '')
  return truncateTitle(beforeBreak || fallback)
}

function truncateTitle(value: string): string {
  const words = cleanText(value).split(/\s+/).filter(Boolean)
  return words.slice(0, 8).join(' ') || 'Untitled'
}

function quotedText(args: string): string | undefined {
  const match = args.match(/"([^"]+)"|'([^']+)'/)
  return cleanText(match?.[1] ?? match?.[2] ?? '') || undefined
}

function cleanText(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function stripDirectivePhrases(args: string): string {
  return cleanText(args
    .replace(/\b(save as|named|name|voice|using voice)\b\s*[:=-]?\s*[^.;]+/gi, ' ')
    .replace(/\b(script|text|say|read)\b\s*[:=-]?\s*/i, ''))
}

function slugFromText(value: string, fallback: string): string {
  const slug = value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48)
  return slug || fallback
}

function firstMatch(args: string, pattern: RegExp): string | undefined {
  return args.match(pattern)?.[0]
}

function extractFirstId(args: string, patterns: RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const match = args.match(pattern)
    const value = cleanText(match?.[1] ?? '')
    if (value) return value
  }
  return undefined
}

function extractAdAccountId(args: string): string | undefined {
  return firstMatch(args, /\bact_\d+\b/i) ?? extractFirstId(args, [/ad account\s+(?:id\s+)?([A-Za-z0-9_-]+)/i])
}

function extractCustomerId(args: string): string | undefined {
  return firstMatch(args, /\b\d{3}-?\d{3}-?\d{4}\b/)
}

function extractDomain(args: string): string | undefined {
  return firstMatch(args, /\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/i)?.toLowerCase()
}

function extractSpreadsheetId(args: string): string | undefined {
  return extractFirstId(args, [
    /\/spreadsheets\/d\/([A-Za-z0-9_-]+)/i,
    /sheet\s+(?:id\s+)?([A-Za-z0-9_-]{12,})/i,
    /spreadsheet\s+(?:id\s+)?([A-Za-z0-9_-]{12,})/i,
  ])
}

function extractSheetRange(args: string): string | undefined {
  return args.match(/\b[A-Za-z0-9_]+![A-Z]+[0-9]+(?::[A-Z]+[0-9]+)?\b/)?.[0]?.trim()
}

function extractEmails(args: string): string[] {
  return Array.from(new Set(args.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? []))
}

function extractNumberNear(args: string, labels: string[]): number | undefined {
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const after = args.match(new RegExp(`\\b${escaped}\\b\\s*[:=-]?\\s*([\\d,.]+)`, 'i'))
    const before = args.match(new RegExp(`([\\d,.]+)\\s*\\b${escaped}\\b`, 'i'))
    const parsed = parseNumber(after?.[1] ?? before?.[1])
    if (parsed !== undefined) return parsed
  }
  return undefined
}

function extractMoney(args: string, labels: string[]): number | undefined {
  for (const label of labels) {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const match = args.match(new RegExp(`\\b${escaped}\\b\\s*[:=-]?\\s*\\$?([\\d][\\d,.]*)`, 'i'))
    const before = args.match(new RegExp(`\\$?([\\d][\\d,.]*)\\s*\\b${escaped}\\b`, 'i'))
    const parsed = parseNumber(match?.[1] ?? before?.[1])
    if (parsed !== undefined) return parsed
  }
  return undefined
}

function extractMoneyCents(args: string, labels: string[]): number | undefined {
  const value = extractMoney(args, labels)
  return value === undefined ? undefined : Math.round(value * 100)
}

function extractFirstMoneyCents(args: string): number | undefined {
  const value = parseNumber(args.match(/\$([0-9][\d,.]*)/)?.[1])
  return value === undefined ? undefined : Math.round(value * 100)
}

function extractPercent(args: string, labels: string[]): number | undefined {
  for (const label of labels) {
    const value = extractNumberNear(args, [label])
    if (value !== undefined) return value
  }
  return undefined
}

function parseNumber(value: string | undefined): number | undefined {
  if (!value) return undefined
  if (!/\d/.test(value)) return undefined
  const parsed = Number(value.replace(/,/g, '').replace(/[^\d-]+$/g, ''))
  return Number.isFinite(parsed) ? parsed : undefined
}

function hasAny(args: string, needles: string[]): boolean {
  const haystack = args.toLowerCase()
  return needles.some(needle => haystack.includes(needle.toLowerCase()))
}

function inferSocialPlatform(args: string): 'instagram' | 'facebook' | 'both' {
  if (hasAny(args, ['instagram', 'ig'])) return 'instagram'
  if (hasAny(args, ['facebook', 'fb'])) return 'facebook'
  return 'both'
}

function inferMetaPlatform(args: string): 'all' | 'facebook' | 'instagram' | 'threads' {
  if (hasAny(args, ['instagram'])) return 'instagram'
  if (hasAny(args, ['threads'])) return 'threads'
  if (hasAny(args, ['facebook'])) return 'facebook'
  return 'all'
}

function inferCopyType(args: string): 'ad' | 'email' | 'landing_page' | 'social' | 'sms' | 'other' {
  if (hasAny(args, ['landing page'])) return 'landing_page'
  if (hasAny(args, ['email'])) return 'email'
  if (hasAny(args, ['social', 'post'])) return 'social'
  if (hasAny(args, ['sms', 'text message'])) return 'sms'
  if (hasAny(args, ['ad', 'headline'])) return 'ad'
  return 'other'
}

function inferSequenceType(args: string): 'welcome' | 'nurture' | 'promotional' | 'reengagement' | 'post_purchase' | 'custom' {
  if (hasAny(args, ['welcome'])) return 'welcome'
  if (hasAny(args, ['nurture'])) return 'nurture'
  if (hasAny(args, ['promo', 'promotion', 'sale'])) return 'promotional'
  if (hasAny(args, ['reengagement', 'winback', 'win-back'])) return 'reengagement'
  if (hasAny(args, ['post purchase', 'post-purchase'])) return 'post_purchase'
  return 'custom'
}

function inferContentType(args: string): typeof CONTENT_TYPES[number] {
  if (hasAny(args, ['email sequence'])) return 'email_sequence'
  if (hasAny(args, ['landing page'])) return 'landing_page'
  if (hasAny(args, ['google ad'])) return 'google_ads'
  if (hasAny(args, ['calendar'])) return 'content_calendar'
  if (hasAny(args, ['email'])) return 'email'
  if (hasAny(args, ['ad copy', 'ad'])) return 'ad_copy'
  if (hasAny(args, ['social', 'post'])) return 'social'
  if (hasAny(args, ['brief'])) return 'brief'
  if (hasAny(args, ['sms', 'text'])) return 'sms'
  return 'other'
}

function inferChannels(args: string): string[] | undefined {
  const channels = ['email', 'sms', 'google ads', 'meta ads', 'linkedin', 'instagram', 'facebook', 'tiktok']
    .filter(channel => hasAny(args, [channel]))
  return channels.length > 0 ? channels : undefined
}

function inferWebsitePlatform(args: string): 'html' | 'wordpress' | 'squarespace' | 'shopify' | 'webflow' | 'wix' | undefined {
  if (hasAny(args, ['wordpress'])) return 'wordpress'
  if (hasAny(args, ['squarespace'])) return 'squarespace'
  if (hasAny(args, ['shopify'])) return 'shopify'
  if (hasAny(args, ['webflow'])) return 'webflow'
  if (hasAny(args, ['wix'])) return 'wix'
  if (hasAny(args, ['html', 'custom site'])) return 'html'
  return undefined
}

function inferMimeType(args: string): string | undefined {
  if (hasAny(args, ['markdown', 'md'])) return 'text/markdown'
  if (hasAny(args, ['html'])) return 'text/html'
  if (hasAny(args, ['csv'])) return 'text/csv'
  return 'text/plain'
}

function inferMetaObjective(args: string): string {
  if (hasAny(args, ['lead'])) return 'OUTCOME_LEADS'
  if (hasAny(args, ['sale', 'purchase', 'conversion'])) return 'OUTCOME_SALES'
  if (hasAny(args, ['traffic', 'click'])) return 'OUTCOME_TRAFFIC'
  if (hasAny(args, ['awareness', 'reach'])) return 'OUTCOME_AWARENESS'
  return 'OUTCOME_LEADS'
}

function inferMetaStatus(args: string): 'ACTIVE' | 'PAUSED' | undefined {
  if (hasAny(args, ['active', 'turn on'])) return 'ACTIVE'
  if (hasAny(args, ['pause', 'paused', 'turn off'])) return 'PAUSED'
  return undefined
}

function inferAgentType(args: string): 'researcher' | 'copywriter' | 'analyst' | 'general' {
  if (hasAny(args, ['research', 'find'])) return 'researcher'
  if (hasAny(args, ['copy', 'write', 'variant'])) return 'copywriter'
  if (hasAny(args, ['analyze', 'audit', 'report'])) return 'analyst'
  return 'general'
}

function splitList(value: string | undefined): string[] | undefined {
  if (!value) return undefined
  const parts = value.split(/[,/]/).map(item => cleanText(item)).filter(Boolean)
  return parts.length > 0 ? parts : undefined
}

function currentMonthLabel(): string {
  return new Date().toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
}
