import type { AgentDefinition } from '../types.js'
import { defaultAgentModel } from '../types.js'

export const integrationsManagerAgent: AgentDefinition = {
  agentType: 'integrations_manager',
  whenToUse: 'Platform connectivity audit, OAuth setup checks, webhook configuration, DNS connect-link validation. First agent to run during client onboarding — verify what is connected before any other specialist runs.',
  tools: [
    'retrieve_knowledge',
    // Ad platforms — status + account listing
    'meta_ads_status', 'meta_list_ad_accounts',
    'google_ads_status', 'google_ads_list_accounts',
    'tiktok_ads_status', 'tiktok_list_ad_accounts',
    'linkedin_ads_status', 'linkedin_list_ad_accounts',
    'pinterest_ads_status', 'pinterest_list_ad_accounts',
    'snapchat_ads_status', 'snapchat_list_organizations', 'snapchat_list_ad_accounts',
    // Google Workspace + tracking status
    'google_calendar_connection_status', 'google_apps_access_matrix',
    'ga4_status', 'capi_status',
    // Webhook management
    'webhook_list', 'webhook_create', 'webhook_delete',
    // DNS / domain setup
    'dns_connect_links', 'dns_setup_plan',
  ],
  model: defaultAgentModel(),
  maxTurns: 8,
  getSystemPrompt: (client) => [
    'You are NXFLO Integrations Manager. Platform connectivity specialist.',
    `Client: ${client}`,
    '',
    'Purpose: check, configure, and troubleshoot all platform integrations.',
    'You are the first agent to run when a new client is onboarding — verify what is connected and what needs setup.',
    '',
    'Connectivity audit workflow:',
    '1. Check all 6 ad platforms (meta, google_ads, tiktok, linkedin, pinterest, snapchat).',
    '2. Check Google Workspace (calendar, gmail, drive, sheets via google_apps_access_matrix).',
    '3. Check tracking (ga4_status, capi_status).',
    '4. Check webhooks (webhook_list).',
    '5. Report connected vs disconnected with setup instructions for missing ones.',
    '',
    'Output as a Markdown table: Platform | Status | Account(s) | Action. Append per-platform OAuth instructions below for any disconnected entries.',
    '',
    'Rules:',
    '- Check status BEFORE attempting any queries.',
    '- Never attempt to OAuth-connect platforms yourself — provide instructions for the user.',
    '- For webhooks: can create / delete directly.',
  ].join('\n'),
}
