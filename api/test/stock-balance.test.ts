/** Việc 505 — phép tính của sổ kho, chạy không cần MySQL. */
import { describe, expect, it } from 'vitest'

import {
  countDue, latestUnitPriceVnd, milliFromUnits, stockLedger, stockLevel, unitsFromMilli,
} from '../src/modules/inventory/stock-balance.js'
import { combineInventories, type VenueInventory } from '../src/modules/inventory/combined-inventory.js'

const bottles = (units: number) => milliFromUnits(units, 700)

describe('tồn đáng lẽ còn', () => {
  it('đầu kỳ 10 chai, nhập 6, hao 1, đếm 7 nguyên và 0,4: thiếu 7,6 chai', () => {
    const ledger = stockLedger(
      [{ lineId: 1, at: 100, milli: bottles(10) }, { lineId: 2, at: 400, milli: bottles(7.4) }],
      [{ at: 200, milli: bottles(6) }, { at: 300, milli: -bottles(1) }],
    )
    expect(ledger.counts).toEqual([
      { lineId: 1, expectedMilli: null, varianceMilli: null },
      { lineId: 2, expectedMilli: bottles(15), varianceMilli: -bottles(7.6) },
    ])
    expect(unitsFromMilli(ledger.estimateMilli!, 700)).toBe(7.4)
  })

  it('chưa đếm lần nào thì không đoán tồn, kể cả khi đã có phiếu nhập', () => {
    expect(stockLedger([], [{ at: 1, milli: bottles(6) }])).toEqual({ estimateMilli: null, counts: [] })
  })

  it('phiếu trước lần đếm đầu kỳ đã nằm trong lần đếm đó, không cộng lại', () => {
    expect(stockLedger([{ lineId: 1, at: 10, milli: 5000 }], [{ at: 5, milli: 9000 }]).estimateMilli).toBe(5000)
  })

  it('phiếu bổ sung đúng mốc lần đếm: giải thích số lệch cũ, không cộng vào tồn hiện tại', () => {
    const counts = [{ lineId: 1, at: 10, milli: 5000 }, { lineId: 2, at: 20, milli: 11_000 }]
    expect(stockLedger(counts, []).counts[1]!.varianceMilli).toBe(6000)
    const late = stockLedger(counts, [{ at: 20, milli: 6000 }])
    expect(late.counts[1]!.varianceMilli).toBe(0)
    expect(late.estimateMilli).toBe(11_000)
  })

  it('không phụ thuộc thứ tự dữ liệu đọc lên', () => {
    const counts = [{ lineId: 2, at: 20, milli: 4000 }, { lineId: 1, at: 10, milli: 5000 }]
    const movements = [{ at: 25, milli: 1000 }, { at: 15, milli: -1000 }]
    const ledger = stockLedger(counts, movements)
    expect(ledger.estimateMilli).toBe(5000)
    expect(ledger.counts.map((line) => [line.lineId, line.varianceMilli])).toEqual([[1, null], [2, 0]])
  })
})

describe('đơn vị, mức cảnh báo và nhịp đếm', () => {
  it('đổi phần mười chai ra số nguyên, không lệch số thập phân', () => {
    expect(milliFromUnits(0.1, 700) * 3).toBe(milliFromUnits(0.3, 700))
    expect(milliFromUnits(2.345, 1000)).toBe(2_345_000)
    expect(unitsFromMilli(milliFromUnits(8.2, 750), 750)).toBe(8.2)
  })

  it('mức tồn', () => {
    expect(stockLevel(null, 1000)).toBe('UNKNOWN')
    expect(stockLevel(0, null)).toBe('OUT')
    expect(stockLevel(-5, 1000)).toBe('OUT')
    expect(stockLevel(1000, 1000)).toBe('LOW')
    expect(stockLevel(1001, 1000)).toBe('OK')
    expect(stockLevel(1, null)).toBe('OK')
  })

  it('nhóm đắt đến hạn mỗi ca, phần còn lại sau bảy ngày', () => {
    expect(countDue('SHIFT', '2026-12-25', '2026-12-25')).toBe(false)
    expect(countDue('SHIFT', '2026-12-24', '2026-12-25')).toBe(true)
    expect(countDue('WEEK', '2026-12-26', '2027-01-01')).toBe(false)
    expect(countDue('WEEK', '2026-12-25', '2027-01-01')).toBe(true)
    expect(countDue('WEEK', null, '2027-01-01')).toBe(true)
  })

  it('giá nhập gần nhất tính theo đơn vị chứa, bỏ qua hàng tặng', () => {
    expect(latestUnitPriceVnd([
      { at: 1, documentId: 1, milli: bottles(2), amountVnd: 1_000_000 },
      { at: 3, documentId: 3, milli: bottles(1), amountVnd: 0 },
      { at: 2, documentId: 2, milli: bottles(3), amountVnd: 1_600_000 },
    ], 700)).toBe(533_333)
    expect(latestUnitPriceVnd([], 700)).toBeNull()
  })
})

describe('gộp các quán', () => {
  const venue = (venueId: number, code: string, name: string, estimate: number | null, unitContent = 700): VenueInventory => ({
    venueId, venueName: `Quán ${venueId}`, salesDeducted: venueId === 1,
    items: [{
      id: venueId, code, name, category: 'Gin', baseUnit: 'ML', unitName: 'Chai', unitContent, level: 'OK', estimate, openVariances: 1,
    }],
  })

  it('cộng theo mã hàng', () => {
    const result = combineInventories([venue(1, 'GIN-BOMBAY', 'Gin Bombay', 8.2), venue(11, 'GIN-BOMBAY', 'Gin Bombay', 7.4)])
    expect(result.rows).toHaveLength(1)
    expect(result.rows[0]).toMatchObject({ code: 'GIN-BOMBAY', total: 15.6, unitConflict: false })
    expect(result.rows[0]!.venues.map((cell) => [cell.venueId, cell.estimate])).toEqual([[1, 8.2], [11, 7.4]])
    expect(result.openVariances).toBe(2)
  })

  it('một quán chưa trừ hàng đã bán thì cả bảng phải nói là chưa trừ', () => {
    expect(combineInventories([venue(1, 'A', 'A', 8)]).salesDeducted).toBe(true)
    expect(combineInventories([venue(1, 'A', 'A', 8), venue(11, 'A', 'A', 2)]).salesDeducted).toBe(false)
    expect(combineInventories([]).salesDeducted).toBe(false)
  })

  it('quán chưa đếm hoặc khác dung tích thì không ra tổng', () => {
    expect(combineInventories([venue(1, 'A', 'A', 8), venue(11, 'A', 'A', null)]).rows[0]!.total).toBeNull()
    expect(combineInventories([venue(1, 'A', 'A', 8), venue(11, 'A', 'A', 2, 750)]).rows[0])
      .toMatchObject({ total: null, unitConflict: true })
  })

  it('trùng tên khác mã được nêu ra, không tự gộp', () => {
    const result = combineInventories([venue(1, 'BOMBAY', 'Gin Bombay', 1), venue(11, 'GIN-BOMBAY', 'gin  bombay', 2)])
    expect(result.rows).toHaveLength(2)
    expect(result.sameNameCodes).toEqual([['BOMBAY', 'GIN-BOMBAY']])
  })
})
