/**
 * Việc 505 — phép tính của sổ kho. Thuần, không đọc database.
 *
 *   đáng lẽ còn = lần đếm gần nhất + nhập − hao/xuất khác
 *   lệch        = đếm được − đáng lẽ còn
 *
 * Mọi số lượng ở đây là PHẦN NGHÌN đơn vị gốc (1 ml = 1000), luôn là số nguyên. Lệch luôn được tính lại từ sổ, nên phiếu ghi
 * bổ sung tự sửa đúng số lệch cũ.
 */
export type StockLevel = 'UNKNOWN' | 'OUT' | 'LOW' | 'OK'
export type CountCycle = 'SHIFT' | 'WEEK'

export interface CountPoint { lineId: number; at: number; milli: number }
/** `milli` dương là hàng vào, âm là hàng ra. */
export interface Movement { at: number; milli: number }

export interface StockLedger {
  /** `null`: chưa đếm đầu kỳ, nên không có mốc nào để tính. */
  estimateMilli: number | null
  /** Theo thời gian. Lần đếm đầu tiên là mốc, chưa có gì để so nên không có số lệch. */
  counts: { lineId: number; expectedMilli: number | null; varianceMilli: number | null }[]
}

export function stockLedger(counts: readonly CountPoint[], movements: readonly Movement[]): StockLedger {
  // Cùng mốc thời gian thì hàng đã nằm trong lần đếm đó: xử lý phiếu trước lần đếm.
  const ordered = [...movements].sort((a, b) => a.at - b.at)
  let next = 0
  const points = [...counts].sort((a, b) => a.at - b.at || a.lineId - b.lineId)
  const until = (at: number) => {
    let sum = 0
    for (; next < ordered.length && ordered[next]!.at <= at; next += 1) sum += ordered[next]!.milli
    return sum
  }
  const result = points.map((count, index) => {
    const moved = until(count.at)
    const previous = points[index - 1]
    const expectedMilli = previous ? previous.milli + moved : null
    return { lineId: count.lineId, expectedMilli, varianceMilli: expectedMilli === null ? null : count.milli - expectedMilli }
  })
  const last = points.at(-1)
  return { estimateMilli: last ? last.milli + until(Number.POSITIVE_INFINITY) : null, counts: result }
}

/** Số theo đơn vị chứa (chai, lon), tối đa ba số lẻ, đổi ra phần nghìn đơn vị gốc. */
export function milliFromUnits(units: number, unitContent: number): number {
  return Math.round(units * 1000) * unitContent
}

export function unitsFromMilli(milli: number, unitContent: number): number {
  return Math.round(milli / unitContent) / 1000
}

export function stockLevel(estimateMilli: number | null, minMilli: number | null): StockLevel {
  if (estimateMilli === null) return 'UNKNOWN'
  if (estimateMilli <= 0) return 'OUT'
  return minMilli !== null && estimateMilli <= minMilli ? 'LOW' : 'OK'
}

/** Đến hạn đếm: nhóm đắt mỗi ngày kinh doanh, phần còn lại sau bảy ngày. Chưa đếm lần nào thì luôn đến hạn. */
export function countDue(cycle: CountCycle, lastCountDate: string | null, today: string): boolean {
  if (lastCountDate === null) return true
  const days = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${lastCountDate}T00:00:00Z`)) / 86_400_000
  return days >= (cycle === 'SHIFT' ? 1 : 7)
}

/** Giá nhập gần nhất trên một đơn vị chứa, trước VAT. Hàng tặng (0 đồng) không làm giá về 0. */
export function latestUnitPriceVnd(
  receipts: readonly { at: number; documentId: number; milli: number; amountVnd: number }[], unitContent: number,
): number | null {
  const paid = receipts.filter((receipt) => receipt.amountVnd > 0)
    .sort((a, b) => b.at - a.at || b.documentId - a.documentId)[0]
  return paid ? Math.round(paid.amountVnd / (paid.milli / (unitContent * 1000))) : null
}
