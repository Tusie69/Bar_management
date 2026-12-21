import { describe, expect, it } from 'vitest'

import { parseGuestCountUpdate } from '../src/modules/reception/guest-count.route.js'

const valid = {
  businessDate: '2026-11-15',
  version: 3,
  arrivedBefore: 2,
  arrivedAfter: 0,
}

describe('reception guest-count payload', () => {
  const parsed = {
    businessDate: valid.businessDate,
    expectedVersion: 3,
    arrivedBefore: 2,
    arrivedAfter: 0,
  }

  it('accepts the two hand-typed non-negative integers (total is computed, 12/12/2026)', () => {
    expect(parseGuestCountUpdate(valid)).toEqual(parsed)
  })

  it('ignores the total and four booking counts an older web build still sends', () => {
    expect(
      parseGuestCountUpdate({
        ...valid, arrivedTotal: 99, bookedTables: 6, bookedGuests: 8, returningGuests: 1, newGuests: 7,
      }),
    ).toEqual(parsed)
  })

  it.each([
    { ...valid, arrivedBefore: -1 },
    { ...valid, arrivedBefore: 1.5 },
    { ...valid, arrivedAfter: '' },
    { ...valid, version: '3' },
    { ...valid, arrivedAfter: undefined },
    { businessDate: valid.businessDate, version: 3, arrivedBefore: 2 },
    { ...valid, arrivedBefore: 4_294_967_295, arrivedAfter: 1 },
  ])('rejects invalid or missing values', (payload) => {
    expect(() => parseGuestCountUpdate(payload)).toThrow()
  })

  it('21/12/2026: accepts hand-typed Bàn out / Bàn hủy, and leaves them out when not sent', () => {
    expect(parseGuestCountUpdate({ ...valid, outTables: 4, cancelledTables: 0 })).toEqual({
      ...parsed, manual: { outTables: 4, cancelledTables: 0 },
    })
    expect(parseGuestCountUpdate({ ...valid, outTables: 4 })).toEqual({ ...parsed, manual: { outTables: 4 } })
    for (const bad of [-1, 1.5, '2', null, 4_294_967_296]) {
      expect(() => parseGuestCountUpdate({ ...valid, outTables: bad })).toThrow()
      expect(() => parseGuestCountUpdate({ ...valid, cancelledTables: bad })).toThrow()
    }
  })

  it('21/12/2026: nhận số tự điền của mọi ô trong `manual`, từ chối ô lạ hoặc số sai', () => {
    const manual = { bookedTables: 3, reservedTables: 0, inUseTables: 12 }
    expect(parseGuestCountUpdate({ ...valid, manual })).toEqual({ ...parsed, manual })
    for (const bad of [null, [], 3, { arrivedBefore: 1 }, { newGuests: -1 }, { newGuests: '2' }]) {
      if (bad === null) expect(parseGuestCountUpdate({ ...valid, manual: bad })).toEqual(parsed)
      else expect(() => parseGuestCountUpdate({ ...valid, manual: bad })).toThrow()
    }
  })

  it('rejects unknown fields so updates remain atomic and explicit', () => {
    expect(() => parseGuestCountUpdate({ ...valid, partySize: 10 })).toThrow()
  })
})
