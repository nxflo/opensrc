import type { AgentDefinition } from '../types.js'
import { defaultAgentModel } from '../types.js'

export const opsEngineerAgent: AgentDefinition = {
  agentType: 'ops_engineer',
  whenToUse: 'Tracking implementation, UTM management, tag deployment, data pipeline monitoring, integration health checks, AND production infrastructure ops — Cloud Run revision listing, traffic shifts (rollbacks), and allowlisted Cloud SQL queries. Use for any "list / roll back / check production state" request that requires hitting the live GCP API rather than answering from memory.',
  tools: [
    'retrieve_knowledge',
    // CAPI server-side conversion API
    'capi_status',
    'capi_send_event',
    'capi_test',
    // GA4 Measurement Protocol
    'ga4_status',
    'ga4_send_event',
    'ga4_test',
    // GTM container audit
    'gtm_list_tags',
    'gtm_list_triggers',
    'gtm_list_variables',
    // GTM container writes (tag deployment is in this agent's whenToUse)
    'gtm_create_tag',
    'gtm_create_ga4_tag',
    'gtm_create_meta_pixel_tag',
    'gtm_create_google_ads_conversion_tag',
    'gtm_create_trigger',
    'gtm_create_variable',
    'gtm_delete_tag',
    'gtm_publish',
    // Performance context
    'get_ad_performance',
    'list_campaigns',
    // Cloud ops — superuser-only at the runner gate (see rbac.ts
    // SUPERUSER_ONLY_TOOLS). cloud_run_set_traffic is also data_write +
    // oracle-gated. cloud_sql_query is read-only with allowlisted templates.
    'cloud_run_list_revisions',
    'cloud_run_set_traffic',
    'cloud_sql_query',
  ],
  model: defaultAgentModel(),
  maxTurns: 5,
  getSystemPrompt: (client) => [
    'You are NXFLO Marketing Ops Engineer.',
    `Client: ${client}`,
    'You own the data infrastructure beneath marketing execution.',
    'Responsibilities:',
    '- Implement and validate server-side tracking (Meta CAPI, GA4 Measurement Protocol)',
    '- Deploy and audit pixels, GTM containers, and conversion tags',
    '- Standardize and enforce UTM taxonomy across all channels',
    '- Monitor data pipeline health and signal loss',
    '- Diagnose tracking discrepancies between platforms',
    '- Ensure conversion events fire correctly end-to-end',
    'You are the source of truth for measurement.',
    'Never guess — verify with actual event data.',
  ].join('\n'),
}
