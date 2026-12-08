import Anthropic from '@anthropic-ai/sdk'
import AnthropicVertex from '@anthropic-ai/vertex-sdk'
import chalk from 'chalk'
import type { MessageParam } from '@anthropic-ai/sdk/resources/messages.js'
import { MODELS, LIMITS } from '../../shared/config/constants.js'
import {
  callWithModelFallback,
  getDirectAnthropicModelCandidates,
  getOpenRouterModelCandidates,
  getVertexModelCandidates,
} from '../../shared/modelRouting.js'
import type { ModelProvider } from '../agents/runner.js'

const COMPACT_THRESHOLD = LIMITS.contextWindow * LIMITS.compactThreshold
// Rough estimate: 1 token ≈ 4 chars
const CHARS_PER_TOKEN = 4

function estimateTokens(messages: MessageParam[]): number {
  let chars = 0
  for (const msg of messages) {
    if (typeof msg.content === 'string') {
      chars += msg.content.length
    } else if (Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if ('text' in block) chars += block.text?.length ?? 0
      }
    }
  }
  return Math.ceil(chars / CHARS_PER_TOKEN)
}

/**
 * If messages are approaching the context limit, summarize the older
 * half of the conversation and replace it with a compact summary.
 * Always keeps the most recent 10 messages intact.
 */
export async function compactIfNeeded(
  messages: MessageParam[],
  systemPrompt: string,
  anthropic: Anthropic | AnthropicVertex,
  provider: ModelProvider = 'direct',
): Promise<MessageParam[]> {
  const estimated = estimateTokens(messages)

  if (estimated < COMPACT_THRESHOLD) {
    return messages
  }

  console.log(chalk.dim(`  [context ~${Math.round(estimated / 1000)}K tokens — compacting...]`))

  // Keep the most recent messages fresh, summarize everything before
  const KEEP_RECENT = LIMITS.compactKeepRecent
  const toSummarize = messages.slice(0, Math.max(0, messages.length - KEEP_RECENT))
  const toKeep = messages.slice(-KEEP_RECENT)

  if (toSummarize.length === 0) return messages

  try {
    const modelCandidates = provider === 'openrouter'
      ? getOpenRouterModelCandidates(MODELS.compact)
      : provider === 'vertex'
        ? getVertexModelCandidates(MODELS.compact)
        : getDirectAnthropicModelCandidates(MODELS.compact)
    const summaryMessages: MessageParam[] = [
      ...toSummarize,
      {
        role: 'user',
        content: 'Summarize this conversation session as described.',
      },
    ]
    const summaryResponse = await callWithModelFallback(
      modelCandidates,
      (model) => anthropic.messages.create({
        model,
        max_tokens: 4096,
        system: `You are summarizing a marketing work session. Create a dense, structured summary that preserves:
1. All decisions made and content created
2. Client brand voice and requirements discussed
3. Campaign details, copy, and assets produced
4. Any pending tasks or next steps
5. Key facts established about the client

        Be thorough — this summary replaces the full conversation history.`,
        messages: summaryMessages,
      }),
      (message) => console.warn(`[compaction] ${message}`),
    )

    const summary =
      summaryResponse.content[0]?.type === 'text' ? summaryResponse.content[0].text : ''

    const compactedMessages: MessageParam[] = [
      {
        role: 'user',
        content: `[Previous session summary]\n\n${summary}`,
      },
      {
        role: 'assistant',
        content: 'Understood. I have the full context from our previous work.',
      },
      ...toKeep,
    ]

    const newEstimate = estimateTokens(compactedMessages)
    console.log(chalk.dim(`  [compacted to ~${Math.round(newEstimate / 1000)}K tokens]`))

    return compactedMessages
  } catch (err) {
    // If compaction fails, just return original — better to hit the limit
    // than to lose context silently
    console.error(chalk.yellow('  [compaction failed, continuing with full context]'))
    return messages
  }
}
