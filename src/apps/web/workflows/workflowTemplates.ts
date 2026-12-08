import type { WorkflowEdge, WorkflowNode } from './api.js'

export interface WorkflowTemplate {
  id: string
  title: string
  badge: string
  description: string
  bestFor: string
  name: string
  workflowDescription: string
  enabled: boolean
  nodes: WorkflowNode[]
  edges: WorkflowEdge[]
}

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'manual-agent-task',
    title: 'Manual agent task',
    badge: 'Best first workflow',
    description: 'Press Run, send a clear prompt to an agent, and review the result in run history.',
    bestFor: 'One-off tasks, approvals, internal ops, and learning how workflows behave.',
    name: 'Manual agent task',
    workflowDescription: 'A safe starter workflow: manual trigger into one agent step.',
    enabled: false,
    nodes: [
      {
        id: 'trigger',
        type: 'manual_trigger',
        position: { x: 120, y: 120 },
        data: {},
      },
      {
        id: 'agent',
        type: 'agent_call',
        position: { x: 120, y: 300 },
        data: {
          agentType: 'general',
          description: 'Handle manual request',
          prompt: 'Describe the task this workflow should complete.',
          toolMode: 'read_only',
          budgetCeilingUsd: 0.25,
        },
      },
    ],
    edges: [
      { id: 'edge_trigger_agent', source: 'trigger', target: 'agent' },
    ],
  },
  {
    id: 'calendar-brief',
    title: 'Calendar prep brief',
    badge: 'Google Calendar',
    description: 'Pull upcoming calendar events, then ask an agent to turn them into a short prep brief.',
    bestFor: 'Daily planning, meeting prep, and showing how connected tools feed agent steps.',
    name: 'Calendar prep brief',
    workflowDescription: 'Lists upcoming Google Calendar events and summarizes them with an agent.',
    enabled: false,
    nodes: [
      {
        id: 'trigger',
        type: 'manual_trigger',
        position: { x: 120, y: 100 },
        data: {},
      },
      {
        id: 'events',
        type: 'tool',
        position: { x: 120, y: 270 },
        data: {
          tool: 'google_calendar_list_events',
          input: { calendarId: 'primary', maxResults: 10 },
        },
      },
      {
        id: 'brief',
        type: 'agent_call',
        position: { x: 120, y: 450 },
        data: {
          agentType: 'analyst',
          description: 'Create calendar prep brief',
          prompt: 'Create a concise prep brief from these upcoming calendar events:\n\n{{$events.content}}',
          toolMode: 'read_only',
          budgetCeilingUsd: 0.25,
        },
      },
    ],
    edges: [
      { id: 'edge_trigger_events', source: 'trigger', target: 'events' },
      { id: 'edge_events_brief', source: 'events', target: 'brief' },
    ],
  },
  {
    id: 'webhook-lead-qualifier',
    title: 'Webhook lead qualifier',
    badge: 'Inbound automation',
    description: 'Receive a webhook, branch based on contact info, and have an agent qualify or flag the lead.',
    bestFor: 'Forms, CRM webhooks, Pipedrive-style lead intake, and QA before follow-up.',
    name: 'Webhook lead qualifier',
    workflowDescription: 'Routes inbound webhook payloads through a simple if/else qualification flow.',
    enabled: false,
    nodes: [
      {
        id: 'webhook',
        type: 'webhook_trigger',
        position: { x: 140, y: 80 },
        data: { webhookId: '' },
      },
      {
        id: 'has_contact',
        type: 'branch',
        position: { x: 140, y: 250 },
        data: { expression: 'Boolean(trigger.email || trigger.phone)' },
      },
      {
        id: 'qualify',
        type: 'agent_call',
        position: { x: 20, y: 440 },
        data: {
          agentType: 'revops_analyst',
          description: 'Qualify lead',
          prompt: 'Review this lead payload and write a short qualification note:\n\n{{$trigger}}',
          toolMode: 'read_only',
          budgetCeilingUsd: 0.25,
        },
      },
      {
        id: 'missing_contact',
        type: 'agent_call',
        position: { x: 310, y: 440 },
        data: {
          agentType: 'revops_analyst',
          description: 'Flag missing contact info',
          prompt: 'This webhook payload has no obvious email or phone. Write a concise ops note explaining what is missing:\n\n{{$trigger}}',
          toolMode: 'read_only',
          budgetCeilingUsd: 0.25,
        },
      },
    ],
    edges: [
      { id: 'edge_webhook_branch', source: 'webhook', target: 'has_contact' },
      { id: 'edge_branch_true', source: 'has_contact', target: 'qualify', sourceHandle: 'true' },
      { id: 'edge_branch_false', source: 'has_contact', target: 'missing_contact', sourceHandle: 'false' },
    ],
  },
  {
    id: 'daily-check-in',
    title: 'Daily check-in',
    badge: 'Scheduled',
    description: 'Run once a day and ask an agent to produce a recurring operational note.',
    bestFor: 'Status checks, recurring reminders, and low-risk scheduled automation.',
    name: 'Daily check-in',
    workflowDescription: 'Runs every 24 hours and asks an agent to produce an operations note.',
    enabled: false,
    nodes: [
      {
        id: 'schedule',
        type: 'schedule_trigger',
        position: { x: 120, y: 120 },
        data: { intervalMinutes: 1440 },
      },
      {
        id: 'daily_note',
        type: 'agent_call',
        position: { x: 120, y: 300 },
        data: {
          agentType: 'ops_engineer',
          description: 'Daily operations note',
          prompt: 'Write a concise daily operations check-in. Mention what to inspect, what could be blocked, and what follow-up should happen next.',
          toolMode: 'read_only',
          budgetCeilingUsd: 0.25,
        },
      },
    ],
    edges: [
      { id: 'edge_schedule_note', source: 'schedule', target: 'daily_note' },
    ],
  },
]

export function cloneWorkflowTemplate(template: WorkflowTemplate): {
  name: string
  description: string
  nodes: WorkflowNode[]
  edges: WorkflowEdge[]
  enabled: boolean
} {
  return {
    name: template.name,
    description: template.workflowDescription,
    enabled: template.enabled,
    nodes: template.nodes.map(node => ({
      ...node,
      position: { ...node.position },
      data: structuredClone(node.data),
    })),
    edges: template.edges.map(edge => ({ ...edge })),
  }
}
