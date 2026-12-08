import { describe, expect, test } from 'bun:test'
import {
  hashKnowledgeKey,
  isWellFormedKnowledgeKey,
  loadKnowledgeKeyMap,
  resolveKnowledgeClient,
} from '../src/core/knowledge/apiKeys.js'
import { clampTopK, namespacesFor } from '../src/core/knowledge/retrieval.js'

const KEY = `nxk_${'a'.repeat(64)}`
const OTHER = `nxk_${'b'.repeat(64)}`

describe('knowledge api keys', () => {
  test('well-formed keys only', () => {
    expect(isWellFormedKnowledgeKey(KEY)).toBe(true)
    expect(isWellFormedKnowledgeKey('nxk_short')).toBe(false)
    expect(isWellFormedKnowledgeKey(KEY.toUpperCase())).toBe(false)
    expect(isWellFormedKnowledgeKey('')).toBe(false)
  })

  test('map parses only sane entries and never throws', () => {
    const good = { [hashKnowledgeKey(KEY)]: 'acme-plumbing', [hashKnowledgeKey(OTHER)]: 'example-client' }
    const map = loadKnowledgeKeyMap({ NXFLO_KNOWLEDGE_API_KEYS: JSON.stringify({ ...good, nothex: 'x', [hashKnowledgeKey('z')]: 'Bad Slug!', [hashKnowledgeKey('founder')]: 'nxflo' }) })
    // the founder workspace slug is never issuable to a Lane A key
    expect([...map.values()].sort()).toEqual(['acme-plumbing', 'example-client'])
    expect(loadKnowledgeKeyMap({ NXFLO_KNOWLEDGE_API_KEYS: '{not json' }).size).toBe(0)
    expect(loadKnowledgeKeyMap({}).size).toBe(0)
  })

  test('resolves the right client and rejects everything else', () => {
    const map = loadKnowledgeKeyMap({ NXFLO_KNOWLEDGE_API_KEYS: JSON.stringify({ [hashKnowledgeKey(KEY)]: 'acme-plumbing' }) })
    expect(resolveKnowledgeClient(KEY, map)).toBe('acme-plumbing')
    expect(resolveKnowledgeClient(OTHER, map)).toBeNull()
    expect(resolveKnowledgeClient(null, map)).toBeNull()
    expect(resolveKnowledgeClient(KEY, new Map())).toBeNull()
  })
})

describe('knowledge namespace scoping', () => {
  test('client keys never reach vault, even for the nxflo slug', () => {
    expect(namespacesFor('acme-plumbing')).toEqual(['doctrine', 'client-acme-plumbing'])
    expect(namespacesFor('Acme-Plumbing ', 'client')).toEqual(['client-acme-plumbing'])
    expect(namespacesFor('acme-plumbing', 'doctrine')).toEqual(['doctrine'])
    expect(namespacesFor('nxflo', 'all', false)).toEqual(['doctrine', 'client-nxflo'])
  })

  test('only the founder workspace with founder=true gets vault', () => {
    expect(namespacesFor('nxflo', 'all', true)).toEqual(['doctrine', 'client-nxflo', 'vault'])
    expect(namespacesFor('acme-plumbing', 'all', true)).toEqual(['doctrine', 'client-acme-plumbing'])
    expect(namespacesFor('nxflo', 'client', true)).toEqual(['client-nxflo'])
  })

  test('topK is clamped to 1..10 with a default of 4', () => {
    expect(clampTopK(undefined)).toBe(4)
    expect(clampTopK(0)).toBe(1)
    expect(clampTopK(99)).toBe(10)
    expect(clampTopK(3.7)).toBe(3)
    expect(clampTopK('5')).toBe(4)
  })
})
