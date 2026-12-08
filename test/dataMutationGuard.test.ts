import { describe, expect, test } from 'bun:test'
import { isDataMutationRoute } from '../src/apps/daemon/routeAccessGuards.js'

// The data-mutation guard step (routeSteps.ts) requires the data_write permission
// only for routes isDataMutationRoute() matches. These mutations used to be omitted,
// so an analyst seat (no data_write) could reach them.
describe('isDataMutationRoute — previously-ungated mutations now require data_write', () => {
  const nowGated: Array<[string, string]> = [
    ['/api/content/abc-123', 'PATCH'],
    ['/api/content/abc-123', 'DELETE'],
    ['/api/content-calendar/42', 'PATCH'],
    ['/api/crm/backfill', 'POST'],
    ['/api/data/lead-dispositions/sync', 'POST'],
    ['/api/data/lead-dispositions/42', 'PATCH'],
  ]
  for (const [path, method] of nowGated) {
    test(`${method} ${path} is gated`, () => {
      expect(isDataMutationRoute(path, method)).toBe(true)
    })
  }

  test('existing CRM mutations still gated', () => {
    expect(isDataMutationRoute('/api/crm/contacts', 'POST')).toBe(true)
    expect(isDataMutationRoute('/api/crm/contacts/c1', 'PATCH')).toBe(true)
    expect(isDataMutationRoute('/api/crm/contacts/c1/merge', 'POST')).toBe(true)
    expect(isDataMutationRoute('/api/crm/deals/d1', 'PATCH')).toBe(true)
    expect(isDataMutationRoute('/api/crm/activities', 'POST')).toBe(true)
  })
})

describe('isDataMutationRoute — reads and owner-scoped routes stay ungated', () => {
  const ungated: Array<[string, string]> = [
    ['/api/content', 'GET'],
    ['/api/content/abc-123', 'GET'],
    ['/api/content-calendar', 'GET'],
    ['/api/data/lead-dispositions', 'GET'],
    ['/api/crm/contacts', 'GET'],
    // session delete is owner-scoped, not a workspace data_write
    ['/api/sessions/00000000-0000-0000-0000-000000000000', 'DELETE'],
    // unrelated route
    ['/api/health', 'GET'],
  ]
  for (const [path, method] of ungated) {
    test(`${method} ${path} is NOT gated`, () => {
      expect(isDataMutationRoute(path, method)).toBe(false)
    })
  }
})
