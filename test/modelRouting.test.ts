import { describe, expect, test } from 'bun:test'
import {
  getOpenRouterModelCandidates,
  getVertexModelCandidates,
} from '../src/shared/modelRouting.js'
import { computeCost } from '../src/core/session/cost.js'

describe('model routing', () => {
  test('maps Vertex-style Haiku ids to OpenRouter first', () => {
    expect(getOpenRouterModelCandidates('claude-haiku-4-5@20251001')[0])
      .toBe('anthropic/claude-haiku-4.5')
  })

  test('maps OpenRouter Haiku ids to Vertex fallback ids', () => {
    expect(getVertexModelCandidates('anthropic/claude-haiku-4.5')[0])
      .toBe('claude-haiku-4-5@20251001')
  })

  test('maps OpenRouter Sonnet ids to Vertex fallback ids', () => {
    expect(getVertexModelCandidates('anthropic/claude-sonnet-4.5')[0])
      .toBe('claude-sonnet-4-6')
  })

  test('prices OpenRouter Haiku ids as Haiku, not default Sonnet', () => {
    expect(computeCost({
      input_tokens: 1_000_000,
      output_tokens: 0,
    }, 'anthropic/claude-haiku-4.5')).toBe(0.8)
  })

  test('prices dotted OpenRouter legacy Haiku ids as Haiku', () => {
    expect(computeCost({
      input_tokens: 1_000_000,
      output_tokens: 0,
    }, 'anthropic/claude-3.5-haiku')).toBe(0.8)
  })

  test('prices OpenRouter returned Haiku ids as Haiku', () => {
    expect(computeCost({
      input_tokens: 360,
      output_tokens: 142,
      cache_creation_input_tokens: 20_631,
    }, 'anthropic/claude-4.5-haiku-20251001')).toBeCloseTo(0.021487, 6)
  })
})
