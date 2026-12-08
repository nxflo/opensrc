import { describe, expect, test } from 'bun:test'
import { sanitizeWidgetConfig } from '../src/core/auth/workspaces.js'

// sanitizeWidgetConfig is the trust boundary for tenant-supplied widget config,
// including the new booking sub-config. These assert the booking caps + the same
// fence-neutralization the chat instructions get.
describe('sanitizeWidgetConfig — booking sub-config', () => {
  test('absent booking → omitted', () => {
    expect(sanitizeWidgetConfig({ enabled: true }).booking).toBeUndefined()
  })

  test('enabled coerced to strict boolean; days clamped 1–60', () => {
    expect(sanitizeWidgetConfig({ booking: { enabled: 'yes' } }).booking?.enabled).toBe(false)
    expect(sanitizeWidgetConfig({ booking: { enabled: true, days: 999 } }).booking?.days).toBe(60)
    expect(sanitizeWidgetConfig({ booking: { enabled: true, days: 0 } }).booking?.days).toBe(1)
    expect(sanitizeWidgetConfig({ booking: { enabled: true, days: 'x' } }).booking?.days).toBe(14)
  })

  test('windows: trimmed, empties dropped, capped to 12, label ≤40 chars', () => {
    const windows = Array.from({ length: 20 }, (_, i) => `  window ${i}  `)
    const out = sanitizeWidgetConfig({ booking: { enabled: true, windows } }).booking?.windows
    expect(out?.length).toBe(12)
    expect(out?.[0]).toBe('window 0')
    const longLabel = sanitizeWidgetConfig({ booking: { enabled: true, windows: ['a'.repeat(100)] } }).booking?.windows?.[0]
    expect(longLabel?.length).toBe(40)
    expect(sanitizeWidgetConfig({ booking: { enabled: true, windows: ['', '  ', 'ok'] } }).booking?.windows).toEqual(['ok'])
  })

  test('instructions: triple-quote / code fences neutralized, ≤1000 chars', () => {
    const out = sanitizeWidgetConfig({ booking: { enabled: true, instructions: 'safe """ break ``` out' } }).booking?.instructions
    expect(out).not.toContain('"""')
    expect(out).not.toContain('```')
    const long = sanitizeWidgetConfig({ booking: { enabled: true, instructions: 'x'.repeat(5000) } }).booking?.instructions
    expect(long?.length).toBe(1000)
  })

  test('notifyEmail: valid kept (lowercased), invalid dropped', () => {
    expect(sanitizeWidgetConfig({ booking: { enabled: true, notifyEmail: 'Shop@Biz.com' } }).booking?.notifyEmail).toBe('shop@biz.com')
    expect(sanitizeWidgetConfig({ booking: { enabled: true, notifyEmail: 'not-an-email' } }).booking?.notifyEmail).toBeUndefined()
  })

  test('dropoffLocation clamped ≤200', () => {
    const loc = sanitizeWidgetConfig({ booking: { enabled: true, dropoffLocation: 'a'.repeat(500) } }).booking?.dropoffLocation
    expect(loc?.length).toBe(200)
  })

  test('mode: defaults to dropoff; onsite accepted; anything else → dropoff (server-authoritative)', () => {
    expect(sanitizeWidgetConfig({ booking: { enabled: true } }).booking?.mode).toBe('dropoff')
    expect(sanitizeWidgetConfig({ booking: { enabled: true, mode: 'onsite' } }).booking?.mode).toBe('onsite')
    expect(sanitizeWidgetConfig({ booking: { enabled: true, mode: 'dropoff' } }).booking?.mode).toBe('dropoff')
    expect(sanitizeWidgetConfig({ booking: { enabled: true, mode: 'OnSite' } }).booking?.mode).toBe('dropoff')
    expect(sanitizeWidgetConfig({ booking: { enabled: true, mode: 'hacked' } }).booking?.mode).toBe('dropoff')
    expect(sanitizeWidgetConfig({ booking: { enabled: true, mode: 42 } }).booking?.mode).toBe('dropoff')
  })
})
