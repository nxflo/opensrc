import Anthropic from '@anthropic-ai/sdk'
import AnthropicVertex from '@anthropic-ai/vertex-sdk'
import { getApiKey } from '../../shared/config/index.js'
import { requireVertexProject } from '../../shared/config/deployment.js'
import type { ModelProvider } from '../agents/runner.js'

const VERTEX_REGION = process.env.VERTEX_REGION ?? 'us-east5'
const USE_VERTEX = process.env.USE_VERTEX === '1'

export interface AnthropicHandle {
  client: Anthropic | AnthropicVertex
  provider: ModelProvider
}

// Workflow runs are background/internal — never route through OpenRouter
// (per the same rule as CLI/MCP). Vertex if enabled, else direct.
export async function getAnthropicForWorkflow(): Promise<AnthropicHandle> {
  if (USE_VERTEX) {
    return {
      client: new AnthropicVertex({ region: VERTEX_REGION, projectId: requireVertexProject() }),
      provider: 'vertex',
    }
  }
  const apiKey = await getApiKey()
  if (!apiKey) throw new Error('No Anthropic API key configured for workflow agent calls')
  return { client: new Anthropic({ apiKey }), provider: 'direct' }
}

// User-INITIATED workflow calls (e.g. the "Build workflow" NL box) are not
// background jobs — a person is waiting. Prefer the funded client provider
// (OpenRouter) when enabled, like client chat turns, so these don't hit a
// depleted direct-Anthropic key. Falls back to Vertex/direct.
export async function getInteractiveAnthropic(): Promise<AnthropicHandle> {
  if (process.env.USE_OPENROUTER === '1') {
    const orKey = process.env.OPENROUTER_API_KEY
    const baseURL = process.env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api'
    if (orKey) return { client: new Anthropic({ apiKey: orKey, baseURL }), provider: 'openrouter' }
  }
  return getAnthropicForWorkflow()
}
