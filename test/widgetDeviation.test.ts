import { describe, expect, test } from 'bun:test'
import {
  DEVIATION_LIMIT,
  DEVIATION_MAP_MAX,
  OFFTOPIC_SENTINEL,
  deviationKey,
  isInCooldown,
  isOffTopicReply,
  recordOffTopic,
  recordOnTopic,
  replyBody,
  safePositiveCap,
} from '../src/apps/daemon/routes/widgetChat.js'

type DeviationState = { consecutive: number; cooldownUntil: number }
const NOW = 1_000_000

function freshMap() {
  return new Map<string, DeviationState>()
}

describe('widget deviation state machine', () => {
  test('on-topic resets the consecutive counter', () => {
    const map = freshMap()
    const key = deviationKey('acme', '1.2.3.4')
    recordOffTopic(map, key, NOW)
    recordOffTopic(map, key, NOW)
    expect(map.get(key)?.consecutive).toBe(2)
    recordOnTopic(map, key)
    expect(map.has(key)).toBe(false)
    // After a reset, the next off-topic starts the count over at 1.
    expect(recordOffTopic(map, key, NOW).count).toBe(1)
  })

  test(`stays out of cooldown for ${DEVIATION_LIMIT - 1} consecutive deviations`, () => {
    const map = freshMap()
    const key = deviationKey('acme', '1.2.3.4')
    let last = { count: 0, enteredCooldown: false }
    for (let i = 0; i < DEVIATION_LIMIT - 1; i++) last = recordOffTopic(map, key, NOW)
    expect(last.count).toBe(DEVIATION_LIMIT - 1)
    expect(last.enteredCooldown).toBe(false)
    expect(isInCooldown(map, key, NOW)).toBe(false)
  })

  test(`${DEVIATION_LIMIT}th consecutive deviation arms cooldown`, () => {
    const map = freshMap()
    const key = deviationKey('acme', '1.2.3.4')
    let last = { count: 0, enteredCooldown: false }
    for (let i = 0; i < DEVIATION_LIMIT; i++) last = recordOffTopic(map, key, NOW)
    expect(last.count).toBe(DEVIATION_LIMIT)
    expect(last.enteredCooldown).toBe(true)
    expect(isInCooldown(map, key, NOW)).toBe(true)
    // Still cooled down right up to the boundary.
    expect(isInCooldown(map, key, NOW + 30 * 60_000)).toBe(true)
  })

  test('cooldown lazily expires and resets the entry', () => {
    const map = freshMap()
    const key = deviationKey('acme', '1.2.3.4')
    for (let i = 0; i < DEVIATION_LIMIT; i++) recordOffTopic(map, key, NOW)
    const past = NOW + 30 * 60_000 + 1
    expect(isInCooldown(map, key, past)).toBe(false)
    // Lazy expiry must have deleted the entry — a fresh start.
    expect(map.has(key)).toBe(false)
  })

  test('cooldown is per (client, ip)', () => {
    const map = freshMap()
    const a = deviationKey('acme', '1.2.3.4')
    const b = deviationKey('acme', '9.9.9.9')
    for (let i = 0; i < DEVIATION_LIMIT; i++) recordOffTopic(map, a, NOW)
    expect(isInCooldown(map, a, NOW)).toBe(true)
    expect(isInCooldown(map, b, NOW)).toBe(false)
  })

  test('isInCooldown is false for an unknown key', () => {
    const map = freshMap()
    expect(isInCooldown(map, deviationKey('acme', '0.0.0.0'), NOW)).toBe(false)
  })
})

describe('off-topic sentinel parsing', () => {
  test('bare sentinel is off-topic', () => {
    expect(isOffTopicReply(OFFTOPIC_SENTINEL)).toBe(true)
  })

  test('header-prefixed sentinel (runAgent final shape) is off-topic', () => {
    expect(replyBody(`## Website visitor assistant\n\n${OFFTOPIC_SENTINEL}`)).toBe(OFFTOPIC_SENTINEL)
    expect(isOffTopicReply(replyBody(`## Website visitor assistant\n\n${OFFTOPIC_SENTINEL}`))).toBe(true)
  })

  // The model may not emit the token cleanly. Any appearance of it means the
  // model signalled off-topic; treating these as on-topic would (a) leak the
  // raw token to the visitor and (b) reset the deviation counter, defeating the
  // cooldown. So substring matches are off-topic.
  test('sentinel with trailing text is off-topic', () => {
    expect(isOffTopicReply(`${OFFTOPIC_SENTINEL} sorry, I can only help with our services.`)).toBe(true)
  })

  test('sentinel with leading text is off-topic', () => {
    expect(isOffTopicReply(`Hmm, ${OFFTOPIC_SENTINEL}`)).toBe(true)
  })

  test('a normal answer (no token) is on-topic', () => {
    expect(isOffTopicReply("We're open 9–5 Monday through Friday.")).toBe(false)
  })

  test('a clarification question is on-topic', () => {
    expect(isOffTopicReply("Happy to help with a quote — what's your name and email?")).toBe(false)
  })

  test('replyBody strips the agent header from a normal final reply', () => {
    expect(replyBody('## Website visitor assistant\n\nWe install hardwood floors.')).toBe(
      'We install hardwood floors.',
    )
  })

  test('replyBody leaves a headerless (clarification) reply intact', () => {
    expect(replyBody('What city are you in?')).toBe('What city are you in?')
  })
})

describe('safePositiveCap — NaN-safe monthly-cap floor', () => {
  test('a finite positive value passes through', () => {
    expect(safePositiveCap(50, 25)).toBe(50)
  })
  test('NaN falls back (a malformed env var must never disable the cap)', () => {
    expect(safePositiveCap(Number.NaN, 25)).toBe(25)
  })
  test('zero and negatives fall back', () => {
    expect(safePositiveCap(0, 25)).toBe(25)
    expect(safePositiveCap(-5, 25)).toBe(25)
  })
  test('Infinity falls back (not finite)', () => {
    expect(safePositiveCap(Number.POSITIVE_INFINITY, 25)).toBe(25)
  })
})

describe('deviation map overflow guard (bounded growth)', () => {
  test('a NEW key at capacity clears the map, then starts fresh at 1', () => {
    const map = new Map<string, { consecutive: number; cooldownUntil: number }>()
    for (let i = 0; i < DEVIATION_MAP_MAX; i++) {
      map.set(`seed:${i}`, { consecutive: 1, cooldownUntil: 0 })
    }
    expect(map.size).toBe(DEVIATION_MAP_MAX)
    const r = recordOffTopic(map, deviationKey('newco', '9.9.9.9'), 1_000)
    // overflow guard wiped the map, so only the fresh key remains at count 1
    expect(map.size).toBe(1)
    expect(r.count).toBe(1)
    expect(map.has(deviationKey('newco', '9.9.9.9'))).toBe(true)
  })

  test('an EXISTING key at capacity increments without clearing (the !has guard)', () => {
    const map = new Map<string, { consecutive: number; cooldownUntil: number }>()
    const key = deviationKey('co', '1.1.1.1')
    map.set(key, { consecutive: 3, cooldownUntil: 0 })
    for (let i = 0; i < DEVIATION_MAP_MAX - 1; i++) {
      map.set(`seed:${i}`, { consecutive: 1, cooldownUntil: 0 })
    }
    expect(map.size).toBe(DEVIATION_MAP_MAX)
    const r = recordOffTopic(map, key, 1_000)
    // already present → no clear; count advances normally
    expect(map.size).toBe(DEVIATION_MAP_MAX)
    expect(r.count).toBe(4)
  })
})
