import { describe, expect, it } from 'vitest'

import { parseGuestCountUpdate } from '../src/modules/reception/guest-count.route.js'

const valid = {
  businessDate: '2026-11-15',
  version: 3,
  arrivedBefore: 2,
  arrivedAfter: 0,
  arrivedTotal: 99,
}

describe('reception guest-count payload', () => {
  const parsed = {
    businessDate: valid.businessDate,
    expectedVersion: 3,
    arrivedBefore: 2,
    arrivedAfter: 0,
    arrivedTotal: 99,
  }

  it('accepts the three hand-typed non-negative integers', () => {
    expect(parseGuestCountUpdate(valid)).toEqual(parsed)
  })

  it('ignores the four booking counts an older web build still sends (now counted by the system)', () => {
    expect(
      parseGuestCountUpdate({ ...valid, bookedTables: 6, bookedGuests: 8, returningGuests: 1, newGuests: 7 }),
    ).toEqual(parsed)
  })

  it.each([
    { ...valid, arrivedTotal: -1 },
    { ...valid, arrivedBefore: 1.5 },
    { ...valid, arrivedAfter: '' },
    { ...valid, version: '3' },
    { ...valid, arrivedTotal: undefined },
    { businessDate: valid.businessDate, version: 3, arrivedBefore: 2, arrivedAfter: 0 },
  ])('rejects invalid or missing values', (payload) => {
    expect(() => parseGuestCountUpdate(payload)).toThrow()
  })

  it('rejects unknown fields so updates remain atomic and explicit', () => {
    expect(() => parseGuestCountUpdate({ ...valid, partySize: 10 })).toThrow()
  })
})
