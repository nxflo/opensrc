import { describe, expect, test } from 'bun:test'
import { TaskQueue } from '../src/core/teams/taskQueue.js'

describe('TaskQueue', () => {
  test('task with no deps starts ready', () => {
    const q = new TaskQueue()
    q.add({ id: 'a', name: 'A', agentType: 'general', prompt: '', dependsOn: [] })
    expect(q.get('a')?.status).toBe('ready')
    expect(q.getReady().length).toBe(1)
  })

  test('task with deps starts blocked', () => {
    const q = new TaskQueue()
    q.add({ id: 'a', name: 'A', agentType: 'general', prompt: '', dependsOn: [] })
    q.add({ id: 'b', name: 'B', agentType: 'general', prompt: '', dependsOn: ['a'] })
    expect(q.get('b')?.status).toBe('blocked')
    expect(q.getReady().length).toBe(1)
  })

  test('completing a dep unblocks dependent', () => {
    const q = new TaskQueue()
    q.add({ id: 'a', name: 'A', agentType: 'researcher', prompt: '', dependsOn: [] })
    q.add({ id: 'b', name: 'B', agentType: 'copywriter', prompt: '', dependsOn: ['a'] })
    q.complete('a', 'done')
    expect(q.get('b')?.status).toBe('ready')
  })

  test('parallel tasks both become ready after shared dep completes', () => {
    const q = new TaskQueue()
    q.add({ id: 'research', name: 'Research', agentType: 'researcher', prompt: '', dependsOn: [] })
    q.add({ id: 'ads', name: 'Ads', agentType: 'copywriter', prompt: '', dependsOn: ['research'] })
    q.add({ id: 'emails', name: 'Emails', agentType: 'copywriter', prompt: '', dependsOn: ['research'] })
    q.complete('research', 'findings')
    expect(q.getReady().map(t => t.id).sort()).toEqual(['ads', 'emails'])
  })

  test('failure cascades to dependents', () => {
    const q = new TaskQueue()
    q.add({ id: 'a', name: 'A', agentType: 'general', prompt: '', dependsOn: [] })
    q.add({ id: 'b', name: 'B', agentType: 'general', prompt: '', dependsOn: ['a'] })
    q.add({ id: 'c', name: 'C', agentType: 'general', prompt: '', dependsOn: ['b'] })
    q.fail('a', 'boom')
    expect(q.get('b')?.status).toBe('failed')
    expect(q.get('c')?.status).toBe('failed')
    expect(q.isAllDone()).toBe(true)
  })

  test('full campaign pipeline flow', () => {
    const q = new TaskQueue()
    q.add({ id: 'research', name: 'Pull brand data', agentType: 'researcher', prompt: '', dependsOn: [] })
    q.add({ id: 'brief', name: 'Write brief', agentType: 'general', prompt: '', dependsOn: ['research'] })
    q.add({ id: 'ads', name: 'Write ads', agentType: 'copywriter', prompt: '', dependsOn: ['brief'] })
    q.add({ id: 'emails', name: 'Write emails', agentType: 'copywriter', prompt: '', dependsOn: ['brief'] })
    q.add({ id: 'review', name: 'Review all', agentType: 'analyst', prompt: '', dependsOn: ['ads', 'emails'] })

    expect(q.getReady().map(t => t.id)).toEqual(['research'])

    q.start('research')
    q.complete('research', 'brand data')
    expect(q.getReady().map(t => t.id)).toEqual(['brief'])

    q.start('brief')
    q.complete('brief', 'campaign brief')
    expect(q.getReady().map(t => t.id).sort()).toEqual(['ads', 'emails'])

    q.start('ads')
    q.start('emails')
    q.complete('ads', 'ad copy')
    expect(q.get('review')?.status).toBe('blocked')

    q.complete('emails', 'email sequence')
    expect(q.getReady().map(t => t.id)).toEqual(['review'])

    q.start('review')
    q.complete('review', 'all looks good')
    expect(q.isAllDone()).toBe(true)
  })

  test('duplicate ID throws', () => {
    const q = new TaskQueue()
    q.add({ id: 'a', name: 'A', agentType: 'general', prompt: '', dependsOn: [] })
    expect(() => {
      q.add({ id: 'a', name: 'A2', agentType: 'general', prompt: '', dependsOn: [] })
    }).toThrow('Duplicate task ID')
  })

  test('self-dependency throws', () => {
    const q = new TaskQueue()
    expect(() => {
      q.add({ id: 'a', name: 'A', agentType: 'general', prompt: '', dependsOn: ['a'] })
    }).toThrow('cannot depend on itself')
  })

  test('validate catches missing deps', () => {
    const q = new TaskQueue()
    q.add({ id: 'b', name: 'B', agentType: 'general', prompt: '', dependsOn: ['nonexistent'] })
    const errors = q.validate()
    expect(errors.length).toBeGreaterThanOrEqual(1)
    expect(errors.some(e => e.includes('nonexistent'))).toBe(true)
  })

  test('validate detects cycles', () => {
    const q = new TaskQueue()
    q.add({ id: 'a', name: 'A', agentType: 'general', prompt: '', dependsOn: [] })
    q.add({ id: 'b', name: 'B', agentType: 'general', prompt: '', dependsOn: ['c'] })
    q.add({ id: 'c', name: 'C', agentType: 'general', prompt: '', dependsOn: ['b'] })
    const errors = q.validate()
    expect(errors.length).toBe(1)
    expect(errors[0]).toContain('cycle')
  })

  test('validate passes for valid DAG', () => {
    const q = new TaskQueue()
    q.add({ id: 'a', name: 'A', agentType: 'general', prompt: '', dependsOn: [] })
    q.add({ id: 'b', name: 'B', agentType: 'general', prompt: '', dependsOn: ['a'] })
    q.add({ id: 'c', name: 'C', agentType: 'general', prompt: '', dependsOn: ['a'] })
    q.add({ id: 'd', name: 'D', agentType: 'general', prompt: '', dependsOn: ['b', 'c'] })
    const errors = q.validate()
    expect(errors.length).toBe(0)
  })

  test('isStuck detects blocked-only state', () => {
    const q = new TaskQueue()
    q.add({ id: 'a', name: 'A', agentType: 'general', prompt: '', dependsOn: [] })
    q.add({ id: 'b', name: 'B', agentType: 'general', prompt: '', dependsOn: ['a'] })
    q.start('a')
    q.fail('a', 'oops')
    expect(q.isStuck()).toBe(false)
    expect(q.isAllDone()).toBe(true)
  })
})
