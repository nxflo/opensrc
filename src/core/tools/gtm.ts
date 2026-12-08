import { z } from 'zod'
import { defineTool, toolOk, toolError } from './types.js'
import {
  listTags,
  listTriggers,
  listVariables,
  createTag,
  createTrigger,
  createVariable,
  deleteTag,
  publishWorkspace,
  createGA4Tag,
  createMetaPixelTag,
  createConversionLinkerTag,
  createGoogleAdsConversionTag,
} from '../integrations/gtm.js'

// ── List tags ─────────────────────────────────────────────────────────

export const gtmListTagsTool = defineTool({
  name: 'gtm_list_tags',
  description: 'List all tags in the GTM container.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    try {
      const tags = await listTags(ctx.client)
      if (tags.length === 0) return toolOk('No tags in container.')
      const lines = tags.map((t: Record<string, unknown>) =>
        `- **${t.name}** (${t.type}) ID: ${t.tagId}`
      )
      return toolOk(lines.join('\n'))
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to list tags.')
    }
  },
})

// ── List triggers ─────────────────────────────────────────────────────

export const gtmListTriggersTool = defineTool({
  name: 'gtm_list_triggers',
  description: 'List all triggers in the GTM container.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    try {
      const triggers = await listTriggers(ctx.client)
      if (triggers.length === 0) return toolOk('No triggers in container.')
      const lines = triggers.map((t: Record<string, unknown>) =>
        `- **${t.name}** (${t.type}) ID: ${t.triggerId}`
      )
      return toolOk(lines.join('\n'))
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to list triggers.')
    }
  },
})

// ── List variables ────────────────────────────────────────────────────

export const gtmListVariablesTool = defineTool({
  name: 'gtm_list_variables',
  description: 'List all user-defined variables in the GTM container.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (_input, ctx) => {
    try {
      const vars = await listVariables(ctx.client)
      if (vars.length === 0) return toolOk('No user-defined variables.')
      const lines = vars.map((v: Record<string, unknown>) =>
        `- **${v.name}** (${v.type})`
      )
      return toolOk(lines.join('\n'))
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to list variables.')
    }
  },
})

// ── Create variable ───────────────────────────────────────────────────

export const gtmCreateVariableTool = defineTool({
  name: 'gtm_create_variable',
  description: 'Create a GTM variable. Supports Data Layer Variables (v), URL Variables (u), Auto-Event Variables (aev), Constant (c), and Custom JavaScript (jsm).',
  inputSchema: z.object({
    name: z.string().describe('Variable name (e.g. "DLV - Transaction ID")'),
    type: z.string().describe('Variable type: v (Data Layer), u (URL), aev (Auto-Event), c (Constant), jsm (Custom JS)'),
    dataLayerName: z.string().optional().describe('Data Layer variable name (for type "v")'),
    urlComponent: z.string().optional().describe('URL component: URL, PROTOCOL, HOST, PORT, PATH, QUERY, FRAGMENT (for type "u")'),
    autoEventVar: z.string().optional().describe('Auto-event variable: ELEMENT, CLASSES, ID, TARGET, URL, TEXT (for type "aev")'),
    constantValue: z.string().optional().describe('Constant value (for type "c")'),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    try {
      const params: Array<{ type: string; key: string; value: string }> = []

      if (input.type === 'v' && input.dataLayerName) {
        params.push({ type: 'template', key: 'name', value: input.dataLayerName })
        params.push({ type: 'integer', key: 'dataLayerVersion', value: '2' })
      } else if (input.type === 'u' && input.urlComponent) {
        params.push({ type: 'template', key: 'component', value: input.urlComponent })
      } else if (input.type === 'aev' && input.autoEventVar) {
        params.push({ type: 'template', key: 'varType', value: input.autoEventVar })
      } else if (input.type === 'c' && input.constantValue) {
        params.push({ type: 'template', key: 'value', value: input.constantValue })
      }

      const result = await createVariable(ctx.client, {
        name: input.name,
        type: input.type,
        parameter: params.length > 0 ? params : undefined,
      })
      return toolOk(`Variable "${input.name}" created. ID: ${result.variableId}`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to create variable.')
    }
  },
})

// ── Create tag ────────────────────────────────────────────────────────

export const gtmCreateTagTool = defineTool({
  name: 'gtm_create_tag',
  description: 'Create a custom tag in GTM. For common tag types (GA4, Meta Pixel, Google Ads Conversion), use the dedicated tools instead.',
  inputSchema: z.object({
    name: z.string().describe('Tag name'),
    type: z.string().describe('Tag type (e.g. html, gaawc, gaawe, awct)'),
    html: z.string().optional().describe('HTML content for custom HTML tags'),
    triggerIds: z.array(z.string()).describe('Trigger IDs that fire this tag'),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    try {
      const tag: Record<string, unknown> = {
        name: input.name,
        type: input.type,
        firingTriggerId: input.triggerIds,
      }
      if (input.html) {
        tag.parameter = [{ type: 'template', key: 'html', value: input.html }]
      }
      const result = await createTag(ctx.client, tag as any)
      return toolOk(`Tag "${input.name}" created. ID: ${result.tagId}`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to create tag.')
    }
  },
})

// ── Create trigger ────────────────────────────────────────────────────

export const gtmCreateTriggerTool = defineTool({
  name: 'gtm_create_trigger',
  description: 'Create a trigger in GTM. Common types: pageview, customEvent, click, formSubmission, timer.',
  inputSchema: z.object({
    name: z.string().describe('Trigger name'),
    type: z.string().describe('Trigger type: pageview, customEvent, click, linkClick, formSubmission, timer'),
    filterUrl: z.string().optional().describe('URL filter — only fire on pages matching this pattern'),
    customEventName: z.string().optional().describe('Custom event name (for customEvent type)'),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    try {
      const trigger: Record<string, unknown> = {
        name: input.name,
        type: input.type,
      }
      if (input.filterUrl) {
        trigger.filter = [{
          type: 'contains',
          parameter: [
            { type: 'template', key: 'arg0', value: '{{Page URL}}' },
            { type: 'template', key: 'arg1', value: input.filterUrl },
          ],
        }]
      }
      if (input.customEventName) {
        trigger.customEventFilter = [{
          type: 'equals',
          parameter: [
            { type: 'template', key: 'arg0', value: '{{_event}}' },
            { type: 'template', key: 'arg1', value: input.customEventName },
          ],
        }]
      }
      const result = await createTrigger(ctx.client, trigger as any)
      return toolOk(`Trigger "${input.name}" created. ID: ${result.triggerId}`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to create trigger.')
    }
  },
})

// ── Create GA4 tag ────────────────────────────────────────────────────

export const gtmCreateGA4TagTool = defineTool({
  name: 'gtm_create_ga4_tag',
  description: 'Create a GA4 configuration or event tag in GTM.',
  inputSchema: z.object({
    measurementId: z.string().describe('GA4 measurement ID (e.g. G-XXXXXXXXXX)'),
    eventName: z.string().optional().describe('Event name — omit for config tag, include for event tag'),
    triggerIds: z.array(z.string()).describe('Trigger IDs'),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    try {
      const result = await createGA4Tag(ctx.client, {
        measurementId: input.measurementId,
        eventName: input.eventName,
        triggerIds: input.triggerIds,
      })
      return toolOk(`GA4 tag created. ID: ${result.tagId}`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to create GA4 tag.')
    }
  },
})

// ── Create Meta Pixel tag ─────────────────────────────────────────────

export const gtmCreateMetaPixelTagTool = defineTool({
  name: 'gtm_create_meta_pixel_tag',
  description: 'Create a Meta Pixel tag in GTM (base pixel or event tracking).',
  inputSchema: z.object({
    pixelId: z.string().describe('Meta pixel ID'),
    eventName: z.string().optional().describe('Event name (e.g. Purchase, Lead) — omit for base PageView pixel'),
    triggerIds: z.array(z.string()).describe('Trigger IDs'),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    try {
      const result = await createMetaPixelTag(ctx.client, {
        pixelId: input.pixelId,
        eventName: input.eventName,
        triggerIds: input.triggerIds,
      })
      return toolOk(`Meta Pixel tag created. ID: ${result.tagId}`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to create Meta Pixel tag.')
    }
  },
})

// ── Create Google Ads Conversion tag ──────────────────────────────────

export const gtmCreateGoogleAdsTagTool = defineTool({
  name: 'gtm_create_google_ads_conversion_tag',
  description: 'Create a Google Ads conversion tracking tag in GTM. Also creates a Conversion Linker tag if needed.',
  inputSchema: z.object({
    conversionId: z.string().describe('Google Ads conversion ID (AW-XXXXXXXXX)'),
    conversionLabel: z.string().describe('Conversion label'),
    triggerIds: z.array(z.string()).describe('Trigger IDs for the conversion tag'),
    allPagesTriggerIds: z.array(z.string()).describe('Trigger IDs for the Conversion Linker (usually All Pages)'),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    try {
      await createConversionLinkerTag(ctx.client, { triggerIds: input.allPagesTriggerIds })
      const result = await createGoogleAdsConversionTag(ctx.client, {
        conversionId: input.conversionId,
        conversionLabel: input.conversionLabel,
        triggerIds: input.triggerIds,
      })
      return toolOk(`Google Ads Conversion tag created. ID: ${result.tagId}. Conversion Linker also created.`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to create conversion tag.')
    }
  },
})

// ── Delete tag ────────────────────────────────────────────────────────

export const gtmDeleteTagTool = defineTool({
  name: 'gtm_delete_tag',
  description: 'Delete a tag from GTM by tag ID.',
  inputSchema: z.object({
    tagId: z.string().describe('Tag ID to delete'),
  }),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    try {
      await deleteTag(ctx.client, input.tagId)
      return toolOk(`Tag ${input.tagId} deleted.`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to delete tag.')
    }
  },
})

// ── Publish ───────────────────────────────────────────────────────────

export const gtmPublishTool = defineTool({
  name: 'gtm_publish',
  description: 'Publish the current GTM workspace — makes all pending changes live on the website.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (_input, ctx) => {
    try {
      const result = await publishWorkspace(ctx.client)
      const version = result.containerVersion as Record<string, unknown> | undefined
      return toolOk(`Published GTM version ${version?.containerVersionId ?? 'unknown'}. Changes are now live.`)
    } catch (err) {
      return toolError(err instanceof Error ? err.message : 'Failed to publish.')
    }
  },
})
