import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadMarkdownSkills } from '../src/core/skills/markdownLoader.js'
import {
  applySkillToolGrants,
  filterSkillGrantedTools,
  type SkillToolRegistryLike,
} from '../src/core/tools/skillToolGrants.js'

const fakeRegistry: SkillToolRegistryLike = {
  get(name: string) {
    switch (name) {
      case 'read_a':
        return { isReadOnly: () => true }
      case 'write_b':
        return { isReadOnly: () => false }
      case 'throws_c':
        return {
          isReadOnly: () => {
            throw new Error('schema required')
          },
        }
      case 'cloud_run_list_revisions': // superuser-only in rbac.ts, read-only here
        return { isReadOnly: () => true }
      case 'crm_save_contact': // data_write in rbac.ts; pretend read-only to isolate the permission rule
        return { isReadOnly: () => true }
      default:
        return undefined
    }
  },
}

describe('filterSkillGrantedTools', () => {
  test('grants known read-only tools, drops the rest with reasons, dedupes in order', () => {
    const grant = filterSkillGrantedTools(
      ['read_a', 'write_b', 'throws_c', 'missing_d', 'agent', 'read_a'],
      fakeRegistry,
    )
    expect(grant.granted).toEqual(['read_a'])
    expect(grant.dropped).toEqual([
      { name: 'write_b', reason: 'not_read_only' },
      { name: 'throws_c', reason: 'not_read_only' },
      { name: 'missing_d', reason: 'unknown' },
      { name: 'agent', reason: 'orchestration' },
    ])
  })

  test('drops every orchestration meta-tool even when the registry knows it', () => {
    const registry: SkillToolRegistryLike = { get: () => ({ isReadOnly: () => true }) }
    const grant = filterSkillGrantedTools(
      ['agent', 'skill', 'team', 'consult_oracle', 'request_clarification'],
      registry,
    )
    expect(grant.granted).toEqual([])
    expect(grant.dropped.map((d) => d.reason)).toEqual([
      'orchestration',
      'orchestration',
      'orchestration',
      'orchestration',
      'orchestration',
    ])
  })

  test('ignores empty and whitespace-only names', () => {
    const grant = filterSkillGrantedTools(['', '  ', ' read_a '], fakeRegistry)
    expect(grant.granted).toEqual(['read_a'])
    expect(grant.dropped).toEqual([])
  })

  test('no principal → RBAC/superuser rules are not applied', () => {
    const grant = filterSkillGrantedTools(['cloud_run_list_revisions', 'crm_save_contact'], fakeRegistry)
    expect(grant.granted).toEqual(['cloud_run_list_revisions', 'crm_save_contact'])
  })

  test('customer owner principal → superuser-only tool dropped, permitted tool kept', () => {
    const grant = filterSkillGrantedTools(
      ['cloud_run_list_revisions', 'crm_save_contact', 'read_a'],
      fakeRegistry,
      { role: 'owner', isSuperuser: false },
    )
    expect(grant.granted).toEqual(['crm_save_contact', 'read_a'])
    expect(grant.dropped).toEqual([{ name: 'cloud_run_list_revisions', reason: 'superuser' }])
  })

  test('analyst principal → data_write tool dropped with permission reason', () => {
    const grant = filterSkillGrantedTools(['crm_save_contact', 'read_a'], fakeRegistry, { role: 'analyst' })
    expect(grant.granted).toEqual(['read_a'])
    expect(grant.dropped).toEqual([{ name: 'crm_save_contact', reason: 'permission' }])
  })

  test('elevated superuser principal → superuser-only tool granted', () => {
    const grant = filterSkillGrantedTools(['cloud_run_list_revisions'], fakeRegistry, {
      role: 'admin',
      isSuperuser: true,
    })
    expect(grant.granted).toEqual(['cloud_run_list_revisions'])
    expect(grant.dropped).toEqual([])
  })
})

describe('applySkillToolGrants', () => {
  test('mutates each declared tools list to the granted subset and reports', () => {
    const skills = [
      { name: 'with-tools', tools: ['read_a', 'write_b', 'missing_d'] },
      { name: 'empty-tools', tools: [] as string[] },
      { name: 'no-tools' } as { name: string; tools?: string[] },
    ]
    const report = applySkillToolGrants(skills, fakeRegistry)

    expect(skills[0].tools).toEqual(['read_a'])
    expect(skills[1].tools).toEqual([])
    expect(skills[2].tools).toBeUndefined()

    expect(report).toEqual([
      {
        skill: 'with-tools',
        granted: ['read_a'],
        dropped: [
          { name: 'write_b', reason: 'not_read_only' },
          { name: 'missing_d', reason: 'unknown' },
        ],
      },
    ])
  })
})

describe('markdownLoader frontmatter tools', () => {
  let dir = ''

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'nxflo-skill-tools-'))
    await writeFile(
      join(dir, 'with-tools.md'),
      [
        '---',
        'skill_id: with-tools',
        'description: "loader test skill with tools"',
        'whenToUse: "never; test fixture"',
        'context: inline',
        'status: live',
        'tools: [read_a, 42]',
        '---',
        '',
        '## Procedure',
        'Do the thing.',
        '',
      ].join('\n'),
      'utf-8',
    )
    await writeFile(
      join(dir, 'no-tools.md'),
      [
        '---',
        'skill_id: no-tools',
        'description: "loader test skill without tools"',
        'whenToUse: "never; test fixture"',
        'context: inline',
        'status: live',
        '---',
        '',
        '## Procedure',
        'Do the other thing.',
        '',
      ].join('\n'),
      'utf-8',
    )
  })

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  test('keeps only string entries from `tools:` and leaves it undefined when absent', async () => {
    const result = await loadMarkdownSkills(dir)
    expect(result.errors).toEqual([])

    const withTools = result.skills.find((s) => s.name === 'with-tools')
    const noTools = result.skills.find((s) => s.name === 'no-tools')
    expect(withTools).toBeDefined()
    expect(noTools).toBeDefined()

    expect(withTools?.tools).toEqual(['read_a'])
    expect(noTools?.tools).toBeUndefined()
  })
})
