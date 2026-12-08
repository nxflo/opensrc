import { useEffect, useRef, useState } from 'react'
import { Markdown } from '../Markdown.js'
import { ActionCards, stripActionCardLinks } from './ActionCards.js'
import type { ChatMessage } from '../types.js'
import { buildNaturalToolInput } from '../chatCommandInputs.js'
import { BrandName } from './BrandName.js'
import { useAuth } from '../contexts/AuthContext.js'
import { useSession } from '../contexts/SessionContext.js'

const APP_VERSION = 'v1.0.0-rc.1'
const SPINNER_CHARS = ['◐', '◓', '◑', '◒']
const DIRECT_TOOL_PREFIX = '__NXFLO_TOOL__'
const CSRF_HEADER = 'X-NXFLO-CSRF'
const CSRF_VALUE = '1'
const VOICE_TEXT_LIMIT = 4_000
const ADVANCED_COMMANDS_STORAGE_KEY = 'nxflo_advanced_commands'
const DNS_COMMANDS = new Set(['/op-dns-plan', '/op-dns-connect'])
const CALENDAR_COMMANDS = new Set([
  '/op-calendar-grid',
  '/op-gcal-status',
  '/op-gcal-list',
  '/op-gcal-create',
  '/op-gcal-freebusy',
  '/op-gcal-audit',
])
const GOOGLE_APP_KEYS = [
  'calendar',
  'gmail',
  'drive',
  'sheets',
  'docs',
  'tasks',
  'people',
  'ads',
  'analytics',
  'tagmanager',
  'business_profile',
  'youtube',
  'search_console',
] as const

type ActivityKind = 'tool' | 'agent'
type ActivityStatus = 'start' | 'done'

export interface ActivityEvent {
  id: string
  kind: ActivityKind
  label: string
  status: ActivityStatus
  at: number
}

interface PendingAttachment {
  id: string
  name: string
  size: number
  text?: string
  truncated?: boolean
  isText: boolean
}

interface SlashCommand {
  code: string
  tool: string
  label: string
  requiresInput: boolean
  example: string
}

interface ApprovalRequest {
  id: string
  approvalId: string
  command: SlashCommand
  toolInput: Record<string, unknown>
  display: string
  argsRaw: string
  createdAt: number
}

const HIGH_RISK_COMMANDS = new Set([
  'google_gmail_send_message',
  'google_drive_create_file',
  'google_sheets_write_values',
  'google_calendar_create_event',
  'google_calendar_disconnect',
  'google_cloud_schedule_sync',
  'save_brand_voice',
  'save_persona',
  'save_offer',
  'save_competitor',
  'save_ad_performance',
  'save_campaign',
  'deploy_tracking',
  'narrate',
  'agent',
  'skill',
])

function getInitialAdvancedMode(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(ADVANCED_COMMANDS_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

const SLASH_COMMANDS: SlashCommand[] = [
  { code: '/intake', tool: 'skill', label: 'Ingest raw marketing notes and auto-save context', requiresInput: true, example: '/intake Brand: Your company. Audience: founders and agencies. Offer: AI campaign ops. Goals: 20 SQL/month.' },
  { code: '/op-voice-save', tool: 'save_brand_voice', label: 'Store brand voice profile', requiresInput: true, example: '/op-voice-save Confident, direct, a little witty. Audience is SaaS founders.' },
  { code: '/op-voice-read', tool: 'get_brand_voice', label: 'Fetch brand voice profile', requiresInput: false, example: '/op-voice-read' },
  { code: '/op-voiceover', tool: 'narrate', label: 'Generate ElevenLabs voiceover file', requiresInput: true, example: '/op-voiceover Read this in Rachel voice and save as launch intro: Welcome to your launch.' },
  { code: '/op-voice-list', tool: 'list_voices', label: 'List ElevenLabs voices', requiresInput: false, example: '/op-voice-list' },
  { code: '/op-voice-usage', tool: 'voice_usage', label: 'Check ElevenLabs usage', requiresInput: false, example: '/op-voice-usage' },
  { code: '/op-persona-lock', tool: 'save_persona', label: 'Save audience persona', requiresInput: true, example: '/op-persona-lock Founder Fiona is time-poor, wants predictable pipeline, and hates duct-taped tools.' },
  { code: '/op-persona-read', tool: 'get_personas', label: 'List saved personas', requiresInput: false, example: '/op-persona-read' },
  { code: '/op-offer-arm', tool: 'save_offer', label: 'Save offer details', requiresInput: true, example: '/op-offer-arm Q2 Accelerator is an 8-week growth sprint for teams that need qualified pipeline fast.' },
  { code: '/op-rival-map', tool: 'save_competitor', label: 'Save competitor intel', requiresInput: true, example: '/op-rival-map RivalCo has strong brand reach but weak implementation support.' },
  { code: '/op-calendar-grid', tool: 'generate_content_calendar', label: 'Generate content calendar', requiresInput: true, example: '/op-calendar-grid Instagram calendar for 2 weeks, 4 posts per week, focused on CRM automation.' },
  { code: '/op-ads-strike', tool: 'google_ads_copy', label: 'Generate Google ad copy', requiresInput: true, example: '/op-ads-strike Google Ads copy for CRM migration service. Keywords: CRM migration, HubSpot cleanup.' },
  { code: '/op-sms-salvo', tool: 'sms_campaign', label: 'Generate SMS campaign', requiresInput: true, example: '/op-sms-salvo Write 2 SMS messages for a 20 percent demo-booking promo with Friday urgency.' },
  { code: '/op-copy-audit', tool: 'analyze_copy', label: 'Analyze existing copy', requiresInput: true, example: '/op-copy-audit Audit this ad: We help operators launch campaigns without duct tape.' },
  { code: '/op-email-drill', tool: 'generate_email_sequence', label: 'Generate email sequence', requiresInput: true, example: '/op-email-drill Write a 3-email welcome sequence for booking a demo with busy founders.' },
  { code: '/op-archive-stow', tool: 'save_campaign', label: 'Save campaign asset', requiresInput: true, example: '/op-archive-stow Save this launch email: Subject line, preview text, and body are ready to reuse.' },
  { code: '/op-archive-list', tool: 'list_campaigns', label: 'List saved campaigns', requiresInput: false, example: '/op-archive-list' },
  { code: '/op-metrics-log', tool: 'save_ad_performance', label: 'Save ad report', requiresInput: true, example: '/op-metrics-log April 2026, campaign Spring Push, spend $500, reach 12000, impressions 18000, clicks 260, CTR 1.89, CPM $27.78.' },
  { code: '/op-metrics-pull', tool: 'get_ad_performance', label: 'Retrieve ad report', requiresInput: false, example: '/op-metrics-pull April 2026' },
  { code: '/op-brief-command', tool: 'build_campaign_brief', label: 'Build campaign brief', requiresInput: true, example: '/op-brief-command Build a brief for pipeline growth around the annual plan across email and Meta ads.' },
  { code: '/op-dns-plan', tool: 'dns_setup_plan', label: 'Generate DNS setup plan for a workspace domain', requiresInput: true, example: '/op-dns-plan Set up DNS for clientsite.com with acme as the workspace subdomain and app.example.com as the target.' },
  { code: '/op-dns-connect', tool: 'dns_connect_links', label: 'Open DNS connection checklist links', requiresInput: true, example: '/op-dns-connect Cloudflare DNS links for clientsite.com with acme as the workspace subdomain and mailbox records included.' },
  { code: '/op-tracking-deploy', tool: 'deploy_tracking', label: 'Generate tracking setup', requiresInput: true, example: '/op-tracking-deploy Deploy GTM-XXXXXXX on Shopify with GA4 G-ABC123 and lead form conversions.' },
  { code: '/op-gcal-status', tool: 'google_calendar_connection_status', label: 'Check Google apps connection', requiresInput: false, example: '/op-gcal-status' },
  { code: '/op-gapps-status', tool: 'google_apps_access_matrix', label: 'Show Google app access matrix', requiresInput: false, example: '/op-gapps-status Show missing Google app permissions and scopes.' },
  { code: '/op-gmail-list', tool: 'google_gmail_list_messages', label: 'List recent Gmail messages', requiresInput: false, example: '/op-gmail-list Show the latest 10 Gmail messages from the last 7 days.' },
  { code: '/op-gmail-send', tool: 'google_gmail_send_message', label: 'Send a Gmail message', requiresInput: true, example: '/op-gmail-send Email lead@example.com with subject Quick follow-up and say: Can we lock a time this week?' },
  { code: '/op-drive-list', tool: 'google_drive_list_files', label: 'List Google Drive files', requiresInput: false, example: '/op-drive-list Find recent Google Sheets in Drive.' },
  { code: '/op-drive-create', tool: 'google_drive_create_file', label: 'Create a Drive file', requiresInput: true, example: '/op-drive-create Create a file named Campaign Notes with the draft launch notes.' },
  { code: '/op-sheets-read', tool: 'google_sheets_read_values', label: 'Read values from Google Sheets', requiresInput: true, example: '/op-sheets-read Read Sheet1!A1:D20 from this Google Sheet URL.' },
  { code: '/op-sheets-write', tool: 'google_sheets_write_values', label: 'Write values to Google Sheets', requiresInput: true, example: '/op-sheets-write Write ROAS review into Sheet1!C2 in this Google Sheet URL.' },
  { code: '/op-gcal-list', tool: 'google_calendar_list_events', label: 'List calendar events', requiresInput: false, example: '/op-gcal-list Show my next 10 calendar events this week.' },
  { code: '/op-gcal-create', tool: 'google_calendar_create_event', label: 'Create calendar event', requiresInput: true, example: '/op-gcal-create Campaign Review on May 20 2026 at 2:00 PM for 30 minutes with pat@example.com.' },
  { code: '/op-gcal-freebusy', tool: 'google_calendar_freebusy', label: 'Check calendar free/busy', requiresInput: true, example: '/op-gcal-freebusy Check free busy tomorrow from 9:00 AM to 5:00 PM.' },
  { code: '/op-gcf-sync', tool: 'google_cloud_schedule_sync', label: 'Trigger Cloud Function sync', requiresInput: false, example: '/op-gcf-sync Run a manual calendar resync.' },
  { code: '/op-gcal-disconnect', tool: 'google_calendar_disconnect', label: 'Disconnect Google apps', requiresInput: false, example: '/op-gcal-disconnect' },
  { code: '/op-gcal-audit', tool: 'google_calendar_audit_log', label: 'View Google integration audit trail', requiresInput: false, example: '/op-gcal-audit Show the latest 10 Google integration events.' },
  { code: '/op-ga-status', tool: 'google_analytics_status', label: 'Check Google Analytics reporting access', requiresInput: false, example: '/op-ga-status' },
  { code: '/op-ga-properties', tool: 'google_analytics_list_properties', label: 'List GA4 properties', requiresInput: false, example: '/op-ga-properties' },
  { code: '/op-ga-traffic', tool: 'google_analytics_traffic_summary', label: 'Summarize GA4 traffic by channel', requiresInput: true, example: '/op-ga-traffic Traffic summary for GA4 property 123456789 over the last 30 days.' },
  { code: '/op-ga-report', tool: 'google_analytics_run_report', label: 'Run a custom GA4 report', requiresInput: true, example: '/op-ga-report Run GA4 property 123456789 by session source medium with sessions and conversions.' },
  { code: '/op-gads-status', tool: 'google_ads_status', label: 'Check Google Ads access', requiresInput: false, example: '/op-gads-status' },
  { code: '/op-gads-accounts', tool: 'google_ads_list_accounts', label: 'List Google Ads accounts', requiresInput: false, example: '/op-gads-accounts' },
  { code: '/op-gads-campaigns', tool: 'google_ads_list_campaigns', label: 'List Google Ads campaigns', requiresInput: true, example: '/op-gads-campaigns List campaigns for customer 123-456-7890.' },
  { code: '/op-gads-insights', tool: 'google_ads_campaign_insights', label: 'Pull Google Ads campaign performance', requiresInput: true, example: '/op-gads-insights Pull campaign performance for customer 123-456-7890 from 2026-04-01 to 2026-04-30.' },
  { code: '/op-gads-account', tool: 'google_ads_account_insights', label: 'Pull Google Ads account totals', requiresInput: true, example: '/op-gads-account Pull account totals for customer 123-456-7890 for last month.' },
  { code: '/op-gads-keywords', tool: 'google_ads_keyword_insights', label: 'Pull Google Ads keyword performance', requiresInput: true, example: '/op-gads-keywords Pull keyword performance for customer 123-456-7890 for April.' },
  { code: '/op-meta-create-campaign', tool: 'meta_ads_create_campaign', label: 'Create a paused Meta Ads campaign', requiresInput: true, example: '/op-meta-create-campaign Create a paused lead campaign in ad account act_123456789 named Spring lead gen with a $50 daily budget.' },
  { code: '/op-meta-update-campaign', tool: 'meta_ads_update_campaign', label: 'Update a Meta Ads campaign', requiresInput: true, example: '/op-meta-update-campaign Update campaign 120000000000000 to paused with a $50 daily budget.' },
  { code: '/op-meta-pause-campaign', tool: 'meta_ads_pause_campaign', label: 'Pause a Meta Ads campaign', requiresInput: true, example: '/op-meta-pause-campaign Pause campaign 120000000000000.' },
  { code: '/op-tiktok-status', tool: 'tiktok_ads_status', label: 'Check TikTok Ads access', requiresInput: false, example: '/op-tiktok-status' },
  { code: '/op-tiktok-accounts', tool: 'tiktok_list_ad_accounts', label: 'List TikTok ad accounts', requiresInput: false, example: '/op-tiktok-accounts' },
  { code: '/op-tiktok-campaigns', tool: 'tiktok_list_campaigns', label: 'List TikTok campaigns', requiresInput: true, example: '/op-tiktok-campaigns List campaigns for TikTok advertiser 1234567890.' },
  { code: '/op-tiktok-insights', tool: 'tiktok_campaign_insights', label: 'Pull TikTok campaign performance', requiresInput: true, example: '/op-tiktok-insights Pull TikTok performance for advertiser 1234567890 from 2026-04-01 to 2026-04-30.' },
  { code: '/op-snap-status', tool: 'snapchat_ads_status', label: 'Check Snapchat Ads access', requiresInput: false, example: '/op-snap-status' },
  { code: '/op-snap-orgs', tool: 'snapchat_list_organizations', label: 'List Snapchat organizations', requiresInput: false, example: '/op-snap-orgs' },
  { code: '/op-snap-accounts', tool: 'snapchat_list_ad_accounts', label: 'List Snapchat ad accounts', requiresInput: true, example: '/op-snap-accounts List ad accounts for Snapchat organization abcd1234.' },
  { code: '/op-snap-campaigns', tool: 'snapchat_list_campaigns', label: 'List Snapchat campaigns', requiresInput: true, example: '/op-snap-campaigns List campaigns for Snapchat ad account abcd1234.' },
  { code: '/op-snap-insights', tool: 'snapchat_campaign_insights', label: 'Pull Snapchat campaign totals', requiresInput: true, example: '/op-snap-insights Pull Snapchat totals for campaign abcd1234 from 2026-04-01 to 2026-04-30.' },
  { code: '/op-skill-pack', tool: 'skill', label: 'Run packaged skill prompt', requiresInput: true, example: '/op-skill-pack Run the campaign skill for a Q2 promo launch.' },
  { code: '/op-task-force', tool: 'agent', label: 'Request harnessed sub-agent artifact', requiresInput: true, example: '/op-task-force Have a copywriter draft variant B for the launch ads and return it for review.' },
]

function useSpinner(active: boolean): string {
  const [frame, setFrame] = useState(0)
  useEffect(() => {
    if (!active) return
    const t = setInterval(() => setFrame(f => (f + 1) % SPINNER_CHARS.length), 120)
    return () => clearInterval(t)
  }, [active])
  return SPINNER_CHARS[frame]
}

function randomId() { return Math.random().toString(36).slice(2, 10) }

function voiceTextFromMessage(text: string): string {
  const clean = stripActionCardLinks(text)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`#>*_~|-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return clean.slice(0, VOICE_TEXT_LIMIT).trim()
}

// ── Chat ───────────────────────────────────────────────────────────────────

export interface ChatProps {
  displayName: string
  billingStatus?: string
  billingEnabled?: boolean
  messages: ChatMessage[]
  streamingText: string
  statusLabel: string | null
  isStreaming: boolean
  isWaiting: boolean
  lastCost: number | null
  canInterrupt: boolean
  activity: ActivityEvent[]
  onNewChat(): void
  onSend(payload: { wireText: string; displayText: string }): void
  onInterrupt(): void
  onOpenDashboard(): void
}

export function Chat({ displayName, billingStatus, billingEnabled, messages, streamingText, statusLabel, isStreaming, isWaiting, lastCost, canInterrupt, activity, onNewChat, onSend, onInterrupt, onOpenDashboard }: ChatProps) {
  const [input, setInput] = useState('')
  const [history, setHistory] = useState<string[]>([])
  const [histIdx, setHistIdx] = useState(-1)
  const [inputNotice, setInputNotice] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [integrationsOpen, setIntegrationsOpen] = useState(false)
  const [integrationStatuses, setIntegrationStatuses] = useState<Record<string, boolean>>({})
  const [functionsOpen, setFunctionsOpen] = useState(false)
  const [showAdvancedCommands, setShowAdvancedCommands] = useState(getInitialAdvancedMode)
  const [attachments, setAttachments] = useState<PendingAttachment[]>([])
  const [approvalInboxOpen, setApprovalInboxOpen] = useState(false)
  const [approvalRequests, setApprovalRequests] = useState<ApprovalRequest[]>([])
  const [slashPanelDismissed, setSlashPanelDismissed] = useState(false)
  const [activeSlashIndex, setActiveSlashIndex] = useState(0)
  const [skillCommands, setSkillCommands] = useState<SlashCommand[]>([])
  const [voiceLoadingId, setVoiceLoadingId] = useState<string | null>(null)
  const [voicePlayingId, setVoicePlayingId] = useState<string | null>(null)
  const [feedbackByMsg, setFeedbackByMsg] = useState<Record<string, 1 | -1>>({})
  const { session: workspaceStatus } = useAuth()
  const { activeSessionId } = useSession()
  // Hidden unless the daemon advertises the capability (flag-gated server-side)
  // AND there's a real session to key feedback against.
  const feedbackEnabled = workspaceStatus?.features?.feedback === true && activeSessionId !== null
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null)
  const voiceUrlRef = useRef<string | null>(null)
  const spinner = useSpinner(isWaiting)
  const voiceSpinner = useSpinner(voiceLoadingId !== null)
  const normalizedCommandInput = input.startsWith('\\')
    ? `/${input.slice(1)}`
    : input
  const commandMode = normalizedCommandInput.startsWith('/')
  const baseSlashCommands = showAdvancedCommands
    ? SLASH_COMMANDS
    : SLASH_COMMANDS.filter(c => !DNS_COMMANDS.has(c.code))
  // Skills surfaced from /api/skills become runnable `/` commands too. They
  // route through the `skill` tool (see chatCommandInputs buildNaturalToolInput).
  const visibleSlashCommands = skillCommands.length > 0
    ? [...baseSlashCommands, ...skillCommands]
    : baseSlashCommands
  const slashMatches = commandMode
    ? visibleSlashCommands.filter(c => c.code.includes(normalizedCommandInput.toLowerCase()) || c.label.toLowerCase().includes(normalizedCommandInput.toLowerCase()))
    : []
  const calendarQuickCommands = commandMode
    ? visibleSlashCommands.filter(c => CALENDAR_COMMANDS.has(c.code)).slice(0, 6)
    : []
  // The palette shows at most 6 matches; nav + render share this slice.
  const visibleSlashMatches = slashMatches.slice(0, 6)
  const slashMatchKey = visibleSlashMatches.map(c => c.code).join('|')
  const activeSlashCommand = visibleSlashMatches[activeSlashIndex] ?? null

  // Reset the highlighted command to the top whenever the match set changes.
  useEffect(() => {
    setActiveSlashIndex(0)
  }, [slashMatchKey])

  // Load the workspace's runnable skills and surface them as `/` commands.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch('/api/skills', {
          credentials: 'include',
          headers: { 'X-NXFLO-CSRF': '1' },
        })
        if (!res.ok) return
        const body = await res.json() as { skills?: Array<{ id: string; description: string; whenToUse: string }> }
        if (cancelled || !Array.isArray(body.skills)) return
        const mapped: SlashCommand[] = body.skills.map(s => ({
          code: `/${s.id}`,
          tool: 'skill',
          label: s.description || s.id,
          requiresInput: false,
          example: s.whenToUse || `Run the ${s.id} skill.`,
        }))
        setSkillCommands(mapped)
      } catch {
        // Skills are additive — palette still works with the builtin commands.
      }
    })()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages, streamingText, statusLabel])

  useEffect(() => {
    function onGlobalKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        inputRef.current?.focus()
      }
      if (e.key === 'Escape') {
        setMenuOpen(false)
        setHelpOpen(false)
        setFunctionsOpen(false)
        setApprovalInboxOpen(false)
      }
    }
    window.addEventListener('keydown', onGlobalKeyDown)
    return () => window.removeEventListener('keydown', onGlobalKeyDown)
  }, [])

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (!menuRef.current) return
      if (!menuRef.current.contains(e.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [])

  useEffect(() => () => {
    voiceAudioRef.current?.pause()
    if (voiceUrlRef.current) URL.revokeObjectURL(voiceUrlRef.current)
  }, [])

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const gcal = params.get('gcal')
    if (!gcal) return
    if (gcal === 'connected') {
      setInputNotice('Google apps connected successfully for this workspace.')
    } else {
      const details = params.get('gcal_message')
      setInputNotice(details ? `Google apps connection failed: ${details}` : 'Google apps connection failed.')
    }
    params.delete('gcal')
    params.delete('gcal_message')

    const gcloud = params.get('gcloud')
    if (gcloud === 'connected') {
      setInputNotice('Google Cloud connected successfully.')
    } else if (gcloud) {
      const details = params.get('gcloud_message')
      setInputNotice(details ? `Google Cloud connection failed: ${details}` : 'Google Cloud connection failed.')
    }
    params.delete('gcloud')
    params.delete('gcloud_message')

    for (const [slug, label] of [['meta', 'Meta Ads'], ['tiktok', 'TikTok Ads'], ['pinterest', 'Pinterest Ads'], ['linkedin', 'LinkedIn Ads'], ['snapchat', 'Snapchat Ads']] as const) {
      const val = params.get(slug)
      if (val === 'connected') {
        setInputNotice(`${label} connected successfully.`)
      } else if (val) {
        const details = params.get(`${slug}_message`)
        setInputNotice(details ? `${label} connection failed: ${details}` : `${label} connection failed.`)
      }
      params.delete(slug)
      params.delete(`${slug}_message`)
    }

    const next = params.toString()
    window.history.replaceState({}, '', `${window.location.pathname}${next ? `?${next}` : ''}`)
  }, [])

  function setAdvancedCommandMode(next: boolean) {
    setShowAdvancedCommands(next)
    try {
      window.localStorage.setItem(ADVANCED_COMMANDS_STORAGE_KEY, next ? '1' : '0')
    } catch {
      // Local storage is optional, so we ignore persistence failures.
    }
  }

  function stopVoicePlayback() {
    voiceAudioRef.current?.pause()
    voiceAudioRef.current = null
    if (voiceUrlRef.current) URL.revokeObjectURL(voiceUrlRef.current)
    voiceUrlRef.current = null
    setVoicePlayingId(null)
  }

  function voiceButtonLabel(messageId: string): string {
    if (voiceLoadingId === messageId) return 'Preparing voice'
    if (voicePlayingId === messageId) return 'Stop narration'
    return 'Listen to response'
  }

  function voiceButtonIcon(messageId: string): string {
    if (voiceLoadingId === messageId) return voiceSpinner
    if (voicePlayingId === messageId) return 'pause'
    return 'volume_up'
  }

  function voiceButtonIconClass(messageId: string): string {
    return voiceLoadingId === messageId ? 'spinner' : 'material-symbols-outlined'
  }

  // Thumbs up/down on assistant outputs — optimistic, revert on failure.
  // Keyed server-side by (session, message index); re-voting updates in place.
  async function sendFeedback(messageId: string, messageIndex: number, rating: 1 | -1) {
    if (!activeSessionId) return
    const previous = feedbackByMsg[messageId]
    if (previous === rating) return
    setFeedbackByMsg(current => ({ ...current, [messageId]: rating }))
    try {
      const res = await fetch('/api/workspace/feedback', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          [CSRF_HEADER]: CSRF_VALUE,
        },
        body: JSON.stringify({ sessionId: activeSessionId, messageIndex, rating }),
      })
      if (!res.ok) throw new Error('feedback failed')
    } catch {
      setFeedbackByMsg(current => {
        const next = { ...current }
        if (previous === undefined) delete next[messageId]
        else next[messageId] = previous
        return next
      })
      setInputNotice('Could not save feedback.')
    }
  }

  async function playAssistantMessage(message: ChatMessage) {
    if (voicePlayingId === message.id) {
      stopVoicePlayback()
      return
    }

    const text = voiceTextFromMessage(message.text)
    if (!text) {
      setInputNotice('Nothing readable in this response.')
      return
    }
    if (!window.confirm('Generate ElevenLabs narration for this response?')) return

    setVoiceLoadingId(message.id)
    setInputNotice(null)
    stopVoicePlayback()

    try {
      const res = await fetch('/api/voice/narrate', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          [CSRF_HEADER]: CSRF_VALUE,
        },
        body: JSON.stringify({ confirm: true, text }),
      })
      if (!res.ok) {
        let messageText = 'Voice generation failed.'
        try {
          const payload = await res.json() as { error?: string }
          if (payload.error) messageText = payload.error
        } catch {
          // Keep the generic playback error when the response is not JSON.
        }
        throw new Error(messageText)
      }

      const blob = await res.blob()
      if (blob.size === 0) throw new Error('Voice generation returned empty audio.')

      const url = URL.createObjectURL(blob)
      const audio = new Audio(url)
      voiceUrlRef.current = url
      voiceAudioRef.current = audio
      audio.onended = () => stopVoicePlayback()
      audio.onerror = () => {
        stopVoicePlayback()
        setInputNotice('Voice playback failed.')
      }
      setVoicePlayingId(message.id)
      await audio.play()
    } catch (err) {
      stopVoicePlayback()
      setInputNotice(err instanceof Error ? err.message : 'Voice playback failed.')
    } finally {
      setVoiceLoadingId(current => current === message.id ? null : current)
    }
  }

  function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  async function readAttachment(file: File): Promise<PendingAttachment> {
    const isText = file.type.startsWith('text/') || /\.(md|txt|json|csv|ts|tsx|js|jsx|css|html|xml|yml|yaml|toml|ini)$/i.test(file.name)
    if (!isText || file.size > 600_000) {
      return { id: randomId(), name: file.name, size: file.size, isText }
    }
    const full = await file.text()
    const maxChars = 8000
    return {
      id: randomId(),
      name: file.name,
      size: file.size,
      isText: true,
      text: full.slice(0, maxChars),
      truncated: full.length > maxChars,
    }
  }

  async function onPickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? [])
    if (files.length === 0) return
    const loaded = await Promise.all(files.map(readAttachment))
    setAttachments(prev => [...prev, ...loaded].slice(0, 6))
    setInputNotice(null)
    e.target.value = ''
  }

  function removeAttachment(id: string) {
    setAttachments(prev => prev.filter(a => a.id !== id))
  }

  function seedCommand(command: SlashCommand, withExample = false) {
    const next = withExample ? command.example : `${command.code}${command.requiresInput ? ' ' : ''}`
    setInput(next)
    setSlashPanelDismissed(true)
    setInputNotice(`${command.code} armed. ${command.requiresInput ? 'Describe what you want in normal language, then send.' : 'Send now or add details.'}`)
    requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.setSelectionRange(next.length, next.length)
    })
  }

  function getAutoCommandText(command: SlashCommand): string {
    if (command.code === '/intake') return command.example
    if (command.requiresInput) return command.example
    return command.code
  }

  function runSlashCommandNow(command: SlashCommand, closePanels = false) {
    const text = getAutoCommandText(command)
    setSlashPanelDismissed(true)
    const parsed = parseSlashInput(text)
    if ('error' in parsed) {
      setInputNotice(parsed.error)
      return
    }
    if (HIGH_RISK_COMMANDS.has(command.tool)) {
      enqueueApproval(parsed.command, parsed.toolInput, parsed.argsRaw, `${parsed.command.code}${parsed.argsRaw ? ` ${parsed.argsRaw}` : ''}`, closePanels)
    } else {
      executeParsedSlashCommand(parsed.command, parsed.toolInput, parsed.argsRaw, closePanels)
    }
  }

  function executeSlashCommand(command: SlashCommand, closePanels = false) {
    const text = getAutoCommandText(command)
    const parsed = parseSlashInput(text)
    if ('error' in parsed) {
      setInputNotice(parsed.error)
      return
    }
    executeParsedSlashCommand(parsed.command, parsed.toolInput, parsed.argsRaw, closePanels)
  }

  function withAttachments(text: string): string {
    if (attachments.length === 0) return text
    const base = text.trim() || 'Use these attached files as context and help me with the request.'
    const blocks = attachments.map(a => {
      if (!a.isText || !a.text) {
        return `File: ${a.name} (${formatBytes(a.size)})\nPreview unavailable (non-text or too large).`
      }
      return `File: ${a.name} (${formatBytes(a.size)})\n\`\`\`\n${a.text}${a.truncated ? '\n... [truncated]' : ''}\n\`\`\``
    }).join('\n\n')
    return `${base}\n\n[Attached files]\n\n${blocks}`
  }

  function downloadBlob(filename: string, content: string, type: string) {
    const blob = new Blob([content], { type })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
  }

  function saveConversationMarkdown() {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const lines = ['# nxflo conversation export', '', `Exported: ${new Date().toLocaleString()}`, `Workspace: ${displayName}`, '']
    for (const msg of messages) {
      lines.push(`## ${msg.role === 'assistant' ? 'nxflo' : 'you'}`)
      lines.push(msg.text)
      lines.push('')
    }
    if (streamingText.trim()) {
      lines.push('## nxflo (in-progress)')
      lines.push(streamingText)
      lines.push('')
    }
    downloadBlob(`nxflo-chat-${stamp}.md`, lines.join('\n'), 'text/markdown;charset=utf-8')
    setMenuOpen(false)
  }

  function saveConversationJson() {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const payload = {
      exportedAt: new Date().toISOString(),
      workspace: displayName,
      messages,
      inProgress: streamingText || null,
    }
    downloadBlob(`nxflo-chat-${stamp}.json`, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8')
    setMenuOpen(false)
  }

  async function fetchGoogleConnectLinks(): Promise<{ authUrl?: string; redirectLink?: string }> {
    const returnTo = `${window.location.origin}${window.location.pathname}`
    const res = await fetch('/api/integrations/google/apps/connect', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CSRF_HEADER]: CSRF_VALUE,
      },
      body: JSON.stringify({ returnTo, apps: GOOGLE_APP_KEYS }),
    })

    if (!res.ok) {
      let message = 'Failed to create Google app connect link.'
      try {
        const payload = await res.json() as { error?: string }
        if (payload?.error) message = payload.error
      } catch {
        // Keep generic fallback message when response parsing fails.
      }
      throw new Error(message)
    }

    const payload = await res.json() as { authUrl?: string; redirectLink?: string }
    if (!payload.authUrl && !payload.redirectLink) {
      throw new Error('Google app auth link missing from response.')
    }
    return payload
  }

  async function fetchStripeLink(route: 'checkout' | 'portal'): Promise<string> {
    const returnTo = `${window.location.origin}${window.location.pathname}`
    const endpoint = route === 'checkout' ? '/api/billing/checkout' : '/api/billing/portal'
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [CSRF_HEADER]: CSRF_VALUE,
      },
      body: JSON.stringify({ returnTo }),
    })

    if (!res.ok) {
      let message = `Failed to open billing ${route === 'checkout' ? 'checkout' : 'portal'}.`
      try {
        const payload = await res.json() as { error?: string }
        if (payload?.error) message = payload.error
      } catch {
        // Keep generic fallback message when response parsing fails.
      }
      throw new Error(message)
    }

    const payload = await res.json() as { url?: string }
    if (!payload.url) {
      throw new Error(`Billing ${route === 'checkout' ? 'checkout' : 'portal'} URL missing from response.`)
    }
    return payload.url
  }

  async function connectGoogleApps() {
    setMenuOpen(false)
    try {
      const links = await fetchGoogleConnectLinks()
      const link = (links.authUrl?.trim() || links.redirectLink?.trim() || '')
      if (!link) {
        throw new Error('Google app auth link missing from response.')
      }
      window.open(link, '_blank', 'noopener,noreferrer')
      setInputNotice('Google apps auth link opened. Complete login and you will be redirected back here.')
    } catch (err) {
      setInputNotice(err instanceof Error ? err.message : 'Failed to open Google app auth link.')
    }
  }

  async function copyGoogleConnectLink() {
    setMenuOpen(false)
    try {
      const links = await fetchGoogleConnectLinks()
      const link = (links.redirectLink?.trim() || links.authUrl?.trim() || '')
      if (!link) {
        throw new Error('Google app connect link missing from response.')
      }
      await navigator.clipboard.writeText(link)
      setInputNotice('Google app connect link copied. Share it with the workspace user.')
    } catch (err) {
      setInputNotice(err instanceof Error ? err.message : 'Copy failed for Google app connect link.')
    }
  }

  async function connectGoogleCloud() {
    setMenuOpen(false)
    try {
      const returnTo = `${window.location.origin}${window.location.pathname}`
      window.open(`/api/integrations/google/cloud/connect?returnTo=${encodeURIComponent(returnTo)}`, '_blank', 'noopener,noreferrer')
      setInputNotice('Google Cloud auth opened in a new tab.')
    } catch (err) {
      setInputNotice(err instanceof Error ? err.message : 'Failed to open Google Cloud auth.')
    }
  }

  const INTEGRATIONS: Array<{ slug: string; label: string; description: string; statusEndpoint: string; connectFn?: () => void }> = [
    { slug: 'google-apps', label: 'Google Apps', description: 'Calendar, Gmail, Drive, Sheets, Docs', statusEndpoint: '/api/integrations/google/apps/status', connectFn: () => connectGoogleApps() },
    { slug: 'google-cloud', label: 'Google Cloud', description: 'Project bootstrapping, DNS zones', statusEndpoint: '/api/integrations/google/cloud/status', connectFn: () => connectGoogleCloud() },
    { slug: 'google-ads', label: 'Google Ads', description: 'Search, Display, YouTube campaigns & keywords', statusEndpoint: '/api/integrations/google-ads/status' },
    { slug: 'meta', label: 'Meta Ads', description: 'Facebook & Instagram campaigns, insights', statusEndpoint: '/api/integrations/meta/status' },
    { slug: 'tiktok', label: 'TikTok Ads', description: 'Campaign reporting & audience insights', statusEndpoint: '/api/integrations/tiktok/status' },
    { slug: 'pinterest', label: 'Pinterest Ads', description: 'Pin campaigns & analytics', statusEndpoint: '/api/integrations/pinterest/status' },
    { slug: 'linkedin', label: 'LinkedIn Ads', description: 'B2B campaign analytics', statusEndpoint: '/api/integrations/linkedin/status' },
    { slug: 'snapchat', label: 'Snapchat Ads', description: 'Snap campaign performance', statusEndpoint: '/api/integrations/snapchat/status' },
  ]

  async function openIntegrations() {
    setMenuOpen(false)
    setIntegrationsOpen(true)
    const statuses: Record<string, boolean> = {}
    await Promise.allSettled(
      INTEGRATIONS.map(async (int) => {
        try {
          const res = await fetch(int.statusEndpoint, { signal: AbortSignal.timeout(5_000) })
          if (res.ok) {
            const data = await res.json() as { connected?: boolean }
            statuses[int.slug] = data.connected === true
          }
        } catch { /* ignore */ }
      })
    )
    setIntegrationStatuses(statuses)
  }

  function connectAdPlatform(slug: string, label: string) {
    setMenuOpen(false)
    const returnTo = `${window.location.origin}${window.location.pathname}`
    window.open(`/api/integrations/${slug}/connect?returnTo=${encodeURIComponent(returnTo)}`, '_blank', 'noopener,noreferrer')
    setInputNotice(`${label} auth opened in a new tab.`)
  }

  async function startBillingCheckout() {
    setMenuOpen(false)
    try {
      const link = await fetchStripeLink('checkout')
      window.open(link, '_blank', 'noopener,noreferrer')
      setInputNotice('Billing checkout opened in a new tab.')
    } catch (err) {
      setInputNotice(err instanceof Error ? err.message : 'Failed to start billing checkout.')
    }
  }

  async function openBillingPortal() {
    setMenuOpen(false)
    try {
      const link = await fetchStripeLink('portal')
      window.open(link, '_blank', 'noopener,noreferrer')
      setInputNotice('Billing portal opened in a new tab.')
    } catch (err) {
      setInputNotice(err instanceof Error ? err.message : 'Failed to open billing portal.')
    }
  }

  function parseSlashInput(raw: string): { command: SlashCommand; toolInput: Record<string, unknown>; argsRaw: string } | { error: string } {
    const trimmed = raw.trim()
    const [rawCode] = trimmed.split(/\s+/, 1)
    const code = rawCode.startsWith('\\') ? `/${rawCode.slice(1)}` : rawCode
    const command = visibleSlashCommands.find(c => c.code === code.toLowerCase())
    if (!command) {
      return { error: `Unknown command "${rawCode}". Open Help to see available commands.` }
    }
    const argsRaw = trimmed.slice(rawCode.length).trim()
    const built = buildNaturalToolInput(command, argsRaw)
    if ('error' in built) return { error: built.error }
    return { command, toolInput: built.toolInput, argsRaw }
  }

  function buildCommandEnvelope(command: SlashCommand, toolInput: Record<string, unknown>, display: string, approvalId?: string): string {
    const payload = {
      tool: command.tool,
      input: toolInput,
      display,
      ...(approvalId ? { approvalId } : {}),
    }
    return `${DIRECT_TOOL_PREFIX}${JSON.stringify(payload)}`
  }

  async function createToolApproval(command: SlashCommand, toolInput: Record<string, unknown>, display: string): Promise<string | null> {
    const res = await fetch('/api/tool-approvals', {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        [CSRF_HEADER]: CSRF_VALUE,
      },
      body: JSON.stringify({ tool: command.tool, input: toolInput, display }),
    })
    let payload: { approvalId?: string; required?: boolean; error?: string } = {}
    try {
      payload = await res.json() as typeof payload
    } catch {
      payload = {}
    }
    if (!res.ok) {
      throw new Error(payload.error || `Could not prepare approval for ${command.code}.`)
    }
    if (payload.required === false) return null
    if (!payload.approvalId) throw new Error(`Approval token missing for ${command.code}.`)
    return payload.approvalId
  }

  function closeCommandPanels() {
    setHelpOpen(false)
    setMenuOpen(false)
  }

  async function enqueueApproval(command: SlashCommand, toolInput: Record<string, unknown>, argsRaw: string, display: string, closePanels = false) {
    setInputNotice(`Preparing approval for ${command.code}...`)
    let approvalId: string | null
    try {
      approvalId = await createToolApproval(command, toolInput, display)
    } catch (err) {
      setInputNotice(err instanceof Error ? err.message : `Could not prepare approval for ${command.code}.`)
      return
    }
    if (!approvalId) {
      executeParsedSlashCommand(command, toolInput, argsRaw, closePanels)
      return
    }
    const request: ApprovalRequest = {
      id: randomId(),
      approvalId,
      command,
      toolInput,
      display,
      argsRaw,
      createdAt: Date.now(),
    }
    setApprovalRequests(prev => [request, ...prev].slice(0, 30))
    setApprovalInboxOpen(true)
    setInputNotice(`${command.code} queued for approval.`)
    if (closePanels) closeCommandPanels()
  }

  function executeParsedSlashCommand(command: SlashCommand, toolInput: Record<string, unknown>, argsRaw: string, closePanels = false, approvalId?: string) {
    const display = `${command.code}${argsRaw ? ` ${argsRaw}` : ''}`
    const outbound = buildCommandEnvelope(command, toolInput, display, approvalId)
    setInputNotice(`Running ${command.code}...`)
    if (closePanels) closeCommandPanels()
    setInput('')
    setAttachments([])
    onSend({ wireText: outbound, displayText: display })
  }

  function approveRequest(request: ApprovalRequest) {
    setApprovalRequests(prev => prev.filter(item => item.id !== request.id))
    if (approvalRequests.length <= 1) setApprovalInboxOpen(false)
    executeParsedSlashCommand(request.command, request.toolInput, request.argsRaw, true, request.approvalId)
  }

  function rejectRequest(request: ApprovalRequest) {
    setApprovalRequests(prev => prev.filter(item => item.id !== request.id))
    setInputNotice(`${request.command.code} rejected.`)
  }

  function submit(rawText?: string) {
    const text = (rawText ?? input).trim()
    if ((text.length === 0 && attachments.length === 0) || isStreaming) return
    let outbound = text
    let displayBase = text || 'Uploaded files for context.'
    let slashMode = false

    if (text.startsWith('/') || text.startsWith('\\')) {
      const parsed = parseSlashInput(text)
      if ('error' in parsed) {
        setInputNotice(parsed.error)
        return
      }
      displayBase = `${parsed.command.code}${parsed.argsRaw ? ` ${parsed.argsRaw}` : ''}`
      if (HIGH_RISK_COMMANDS.has(parsed.command.tool)) {
        void enqueueApproval(parsed.command, parsed.toolInput, parsed.argsRaw, displayBase)
        if (!rawText) setInput('')
        setAttachments([])
        return
      }
      outbound = buildCommandEnvelope(parsed.command, parsed.toolInput, displayBase)
      slashMode = true
    }

    if (slashMode && attachments.length > 0) {
      setInputNotice('Mission commands run direct tools and ignore attachments. Add the needed details in the command text.')
    }

    const outboundWithAttachments = slashMode ? outbound : withAttachments(outbound)
    const names = attachments.map(a => a.name).join(', ')
    const display = !slashMode && attachments.length > 0 ? `${displayBase}\n\nAttachments: ${names}` : displayBase

    if (text.length > 0) setHistory(prev => [...prev, text])
    setHistIdx(-1)
    if (!rawText) {
      setInputNotice(null)
      setInput('')
    } else {
      setInput('')
    }
    setAttachments([])
    onSend({ wireText: outboundWithAttachments, displayText: display })
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    const paletteOpen = commandMode && !slashPanelDismissed && visibleSlashMatches.length > 0
    // Arrow keys drive the slash palette when it's open (command mode means
    // input starts with '/', so history nav never collides here).
    if (paletteOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      setActiveSlashIndex(idx => {
        const n = visibleSlashMatches.length
        if (e.key === 'ArrowDown') return (idx + 1) % n
        return (idx - 1 + n) % n
      })
      return
    }
    if (e.key === 'Tab' && commandMode) {
      if (visibleSlashMatches.length > 0) {
        e.preventDefault()
        seedCommand(activeSlashCommand ?? visibleSlashMatches[0])
      }
      return
    }
    // Enter on an open palette seeds the highlighted command (fills the input
    // with its template) rather than sending the bare "/code" as a message.
    if (e.key === 'Enter' && !e.shiftKey && paletteOpen && activeSlashCommand) {
      e.preventDefault()
      seedCommand(activeSlashCommand)
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); return }
    if (e.key === 'ArrowUp' && input === '' && history.length > 0) {
      const idx = Math.min(histIdx + 1, history.length - 1)
      setHistIdx(idx)
      setInput(history[history.length - 1 - idx] ?? '')
      return
    }
    if (e.key === 'ArrowDown' && histIdx >= 0) {
      const idx = histIdx - 1
      setHistIdx(idx)
      setInput(idx < 0 ? '' : history[history.length - 1 - idx] ?? '')
    }
  }

  const empty = messages.length === 0 && !streamingText && !isWaiting
  const showSlashPanel = commandMode && !slashPanelDismissed
  const runningStatusChip = statusLabel ? (
    <span className="status-chip status-chip-active">
      <span className="spinner">{spinner}</span>
      Running <code>{statusLabel}</code>…
    </span>
  ) : null
  const waitingStatusChip = !statusLabel && isWaiting && !streamingText ? (
    <span className="status-chip">
      <span className="spinner">{spinner}</span>
      Thinking…
    </span>
  ) : null

  return (
    <>
      <div className="main-header">
        <div className="header-left">
          <div className="header-plus-wrap" ref={menuRef}>
            <button className="icon-btn plus-btn" onClick={() => setMenuOpen(v => !v)} aria-label="Open actions">+</button>
            {menuOpen && (
              <div className="plus-menu">
                <button className="plus-menu-item" onClick={() => { onNewChat(); setMenuOpen(false) }}>New Chat</button>
                <button className="plus-menu-item" onClick={saveConversationMarkdown}>Save Chat (Markdown)</button>
                <button className="plus-menu-item" onClick={saveConversationJson}>Export Chat Data</button>
                <button className="plus-menu-item" onClick={() => { fileInputRef.current?.click(); setMenuOpen(false) }}>Upload File</button>
                <button className="plus-menu-item" onClick={() => { setMenuOpen(false); onOpenDashboard() }}>Open Dashboard</button>
                <button className="plus-menu-item" onClick={() => { setMenuOpen(false); setApprovalInboxOpen(true) }}>
                  Approvals{approvalRequests.length > 0 ? ` (${approvalRequests.length})` : ''}
                </button>
                <button className="plus-menu-item" onClick={openIntegrations}>Integrations</button>
                <button className="plus-menu-item" onClick={copyGoogleConnectLink}>Copy Google Connect Link</button>
                {billingEnabled ? (
                  <>
                    <button className="plus-menu-item" onClick={startBillingCheckout}>Start Billing</button>
                    <button className="plus-menu-item" onClick={openBillingPortal}>Manage Billing</button>
                  </>
                ) : (
                  <button className="plus-menu-item" onClick={() => { setMenuOpen(false); setInputNotice('Stripe billing is not configured for this environment yet.') }}>Billing Unavailable</button>
                )}
                <button className="plus-menu-item" onClick={() => { setHelpOpen(true); setMenuOpen(false) }}>Help</button>
              </div>
            )}
          </div>
          <span className="client-name"><BrandName value={displayName} /></span>
          <span className="header-hint">Chat</span>
          {billingStatus && <span className="header-hint">billing: {billingStatus}</span>}
        </div>
        <div className="header-actions">
          <button className="btn btn-subtle" onClick={onOpenDashboard}>Dashboard</button>
          {billingEnabled && (
            <button className="btn btn-subtle" onClick={openBillingPortal}>Billing</button>
          )}
          <button className="btn btn-subtle" onClick={() => setFunctionsOpen(true)}>Functions</button>
          <button className="btn btn-subtle" onClick={() => setHelpOpen(true)}>Help</button>
          {isStreaming && canInterrupt && (
            <button className="btn btn-danger" onClick={onInterrupt}>stop</button>
          )}
        </div>
      </div>

      <div className="chat-area">
        <div className="conversation">
          {empty && (
            <div className="chat-empty-new">
              <div className="chat-empty-tagline">What are we building today?</div>
              <div className="chat-empty-prompts">
                {[
                  { label: 'Content calendar', prompt: 'Generate a 2-week Instagram content calendar with 4 posts per week, focused on our primary service.' },
                  { label: 'Ad copy audit', prompt: 'Analyze our recent ad copy and suggest improvements for CTR and conversion.' },
                  { label: 'Campaign brief', prompt: 'Build a full campaign brief for a Q2 launch targeting mid-market marketing ops leaders.' },
                  { label: 'Integration status', prompt: 'Show me which integrations are connected and what data is flowing through each one.' },
                ].map(p => (
                  <button
                    key={p.label}
                    onClick={() => setInput(p.prompt)}
                    className="chat-empty-card"
                  >
                    <span className="chat-empty-card-label">{p.label}</span>
                    <span className="chat-empty-card-prompt">{p.prompt}</span>
                  </button>
                ))}
              </div>
              <div className="chat-empty-hint">
                Type <code>/</code> to access {SLASH_COMMANDS.length} mission commands — campaign briefs, ad copy, Gmail, Calendar, and more.
              </div>
            </div>
          )}

          {messages.map((msg, messageIndex) => (
            <div key={msg.id} className={`message-row ${msg.role}`}>
              {msg.role === 'assistant'
                ? (
                    <div className="assistant-response">
                      <div className="assistant-toolbar">
                        <button
                          type="button"
                          className={`message-voice-btn${voicePlayingId === msg.id ? ' active' : ''}`}
                          disabled={voiceLoadingId !== null}
                          onClick={() => void playAssistantMessage(msg)}
                          aria-label={voiceButtonLabel(msg.id)}
                          title={voiceButtonLabel(msg.id)}
                        >
                          <span className={voiceButtonIconClass(msg.id)} aria-hidden="true">{voiceButtonIcon(msg.id)}</span>
                        </button>
                        {feedbackEnabled && (
                          <>
                            <button
                              type="button"
                              className={`message-voice-btn${feedbackByMsg[msg.id] === 1 ? ' active' : ''}`}
                              onClick={() => void sendFeedback(msg.id, messageIndex, 1)}
                              aria-label="Good response"
                              title="Good response"
                            >
                              <span className="material-symbols-outlined" aria-hidden="true">thumb_up</span>
                            </button>
                            <button
                              type="button"
                              className={`message-voice-btn${feedbackByMsg[msg.id] === -1 ? ' active' : ''}`}
                              onClick={() => void sendFeedback(msg.id, messageIndex, -1)}
                              aria-label="Poor response"
                              title="Poor response"
                            >
                              <span className="material-symbols-outlined" aria-hidden="true">thumb_down</span>
                            </button>
                          </>
                        )}
                      </div>
                      <div className="message-body assistant-body">
                        <Markdown>{stripActionCardLinks(msg.text)}</Markdown>
                        <ActionCards text={msg.text} />
                      </div>
                    </div>
                  )
                : <div className="message-body user-body">{msg.text}</div>
              }
            </div>
          ))}

          {streamingText && (
            <div className="message-row assistant">
              <div className="message-body assistant-body">
                <Markdown>{`${stripActionCardLinks(streamingText)} ▊`}</Markdown>
                <ActionCards text={streamingText} />
              </div>
            </div>
          )}

          <div ref={bottomRef} />
        </div>
      </div>

      <div className="status-bar">
        {runningStatusChip}
        {waitingStatusChip}
        {approvalRequests.length > 0 && (
          <button className="approval-status-chip" type="button" onClick={() => setApprovalInboxOpen(true)}>
            {approvalRequests.length} approval{approvalRequests.length === 1 ? '' : 's'} waiting
          </button>
        )}
        {lastCost != null && lastCost > 0 && (
          <span className="cost-line">${lastCost.toFixed(4)}</span>
        )}
      </div>

      <div className="input-area">
        <div className="composer-shell">
          {attachments.length > 0 && (
            <div className="attachments-row">
              {attachments.map(a => (
                <div key={a.id} className="attachment-chip">
                  <span className="attachment-name">{a.name}</span>
                  <span className="attachment-size">{formatBytes(a.size)}</span>
                  <button className="attachment-remove" onClick={() => removeAttachment(a.id)} aria-label={`Remove ${a.name}`}>×</button>
                </div>
              ))}
            </div>
          )}
          <div className="input-row">
            <button className="icon-btn composer-plus" onClick={() => fileInputRef.current?.click()} aria-label="Attach files">+</button>
            <textarea
              className="input-box"
              ref={inputRef}
              placeholder={isStreaming ? 'Generating response…' : 'Message your workspace'}
              value={input}
              disabled={isStreaming}
              onChange={e => {
                setInput(e.target.value)
                setSlashPanelDismissed(false)
                if (inputNotice) setInputNotice(null)
              }}
              onKeyDown={onKeyDown}
              rows={1}
              style={{ height: Math.min(Math.max(44, input.split('\n').length * 21), 160) }}
            />
            <button className="send-btn" disabled={isStreaming || (input.trim().length === 0 && attachments.length === 0)} onClick={() => submit()} aria-label="Send message">↑</button>
          </div>
          {showSlashPanel && (
            <div className="slash-panel">
              {calendarQuickCommands.length > 0 && (
                <div className="slash-calendar-shortcuts" aria-label="Calendar shortcuts">
                  {calendarQuickCommands.map(cmd => (
                    <button
                      key={cmd.code}
                      type="button"
                      className="slash-calendar-chip"
                      onClick={() => seedCommand(cmd)}
                    >
                      {cmd.code.replace('/op-', '').replace('gcal-', 'calendar-')}
                    </button>
                  ))}
                </div>
              )}
              {slashMatches.length === 0 && (
                <div className="slash-empty">No matching mission command. Open Help to view all slash commands.</div>
              )}
                  {visibleSlashMatches.length > 0 && (
                    <div className="slash-list">
                      {visibleSlashMatches.map((cmd, idx) => (
                    <div
                      key={cmd.code}
                      className={`slash-item${idx === activeSlashIndex ? ' active' : ''}`}
                      onClick={() => seedCommand(cmd)}
                      onMouseEnter={() => setActiveSlashIndex(idx)}
                    >
                      <button className="slash-item-fill" type="button" onClick={(e) => { e.stopPropagation(); seedCommand(cmd) }}>
                        <span className="slash-code">{cmd.code}</span>
                        <span className="slash-label">{cmd.label}</span>
                        <span className="slash-tool">{cmd.requiresInput ? 'add details' : 'ready'}</span>
                      </button>
                      <button className="slash-item-run" type="button" onClick={(e) => { e.stopPropagation(); runSlashCommandNow(cmd) }}>Run</button>
                    </div>
                  ))}
                </div>
              )}
              {activeSlashCommand && (
                <div className="slash-active-desc">
                  <span className="desc-label">{activeSlashCommand.requiresInput ? 'Needs details' : 'Ready to run'} · {activeSlashCommand.tool}</span>
                  <span className="desc-text">{activeSlashCommand.label}</span>
                  <span className="desc-example">{activeSlashCommand.example}</span>
                </div>
              )}
              <div className="slash-hint">↑↓ to browse · Tab or Enter to insert · <code>/</code> and <code>\</code> both work</div>
            </div>
          )}
          {inputNotice && <div className="input-notice">{inputNotice}</div>}
          <input ref={fileInputRef} type="file" multiple onChange={onPickFiles} style={{ display: 'none' }} />
          <div className="composer-footer">
            <span>Enter to send, Shift+Enter for new line, + to attach files</span>
            <span className="version-label">{APP_VERSION}</span>
          </div>
        </div>
      </div>

      {integrationsOpen && (
        <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setIntegrationsOpen(false) }}>
          <div className="modal-card chat-modal">
            <div className="modal-header">
              <h2>Integrations</h2>
              <button className="btn btn-subtle" onClick={() => setIntegrationsOpen(false)}>Close</button>
            </div>
            <div className="integrations-grid">
              {INTEGRATIONS.map((int) => {
                const connected = integrationStatuses[int.slug] === true
                const pending = !(int.slug in integrationStatuses)
                let actionLabel = 'Connect'
                if (pending) {
                  actionLabel = '...'
                } else if (connected) {
                  actionLabel = 'Reconnect'
                }
                return (
                  <div key={int.slug} className={`integration-card ${connected ? 'connected' : ''}`}>
                    <div className="integration-info">
                      <div className="integration-name">
                        {connected && <span className="integration-dot" />}
                        {int.label}
                      </div>
                      <div className="integration-desc">{int.description}</div>
                    </div>
                    <button
                      className={`btn ${connected ? 'btn-subtle' : 'btn-accent'}`}
                      onClick={() => {
                        setIntegrationsOpen(false)
                        if (int.connectFn) {
                          int.connectFn()
                        } else {
                          connectAdPlatform(int.slug, int.label)
                        }
                      }}
                    >
                      {actionLabel}
                    </button>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {helpOpen && (
        <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setHelpOpen(false) }}>
          <div className="modal-card chat-modal">
            <div className="modal-header">
              <span>Help</span>
              <button className="modal-close" onClick={() => setHelpOpen(false)}>×</button>
            </div>
            <div className="chat-modal-body">
              <p><strong>Core actions</strong></p>
              <p>Use the top-left <code>+</code> to start chats, save files, and upload attachments.</p>
              <p>Use <code>+ → Connect Google Apps</code> once per workspace to enable Calendar, Gmail, Drive, Ads, and related Google workflows.</p>
              <p>Use <code>+ → Copy Google Connect Link</code> to send a one-click OAuth redirect link to a workspace user.</p>
              <p>Use <code>+ → Start Billing</code> to launch Stripe checkout for this workspace.</p>
              <p>Use <code>+ → Manage Billing</code> to open the Stripe customer portal.</p>
              <p><strong>Shortcuts</strong></p>
              <p><code>Cmd/Ctrl + K</code> focus input, <code>Enter</code> send, <code>Shift+Enter</code> newline, <code>↑↓</code> browse commands, <code>Tab</code> insert, <code>Esc</code> close panels.</p>
              <p><strong>Commands &amp; skills</strong></p>
              <p>Type <code>/</code> in the message box to browse and run everything this workspace can do — each command shows what it does and an example. Open <em>Functions</em> for the full plain-English list of capabilities.</p>
              <label className="command-toggle">
                <input
                  type="checkbox"
                  checked={showAdvancedCommands}
                  onChange={(e) => setAdvancedCommandMode(e.target.checked)}
                />
                Show advanced ops commands (DNS, deploy tracking) in the <code>/</code> palette
              </label>
            </div>
          </div>
        </div>
      )}

      {functionsOpen && (
        <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setFunctionsOpen(false) }}>
          <div className="modal-card chat-modal">
            <div className="modal-header">
              <span>Functions</span>
              <button className="modal-close" onClick={() => setFunctionsOpen(false)}>×</button>
            </div>
            <div className="chat-modal-body">
              <p><strong>What this workspace can do</strong></p>
              <p>Ask in plain English, or type <code>/</code> in the message box to run any of these directly.</p>
              {skillCommands.length > 0 ? (
                <div className="capability-list">
                  {skillCommands.map(cap => (
                    <button
                      key={cap.code}
                      type="button"
                      className="capability-row"
                      onClick={() => { seedCommand(cap, true); setFunctionsOpen(false) }}
                    >
                      <span className="capability-name">{cap.code.replace(/^\//, '')}</span>
                      <span className="capability-desc">{cap.label}</span>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="capability-empty">Capabilities load with your workspace. If this stays empty, reconnect and try again.</p>
              )}
              <p><strong>Recent activity</strong></p>
              {activity.length === 0 && <p className="capability-empty">Nothing yet this conversation.</p>}
              {activity.length > 0 && (
                <div className="activity-list">
                  {activity.map(item => (
                    <div key={item.id} className="activity-row">
                      <span className={`activity-kind ${item.kind}`}>{item.kind}</span>
                      <span className="activity-label">{item.label}</span>
                      <span className={`activity-state ${item.status}`}>{item.status}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {approvalInboxOpen && (
        <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) setApprovalInboxOpen(false) }}>
          <div className="modal-card chat-modal approval-modal">
            <div className="modal-header">
              <span>Approval Inbox</span>
              <button className="modal-close" onClick={() => setApprovalInboxOpen(false)}>×</button>
            </div>
            <div className="approval-intro">
              Risky actions wait here before they touch email, calendar, sheets, campaigns, or external systems.
            </div>
            <div className="approval-list">
              {approvalRequests.length === 0 ? (
                <div className="approval-empty">
                  No approvals waiting.
                </div>
              ) : approvalRequests.map(request => (
                <div key={request.id} className="approval-card">
                  <div className="approval-card-head">
                    <div>
                      <div className="approval-command">{request.command.code}</div>
                      <div className="approval-label">{request.command.label}</div>
                    </div>
                    <span className="approval-tool">Needs approval</span>
                  </div>
                  <div className="approval-payload">{request.display}</div>
                  <div className="approval-meta">
                    Queued {new Date(request.createdAt).toLocaleTimeString()}
                  </div>
                  <div className="approval-actions">
                    <button className="btn btn-subtle" onClick={() => rejectRequest(request)}>Reject</button>
                    <button className="btn btn-accent" onClick={() => approveRequest(request)}>Approve & Run</button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
