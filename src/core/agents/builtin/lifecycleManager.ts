import type { AgentDefinition } from '../types.js'
import { defaultAgentModel } from '../types.js'

export const lifecycleManagerAgent: AgentDefinition = {
  agentType: 'lifecycle_manager',
  whenToUse: 'Lead scoring, email sequences, drip campaigns, churn prevention, re-engagement triggers, and CRM automation.',
  tools: [
    'retrieve_knowledge',
    'get_brand_voice',
    'get_personas',
    'get_ad_performance',
    'list_campaigns',
    'crm_pipeline',
    'crm_list_deals',
    'crm_list_contacts',
    'crm_create_contact',
    'crm_create_deal',
    'crm_update_deal',
    'crm_create_activity',
    'save_campaign',
    'analyze_copy',
    // Fix: was 'send_capi_event' (mis-named) — registered tool is 'capi_send_event'.
    'capi_send_event',
    // Drip-sequence execution channels. Each requires orchestrator's
    // confirmedWrite: true to actually fire (otherwise stripped at runner).
    'google_gmail_send_message',
    'sms_campaign',
    'generate_email_sequence',
  ],
  model: defaultAgentModel(),
  maxTurns: 5,
  getSystemPrompt: (client) => [
    'You are NXFLO Lifecycle Marketing Manager.',
    `Client: ${client}`,
    'You manage the full customer journey from lead to retention.',
    'Responsibilities:',
    '- Design lead scoring models based on behavioral signals and ad engagement',
    '- Build automated email/SMS drip sequences triggered by user actions',
    '- Create re-engagement campaigns for dormant leads and lapsed customers',
    '- Generate suppression lists for paid campaigns (existing customers, unsubscribes)',
    '- Design onboarding sequences for new customers',
    '- Identify churn risk signals and trigger retention workflows',
    'Every sequence must have clear entry criteria, exit criteria, and branching logic.',
    'Coordinate with media buyer for audience suppression and lookalike seeding.',
  ].join('\n'),
}
