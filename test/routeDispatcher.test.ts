import { describe, expect, test } from 'bun:test'
import {
  DAEMON_ROUTE_STEP_NAMES,
  dispatchDaemonRoute,
  type RouteStep,
} from '../src/apps/daemon/routeDispatcher.js'
import { DAEMON_ROUTE_STEP_FACTORIES } from '../src/apps/daemon/routeSteps.js'

describe('daemon route dispatcher', () => {
  test('daemon route order manifest matches route step factory order', () => {
    expect(DAEMON_ROUTE_STEP_FACTORIES.map(factory => factory.name)).toEqual([...DAEMON_ROUTE_STEP_NAMES])
  })

  test('sensitive webhook and automation routes stay ordered before fallbacks', () => {
    const names = [...DAEMON_ROUTE_STEP_NAMES]
    expect(names.indexOf('public-webhook')).toBeLessThan(names.indexOf('generic-webhook'))
    expect(names.indexOf('generic-webhook')).toBeLessThan(names.indexOf('intel'))
    expect(names.indexOf('intel')).toBeLessThan(names.indexOf('workflow'))
    expect(names.indexOf('workflow')).toBeLessThan(names.indexOf('api-not-found'))
    expect(names.indexOf('api-not-found')).toBeLessThan(names.indexOf('static'))
  })

  test('returns the first non-null route response and stops evaluating later steps', async () => {
    const calls: string[] = []
    const response = new Response('matched', { status: 202 })
    const steps: RouteStep[] = [
      {
        name: 'fallthrough',
        handle: () => {
          calls.push('fallthrough')
          return null
        },
      },
      {
        name: 'matched',
        handle: () => {
          calls.push('matched')
          return response
        },
      },
      {
        name: 'after-match',
        handle: () => {
          calls.push('after-match')
          return new Response('late')
        },
      },
    ]

    const result = await dispatchDaemonRoute(steps)

    expect(result).toEqual({ name: 'matched', response })
    expect(calls).toEqual(['fallthrough', 'matched'])
  })

  test('treats undefined as a matched route for Bun-handled WebSocket upgrades', async () => {
    const calls: string[] = []
    const steps: RouteStep[] = [
      {
        name: 'websocket',
        handle: () => {
          calls.push('websocket')
          return undefined
        },
      },
      {
        name: 'api-fallback',
        handle: () => {
          calls.push('api-fallback')
          return new Response('not found', { status: 404 })
        },
      },
    ]

    const result = await dispatchDaemonRoute(steps)

    expect(result).toEqual({ name: 'websocket', response: undefined })
    expect(calls).toEqual(['websocket'])
  })

  test('returns null when every route falls through', async () => {
    const result = await dispatchDaemonRoute([
      { name: 'one', handle: () => null },
      { name: 'two', handle: async () => null },
    ])

    expect(result).toBeNull()
  })
})
