#!/usr/bin/env bun
/**
 * NXFLO MCP Server
 *
 * Exposes the nxflo marketing agent tool surface over the Model Context Protocol.
 * Requires a valid workspace token to start — locks all operations to that workspace.
 *
 * Usage:
 *   NXFLO_TOKEN=<64-char-hex> bun run src/apps/mcp/index.ts
 *
 * The server will:
 *   1. Validate the token against ~/.nxflo/workspaces/
 *   2. Refuse to start if the token is invalid or the workspace is inactive
 *   3. Lock all tool calls and resource access to that workspace's client
 *   4. Never expose cross-workspace data or the client list
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { toolRegistry } from '../../core/tools/index.js'
import { loadClientMemory, getMemoryDir } from '../../core/memory/clientMemory.js'
import { validateToken } from '../../core/auth/workspaces.js'
import { readFile } from 'fs/promises'
import { existsSync } from 'fs'
import { resolveMemoryFilePath } from './memoryPath.js'
import { MCP_SKIP_TOOLS } from './skipTools.js'
import { z } from 'zod'

// ── Auth ──────────────────────────────────────────────────────

const token = process.env.NXFLO_TOKEN

if (!token) {
  process.stderr.write('FATAL: NXFLO_TOKEN env var is required.\n')
  process.stderr.write('Use the "token" field of a workspace record: POST /api/admin/workspaces returns it, and in file mode it is the file name under $NXFLO_HOME/workspaces/.\n')
  process.exit(1)
}

const workspace = await validateToken(token)

if (!workspace) {
  process.stderr.write('FATAL: Invalid or inactive workspace token.\n')
  process.exit(1)
}

const CLIENT = workspace.client

process.stderr.write(`nxflo MCP: authenticated as "${workspace.displayName}" (client=${CLIENT})\n`)

// ── Server ────────────────────────────────────────────────────

const server = new McpServer({
  name: 'nxflo',
  version: '1.0.0',
})

// ── Tools ─────────────────────────────────────────────────────
// Orchestration/meta tools and superuser-only tools are excluded from the
// published surface — see ./skipTools.ts for the list and rationale.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractShape(schema: z.ZodType): Record<string, any> {
  const s = schema as any
  if (s._zod?.def?.shape) return s._zod.def.shape
  if (s._def?.shape) return typeof s._def.shape === 'function' ? s._def.shape() : s._def.shape
  return {}
}

for (const tool of toolRegistry.getAll()) {
  if (MCP_SKIP_TOOLS.has(tool.name)) continue

  const shape = extractShape(tool.inputSchema)

  server.tool(
    tool.name,
    tool.description,
    shape,
    async (args: Record<string, unknown>) => {
      try {
        const result = await toolRegistry.dispatch(tool.name, args, { client: CLIENT })
        return {
          content: [{ type: 'text' as const, text: result.content }],
          isError: !result.ok,
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return {
          content: [{ type: 'text' as const, text: `Error: ${message}` }],
          isError: true,
        }
      }
    },
  )
}

// ── Resources: scoped to authenticated workspace only ─────────

server.resource(
  'memory',
  'nxflo://memory',
  async (uri) => {
    const memory = await loadClientMemory(CLIENT)
    return {
      contents: [{
        uri: uri.href,
        mimeType: 'text/markdown',
        text: memory || 'No brand memory configured yet.',
      }],
    }
  },
)

server.resource(
  'memory-file',
  'nxflo://memory/{file}',
  async (uri) => {
    const fileName = uri.pathname.split('/').pop() ?? ''
    const filePath = resolveMemoryFilePath(getMemoryDir(CLIENT), fileName)

    if (!filePath) {
      return {
        contents: [{
          uri: uri.href,
          mimeType: 'text/plain',
          text: 'Access denied.',
        }],
      }
    }

    if (!existsSync(filePath)) {
      return {
        contents: [{
          uri: uri.href,
          mimeType: 'text/markdown',
          text: `Memory file not found: ${fileName}`,
        }],
      }
    }

    const content = await readFile(filePath, 'utf-8')
    return {
      contents: [{
        uri: uri.href,
        mimeType: 'text/markdown',
        text: content,
      }],
    }
  },
)

// ── Prompts ───────────────────────────────────────────────────

server.prompt(
  'campaign',
  'Run a full marketing campaign — research, strategy, production, review',
  { product: z.string(), goal: z.string(), channels: z.string().optional() },
  ({ product, goal, channels }) => ({
    messages: [{
      role: 'user' as const,
      content: {
        type: 'text' as const,
        text: [
          `Build a full marketing campaign for: ${product}`,
          `Goal: ${goal}`,
          channels ? `Channels: ${channels}` : 'Channels: all available',
          '',
          'Execute the full pipeline:',
          '1. Research — load brand voice, personas, competitors',
          '2. Strategy — define objectives, messaging framework, KPIs',
          '3. Production — generate ad copy for each channel (Facebook, Instagram, Google, email, SMS)',
          '4. Review — score every asset against brand guidelines',
          '5. Deploy — save to library with tracking pixel configs',
        ].join('\n'),
      },
    }],
  }),
)

server.prompt(
  'audit',
  'Audit ad performance and get optimization recommendations',
  { period: z.string().optional() },
  ({ period }) => ({
    messages: [{
      role: 'user' as const,
      content: {
        type: 'text' as const,
        text: [
          `Audit ad performance for ${period ?? 'the most recent period'}.`,
          '',
          '1. Load ad performance data',
          '2. Diagnose top 3 bottlenecks (offer, audience, creative, funnel)',
          '3. Score current copy against brand voice and conversion rules',
          '4. Return prioritized fixes: quick wins this week, structural fixes this month',
        ].join('\n'),
      },
    }],
  }),
)

server.prompt(
  'onboard',
  'Onboard a new brand — capture voice, personas, offers, competitors',
  { business: z.string() },
  ({ business }) => ({
    messages: [{
      role: 'user' as const,
      content: {
        type: 'text' as const,
        text: [
          `Onboard this business into NXFLO: ${business}`,
          '',
          '1. Ask about brand voice (tone, language, do/don\'t)',
          '2. Define 2-3 audience personas',
          '3. Capture core offers with pricing and guarantees',
          '4. Identify 2-3 key competitors',
          '5. Save everything to brand memory',
        ].join('\n'),
      },
    }],
  }),
)

server.prompt(
  'seo-index',
  'Submit website pages to Google Search Console for indexing',
  { domain: z.string(), project: z.string().optional() },
  ({ domain, project }) => ({
    messages: [{
      role: 'user' as const,
      content: {
        type: 'text' as const,
        text: [
          `Submit all pages for ${domain} to Google Search Console for indexing.`,
          project ? `GCP Project: ${project}` : '',
          '',
          '1. Verify Search Console property exists, add if missing',
          '2. Update sitemap.xml with all live pages',
          '3. Submit sitemap to Search Console',
          '4. Request indexing via Indexing API for each URL',
        ].join('\n'),
      },
    }],
  }),
)

// ── Start ─────────────────────────────────────────────────────

async function main() {
  const transport = new StdioServerTransport()
  await server.connect(transport)
  process.stderr.write(`nxflo MCP server running — workspace: ${workspace!.displayName}\n`)
}

main().catch((err) => {
  process.stderr.write(`Fatal: ${err}\n`)
  process.exit(1)
})
