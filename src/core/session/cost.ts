const PRICING: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-opus-4-6':    { input: 15,   output: 75,   cacheRead: 1.5,  cacheWrite: 18.75 },
  'claude-sonnet-4-6':  { input: 3,    output: 15,   cacheRead: 0.3,  cacheWrite: 3.75  },
  'claude-sonnet-4-5':  { input: 3,    output: 15,   cacheRead: 0.3,  cacheWrite: 3.75  },
  'claude-haiku-4-5':   { input: 0.8,  output: 4,    cacheRead: 0.08, cacheWrite: 1     },
  'claude-3-7-sonnet':  { input: 3,    output: 15,   cacheRead: 0.3,  cacheWrite: 3.75  },
  'claude-3-5-sonnet-v2': { input: 3,  output: 15,  cacheRead: 0.3,  cacheWrite: 3.75 },
  'claude-3-5-haiku':   { input: 0.8,  output: 4,   cacheRead: 0.08, cacheWrite: 1     },
  'claude-3-haiku':     { input: 0.8,  output: 4,   cacheRead: 0.08, cacheWrite: 1     },
}

function normalizeModelId(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/^anthropic\//, '')
    .replace('claude-3.5-haiku', 'claude-3-5-haiku')
    .replace('claude-3.7-sonnet', 'claude-3-7-sonnet')
    .replace('claude-4.5-haiku', 'claude-haiku-4-5')
    .replace('claude-4.5-sonnet', 'claude-sonnet-4-5')
    .replace('claude-haiku-4.5', 'claude-haiku-4-5')
    .replace('claude-sonnet-4.5', 'claude-sonnet-4-5')
    .replace('claude-opus-4.6', 'claude-opus-4-6')
    .replace(/@\d{8}$/, '')
    .replace(/-\d{8}$/, '')
}

function getPricingForModel(model: string): { input: number; output: number; cacheRead: number; cacheWrite: number } {
  const normalized = normalizeModelId(model)
  if (PRICING[normalized]) return PRICING[normalized]

  const prefixMatch = Object.keys(PRICING).find((id) => normalized.startsWith(id))
  if (prefixMatch) return PRICING[prefixMatch]

  return PRICING['claude-sonnet-4-6']
}

export function computeCost(
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number },
  model: string,
): number {
  const pricing = getPricingForModel(model)
  const M = 1_000_000
  return (
    (usage.input_tokens / M) * pricing.input +
    (usage.output_tokens / M) * pricing.output +
    ((usage.cache_read_input_tokens ?? 0) / M) * pricing.cacheRead +
    ((usage.cache_creation_input_tokens ?? 0) / M) * pricing.cacheWrite
  )
}
