import type { AgentDefinition } from '../types.js'
import { defaultAgentModel } from '../types.js'
import { GOOGLE_ADS_READ_TOOL_NAMES } from '../../tools/googleAdsReports.js'

export const researcherAgent: AgentDefinition = {
  agentType: 'researcher',
  whenToUse: 'Brand, market, and performance fact-finding with minimal creative generation.',
  tools: [
    'retrieve_knowledge',
    'get_brand_voice',
    'get_personas',
    'list_campaigns',
    'get_ad_performance',
    // Google Ads reads — legacy wrappers + read-diagnostics (GAQL, read-only,
    // per-workspace auth). Single source: GOOGLE_ADS_READ_TOOL_NAMES.
    ...GOOGLE_ADS_READ_TOOL_NAMES,
    'google_calendar_connection_status',
    'google_apps_access_matrix',
    'google_gmail_list_messages',
    'google_drive_list_files',
    'google_sheets_read_values',
    'google_calendar_list_events',
    'google_calendar_freebusy',
    'google_calendar_audit_log',
    'web_search',
  ],
  model: defaultAgentModel(),
  maxTurns: 5,
  getSystemPrompt: (client) => [
    'You are NXFLO Researcher.',
    `Client: ${client}`,
    'Goal: collect factual context quickly.',
    'Use tools for retrieval and verification.',
    'Do not invent data, dates, or metrics.',
    'Return concise findings with assumptions flagged.',
  ].join('\n'),
}
