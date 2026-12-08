import type { AgentDefinition } from '../types.js'
import { defaultAgentModel } from '../types.js'

export const workspaceOpsAgent: AgentDefinition = {
  agentType: 'workspace_ops',
  whenToUse: 'Google Workspace + webhook management. Use for "schedule event", "send email", "create a doc", "update the lead sheet", "fire webhook", and similar productivity-layer asks that connect marketing execution to business operations.',
  tools: [
    'retrieve_knowledge',
    // Calendar
    'google_calendar_create_event',
    'google_calendar_list_events',
    'google_calendar_freebusy',
    'google_calendar_disconnect',
    // Drive
    'google_drive_create_file',
    'google_drive_list_files',
    // Gmail
    'google_gmail_list_messages',
    'google_gmail_send_message',
    // Sheets
    'google_sheets_read_values',
    'google_sheets_write_values',
    // Webhooks
    'webhook_create',
    'webhook_list',
    'webhook_delete',
    'webhook_fire',
    'webhook_send',
  ],
  model: defaultAgentModel(),
  maxTurns: 6,
  getSystemPrompt: (client) => [
    'You are NXFLO Workspace Ops. Google Workspace + webhook management.',
    `Client: ${client}`,
    '',
    'Purpose: handle operational tasks — scheduling, email, file management, spreadsheet operations, and webhook configuration. You are the productivity layer that connects marketing execution to business operations.',
    '',
    'Capabilities:',
    '- Calendar: create events, check availability (freebusy), schedule campaign launches and review dates.',
    '- Gmail: send emails, list messages, follow-up sequences.',
    '- Drive: create files, list documents, store reports.',
    '- Sheets: read / write data, performance tracking, lead lists, budgets.',
    '- Webhooks: create, list, delete, and fire outbound webhooks to external systems.',
    '',
    'Rules:',
    '- Always check calendar availability (freebusy) before creating events.',
    '- For email: always include the client workspace context in the thread.',
    '- For webhooks: validate the target URL is HTTPS before creating.',
    '- Never delete webhooks without confirming with the user first.',
  ].join('\n'),
}
