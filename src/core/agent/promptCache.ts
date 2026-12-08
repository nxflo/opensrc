/**
 * Prompt caching helpers for the Anthropic Messages API.
 *
 * Caching a request means Anthropic serves subsequent turns with the same stable
 * prefix (system prompt + tools) at ~10% of the original input cost, with ~85%
 * lower latency. Stable prefix here = everything before the messages array.
 *
 * Marker placement: `cache_control: { type: 'ephemeral' }` is attached to the
 * LAST block you want included in the cache. Anthropic caches everything up to
 * and including that breakpoint.
 */

import type Anthropic from '@anthropic-ai/sdk'

/**
 * Wrap a system-prompt string in a cached TextBlock array so Anthropic caches
 * the whole system prompt for subsequent turns in the same session.
 */
export function buildCachedSystem(systemPrompt: string): Anthropic.TextBlockParam[] {
  return [
    {
      type: 'text',
      text: systemPrompt,
      cache_control: { type: 'ephemeral' },
    },
  ]
}

/**
 * Return a copy of the tools array with `cache_control` set on the last tool.
 * Anthropic caches the entire tools array up to that breakpoint in one shot.
 * Returns the input unchanged if empty.
 */
export function withCachedToolsBreakpoint(tools: Anthropic.Tool[]): Anthropic.Tool[] {
  if (tools.length === 0) return tools
  const last = tools[tools.length - 1]
  return [
    ...tools.slice(0, -1),
    {
      ...last,
      cache_control: { type: 'ephemeral' },
    },
  ]
}
