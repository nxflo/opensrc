import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  getMemoryDir,
  listClientMemoryFiles,
  loadClientMemory,
  saveMemoryFile,
  upsertMemoryIndexLines,
} from '../src/core/memory/clientMemory.js'
import { MEMORY_CATEGORY } from '../src/core/memory/taxonomy.js'
import { mergeCostEntries, summarizeCostEntries } from '../src/core/session/storage.js'

const STORAGE_ENV_KEYS = [
  'NXFLO_HOME',
  'NXFLO_DISABLE_AUTOMIGRATE_FS',
  'NXFLO_PG_DSN',
  'DATABASE_URL',
  'PGHOST',
  'PGDATABASE',
] as const

async function withFilesystemStorage<T>(fn: () => Promise<T>): Promise<T> {
  const original = new Map<string, string | undefined>()
  for (const key of STORAGE_ENV_KEYS) original.set(key, process.env[key])

  const root = await mkdtemp(join(tmpdir(), 'nxflo-client-memory-'))
  process.env.NXFLO_HOME = root
  process.env.NXFLO_DISABLE_AUTOMIGRATE_FS = '1'
  delete process.env.NXFLO_PG_DSN
  delete process.env.DATABASE_URL
  delete process.env.PGHOST
  delete process.env.PGDATABASE

  try {
    return await fn()
  } finally {
    for (const [key, value] of original.entries()) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(root, { recursive: true, force: true })
  }
}

describe('storage regressions', () => {
  test('deduplicates mirrored session cost entries across Postgres and filesystem', () => {
    const sharedEntry = {
      type: 'cost' as const,
      timestamp: '2026-04-11T00:00:00.000Z',
      model: 'claude-haiku-4-5',
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.0125,
    }
    const merged = mergeCostEntries(
      [sharedEntry],
      [sharedEntry, { ...sharedEntry, timestamp: '2026-04-11T00:00:01.000Z', costUsd: 0.02 }],
    )

    expect(merged).toHaveLength(2)
    expect(summarizeCostEntries(merged)).toEqual({
      totalCostUsd: 0.0325,
      byModel: {
        'claude-haiku-4-5': 0.0325,
      },
    })
  })

  test('replaces an existing memory index line for the same file name', () => {
    const next = upsertMemoryIndexLines(
      '# Acme Memory\n- [Audience](foo(bar).md) [audience] old summary',
      'foo(bar).md',
      '- [Audience](foo(bar).md) [audience] new summary',
    )

    expect(next).toEqual([
      '# Acme Memory',
      '- [Audience](foo(bar).md) [audience] new summary',
    ])
  })

  test('keeps persistent filesystem memory isolated per client', async () => {
    await withFilesystemStorage(async () => {
      await saveMemoryFile('Acme', 'brand_voice', 'Acme speaks plainly.', MEMORY_CATEGORY.brand)
      await saveMemoryFile('Beta', 'brand_voice', 'Beta is playful.', MEMORY_CATEGORY.brand)

      const acmeMemory = await loadClientMemory('acme')
      const betaMemory = await loadClientMemory('beta')
      const acmeFiles = await listClientMemoryFiles('acme')
      const acmeBrandFiles = await listClientMemoryFiles('acme', 'brand')
      const acmeAudienceFiles = await listClientMemoryFiles('acme', 'audience')
      const betaFiles = await listClientMemoryFiles('beta')

      expect(getMemoryDir('Acme')).not.toEqual(getMemoryDir('Beta'))
      expect(acmeMemory).toContain('Acme speaks plainly.')
      expect(acmeMemory).not.toContain('Beta is playful.')
      expect(betaMemory).toContain('Beta is playful.')
      expect(betaMemory).not.toContain('Acme speaks plainly.')
      expect(acmeFiles.map(file => file.name)).toEqual(['brand_voice'])
      expect(acmeBrandFiles.map(file => file.name)).toEqual(['brand_voice'])
      expect(acmeAudienceFiles).toEqual([])
      expect(betaFiles.map(file => file.name)).toEqual(['brand_voice'])
      expect(acmeFiles[0]?.content).toContain('Acme speaks plainly.')
      expect(betaFiles[0]?.content).toContain('Beta is playful.')
    })
  })
})
