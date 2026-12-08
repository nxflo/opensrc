type Throwable = { message?: string; status?: unknown; statusCode?: unknown }

type FallbackLogger = (message: string) => void

function dedupe(items: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    const next = item.trim().toLowerCase()
    if (!next || seen.has(next)) continue
    seen.add(next)
    out.push(next)
  }
  return out
}

function stripDateSuffix(model: string): string {
  return model.replace(/@\d{8}$/i, '')
}

function stripProviderPrefix(model: string): string {
  return model.trim().toLowerCase().replace(/^anthropic\//, '')
}

function isHaiku(model: string): boolean {
  return model.includes('haiku')
}

function isSonnet(model: string): boolean {
  return model.includes('sonnet')
}

function isOpus(model: string): boolean {
  return model.includes('opus')
}

export function getOpenRouterModelCandidates(model: string): string[] {
  const original = model.trim()
  const base = stripProviderPrefix(original)
  if (!base) return []

  const candidates: string[] = []
  if (original.toLowerCase().startsWith('anthropic/')) candidates.push(original)

  if (isHaiku(base)) {
    candidates.push('anthropic/claude-haiku-4.5')
    candidates.push('anthropic/claude-3.5-haiku')
  } else if (isSonnet(base)) {
    candidates.push('anthropic/claude-sonnet-4.5')
    candidates.push('anthropic/claude-3.7-sonnet')
  } else if (isOpus(base)) {
    candidates.push('anthropic/claude-opus-4.1')
  } else {
    candidates.push(original)
  }

  return dedupe(candidates)
}

export function getDirectAnthropicModelCandidates(model: string): string[] {
  const base = stripProviderPrefix(model)
  if (!base) return []

  if (isHaiku(base)) {
    return dedupe([
      'claude-haiku-4-5',
      'claude-3-5-haiku',
      'claude-3-haiku-20240307',
      'claude-3-5-haiku@20241022',
    ])
  }

  if (isSonnet(base)) {
    return dedupe([
      'claude-sonnet-4-6',
      'claude-3-7-sonnet-20250219',
      'claude-3-5-sonnet-20241022',
      'claude-3-5-sonnet-v2@20241022',
    ])
  }

  if (isOpus(base)) {
    return ['claude-opus-4-6']
  }

  return [base]
}

export function getVertexModelCandidates(model: string): string[] {
  const base = stripProviderPrefix(model)
  if (!base) return []

  const noDate = stripDateSuffix(base)
  let candidates: string[] = [base]

  if (noDate.includes('claude-haiku-4.5') || noDate.includes('claude-haiku-4-5')) {
    candidates = ['claude-haiku-4-5@20251001']
    candidates.push('claude-3-5-haiku@20241022')
    candidates.push('claude-3-haiku@20240307')
    return dedupe(candidates)
  }

  if (noDate.includes('claude-sonnet-4.5') || noDate.includes('claude-sonnet-4-5') || noDate.includes('claude-sonnet-4-6')) {
    candidates = ['claude-sonnet-4-6']
    candidates.push('claude-3-7-sonnet@20250219')
    candidates.push('claude-3-5-sonnet-v2@20241022')
    candidates.push('claude-3-5-haiku@20241022')
    return dedupe(candidates)
  }

  if (noDate.includes('claude-3') && noDate.includes('sonnet')) {
    if (base.includes('@')) {
      candidates.push('claude-3-7-sonnet@20250219')
      candidates.push('claude-3-5-sonnet@20240620')
      candidates.push('claude-3-5-sonnet-v2@20241022')
      candidates.push('claude-3-5-haiku@20241022')
      candidates.push('claude-3-haiku@20240307')
      return dedupe(candidates)
    }

    candidates.push('claude-3-5-sonnet@20240620')
    candidates.push('claude-3-5-sonnet-v2@20241022')
    candidates.push('claude-3-7-sonnet@20250219')
    candidates.push('claude-3-5-haiku@20241022')
    candidates.push('claude-3-haiku@20240307')
    return dedupe(candidates)
  }

  if (noDate.includes('claude-3-5-haiku')) {
    candidates.push('claude-3-5-haiku@20241022')
    candidates.push('claude-3-haiku@20240307')
    return dedupe(candidates)
  }

  if (noDate.includes('claude-3-haiku') && !noDate.includes('claude-3-5-haiku')) {
    candidates.push('claude-3-haiku')
    candidates.push('claude-3-haiku@20240307')
    candidates.push('claude-3-5-haiku@20241022')
  }

  return dedupe(candidates)
}

export function isModelNotAvailableError(error: unknown): boolean {
  const candidate = error as Throwable
  const status = typeof candidate?.status === 'number'
    ? candidate.status
    : typeof candidate?.statusCode === 'number'
      ? candidate.statusCode
      : undefined
  const message = (candidate?.message ?? '').toLowerCase()

  if (status === 404 || status === 400) {
    return true
  }

  return message.includes('model not found') || message.includes('not found') || message.includes('unknown model')
}

export function isProviderFallbackError(error: unknown): boolean {
  if (isModelNotAvailableError(error)) return true

  const candidate = error as Throwable
  const status = typeof candidate?.status === 'number'
    ? candidate.status
    : typeof candidate?.statusCode === 'number'
      ? candidate.statusCode
      : undefined
  const message = (candidate?.message ?? '').toLowerCase()

  if (status === 408 || status === 409 || status === 429) return true
  if (typeof status === 'number' && status >= 500) return true

  return message.includes('rate limit') ||
    message.includes('overloaded') ||
    message.includes('temporarily unavailable') ||
    message.includes('timeout') ||
    message.includes('timed out') ||
    message.includes('econnreset') ||
    message.includes('socket hang up')
}

export async function callWithModelFallback<T>(
  candidates: string[],
  request: (model: string) => T | Promise<T>,
  logWarning: FallbackLogger = () => {},
): Promise<T> {
  let lastError: unknown = null

  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i]
    try {
      return await request(model)
    } catch (error) {
      lastError = error
      if (!isModelNotAvailableError(error) || i === candidates.length - 1) {
        throw error
      }
      logWarning(`[vertex] model unavailable: ${model}. Trying fallback candidate ${i + 2}/${candidates.length}`)
    }
  }

  throw lastError
}
