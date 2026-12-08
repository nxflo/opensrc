import { z } from 'zod'
import { toolRegistry } from '../tools/index.js'
import type { NodeCatalogEntry } from './types.js'
import { getWorkflowToolRisk, policyReasonForRisk } from './policy.js'

// Built-in trigger + logic + agent nodes. Tool nodes are appended dynamically
// by reading the ToolRegistry — every registered tool becomes a node.

const TRIGGER_NODES: NodeCatalogEntry[] = [
  {
    kind: 'webhook_trigger',
    category: 'trigger',
    label: 'Webhook',
    description: 'Run when an inbound webhook fires. Pair with a webhook record in Integrations.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        webhookId: { type: 'string', description: 'ID of the registered webhook to listen on.' },
      },
      required: ['webhookId'],
    },
  },
  {
    kind: 'schedule_trigger',
    category: 'trigger',
    label: 'Schedule',
    description: 'Run on a recurring interval (cron expression or fixed minutes).',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        cron: { type: 'string', description: 'Cron expression (e.g. "0 9 * * *"). Optional if intervalMinutes set.' },
        intervalMinutes: { type: 'number', description: 'Run every N minutes (alternative to cron).' },
      },
    },
  },
  {
    kind: 'manual_trigger',
    category: 'trigger',
    label: 'Manual',
    description: 'Run only when triggered by hand from the UI or API.',
    risk: 'read',
    inputSchema: { type: 'object', properties: {} },
  },
]

const LOGIC_NODES: NodeCatalogEntry[] = [
  {
    kind: 'filter',
    category: 'logic',
    label: 'Filter',
    description: 'Stop the run if the expression evaluates falsy. Supports {{$node.field}} refs.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: 'JS-like expression. Truthy continues, falsy stops.' },
      },
      required: ['expression'],
    },
  },
  {
    kind: 'branch',
    category: 'logic',
    label: 'Branch (if/else)',
    description: 'Send the run down the true or false edge based on the expression.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: 'Condition. Outgoing edges should set sourceHandle to "true" or "false".' },
      },
      required: ['expression'],
    },
  },
  {
    kind: 'loop',
    category: 'logic',
    label: 'Loop',
    description: 'Iterate over an array. Downstream nodes execute once per item with $item available.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        arrayRef: { type: 'string', description: 'Reference like {{$node.items}} resolving to an array.' },
        maxIterations: { type: 'number', description: 'Hard cap (default 100).' },
      },
      required: ['arrayRef'],
    },
  },
]

const AGENT_NODES: NodeCatalogEntry[] = [
  {
    kind: 'agent_call',
    category: 'agent',
    label: 'Call Agent',
    description: 'Invoke a built-in agent with no tools or read-only tools.',
    risk: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        agentType: {
          type: 'string',
          enum: [
            'general', 'researcher', 'copywriter', 'analyst',
            'media_buyer', 'content_strategist', 'ops_engineer',
            'seo_specialist', 'lifecycle_manager', 'product_marketer',
            'social_manager', 'pr_specialist', 'brand_guardian', 'revops_analyst',
          ],
          description: 'Which built-in agent persona to invoke.',
        },
        description: { type: 'string', description: 'Short label for this agent run.' },
        prompt: { type: 'string', description: 'The instruction passed to the agent. Supports {{$node.field}} refs.' },
        toolMode: {
          type: 'string',
          enum: ['read_only', 'none'],
          description: 'Workflow-safe tool access. read_only allows retrieval tools; none disables tools.',
        },
        budgetCeilingUsd: {
          type: 'number',
          description: 'Maximum model spend in USD for one agent run. Required for scheduled and webhook agents.',
        },
      },
      required: ['agentType', 'description', 'prompt', 'toolMode', 'budgetCeilingUsd'],
    },
  },
]

let toolEntriesCache: NodeCatalogEntry[] | null = null

function buildToolEntries(): NodeCatalogEntry[] {
  return toolRegistry.getAll().map((tool): NodeCatalogEntry => {
    let schema: Record<string, unknown> = { type: 'object', properties: {} }
    try {
      const generated = z.toJSONSchema(tool.inputSchema) as Record<string, unknown>
      delete generated.$schema
      schema = generated
    } catch {
      // Fall back to empty schema; the inspector will let users edit raw JSON.
    }
    const risk = getWorkflowToolRisk(tool.name)
    return {
      kind: 'tool',
      tool: tool.name,
      category: 'tool',
      label: tool.name,
      description: tool.description,
      inputSchema: schema,
      risk,
      manualConfirmationAllowed: risk === 'workspace_write',
      policyReason: policyReasonForRisk(risk),
    }
  })
}

export function getNodeCatalog(): NodeCatalogEntry[] {
  if (!toolEntriesCache) toolEntriesCache = buildToolEntries()
  return [...TRIGGER_NODES, ...LOGIC_NODES, ...AGENT_NODES, ...toolEntriesCache]
}

export function getCatalogEntry(kind: string, tool?: string): NodeCatalogEntry | null {
  const catalog = getNodeCatalog()
  if (kind === 'tool') {
    return catalog.find(n => n.kind === 'tool' && n.tool === tool) ?? null
  }
  return catalog.find(n => n.kind === kind) ?? null
}
