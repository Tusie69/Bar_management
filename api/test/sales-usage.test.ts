/** Việc 505, đợt 2 — phép tính thuần của phần trừ hàng đã bán. */
import { describe, expect, it } from 'vitest'

import { itemUsage, needsReview, salesCheck, type VenueSales } from '../src/modules/inventory/sales-usage.js'

const sales = (over: Partial<VenueSales> = {}): VenueSales => ({
  from: 100,
  sold: [
    { at: 200, variantId: 1, dish: 'Gin Tonic (Ly)', made: 28, recipeId: 10 },
    { at: 300, variantId: 2, dish: 'Khoai chiên (Phần)', made: 3, recipeId: null },
    { at: 400, variantId: 1, dish: 'Gin Tonic (Ly)', made: 1, recipeId: 11 },
  ],
  portions: new Map([[7, new Map([[10, 50_000], [11, 45_000]])]]),
  ...over,
})

describe('trừ hàng đã bán', () => {
  it('28 ly × 50 ml đúng bằng hai chai 700 ml; mỗi phần theo công thức lúc bán', () => {
    expect(itemUsage(sales(), 7).map((usage) => usage.milli)).toEqual([2 * 700_000, 45_000])
    expect(itemUsage(sales(), 8)).toEqual([])
  })

  it('khoảng giữa hai lần đếm chỉ đáng tin khi đã trừ từ đầu khoảng và mọi món bán đều có công thức', () => {
    expect(salesCheck(sales({ from: null }), 150, 250).check).toBe('OFF')
    expect(salesCheck(sales(), 20, 100).check).toBe('OFF')
    expect(salesCheck(sales(), 20, 250).check).toBe('PARTIAL')
    expect(salesCheck(sales(), 100, 250).check).toBe('FULL')
    expect(salesCheck(sales(), 200, 300)).toEqual({ check: 'MISSING', missing: ['Khoai chiên (Phần)'] })
    // Món thiếu công thức bán đúng lúc đếm lần trước thuộc khoảng trước.
    expect(salesCheck(sales(), 300, 500).check).toBe('FULL')
  })

  it('chưa trừ thì thiếu là bình thường; đã trừ đủ thì chỉ báo khi lệch vượt mức người đếm phân biệt được', () => {
    expect(needsReview(-700_000, 'OFF', 700, true)).toBe(false)
    expect(needsReview(1, 'OFF', 700, true)).toBe(true)
    expect(needsReview(-139_999, 'FULL', 700, true)).toBe(false)
    expect(needsReview(-140_000, 'FULL', 700, true)).toBe(true)
    expect(needsReview(139_999, 'FULL', 700, true)).toBe(false)
    expect(needsReview(-999, 'FULL', 1, false)).toBe(false)
    expect(needsReview(-1000, 'FULL', 1, false)).toBe(true)
    for (const check of ['PARTIAL', 'MISSING'] as const) {
      expect(needsReview(-700_000, check, 700, true)).toBe(false)
      expect(needsReview(700_000, check, 700, true)).toBe(true)
    }
  })
})
