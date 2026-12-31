/**
 * Món của từng bill iPOS. Chỉ nhận khi các dòng cộng lại đúng tổng bill, nên số món và số doanh thu không thể kể hai chuyện khác nhau.
 */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import { AppError } from '../../errors/app-error.js'
import type { VenueScope } from '../venues/venue-config.js'

export interface ItemLine {
  lineNo: number
  /** Trống khi nguồn không có mã món. */
  itemCode: string
  itemName: string
  groupName: string | null
  unit: string | null
  quantity: number
  unitPriceVnd: number
  /** Đã trừ giảm giá riêng của món, chưa trừ giảm giá cả bill. */
  amountVnd: number
}
export interface BillLines {
  /** `Mã hoá đơn` đầy đủ, trùng `ipos_bills.code`. */
  code: string
  feeVnd: number
  /** Chỉ phần giảm cho cả bill. */
  discountVnd: number
  totalVnd: number
  lines: ItemLine[]
}

const WRITE_CHUNK = 500
/** iPOS làm tròn phí của từng món nên tổng có thể lệch 1 đồng. */
const ROUNDING_VND = 2

/** Dòng món còn khớp với bill: nhập lại D07 làm đổi tổng tiền thì món đã lưu không còn đúng với bill nữa. */
export const linesOfBillSql = (line: string, bill: string) =>
  `${line}.venue_id = ${bill}.venue_id AND ${line}.bill_code = ${bill}.code AND ${line}.bill_total_vnd = ${bill}.total_vnd`
/** Bill không có tiền món thì không có gì để thiếu. */
export const missingItemsSql = (bill: string) =>
  `(${bill}.gross_vnd > 0 AND NOT EXISTS (SELECT 1 FROM ipos_bill_lines AS item WHERE ${linesOfBillSql('item', bill)}))`

export const chunksOf = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / WRITE_CHUNK) }, (_, index) => items.slice(index * WRITE_CHUNK, (index + 1) * WRITE_CHUNK))

/** Chữ hiện cho người xem: chuẩn NFC, một dấu cách, cắt theo độ dài cột. */
export const cleanText = (value: unknown, limit: number): string =>
  (typeof value === 'string' || typeof value === 'number' ? String(value) : '').normalize('NFC').trim().replace(/\s+/g, ' ').slice(0, limit)

export const billMissing = (code: string) =>
  new AppError(422, 'IPOS_BILL_MISSING', `Bill ${code} chưa có hoặc đã khác tổng tiền. Hãy tải D07 của khoảng ngày này trước.`)

/** Ném 422 kèm mã bill đầu tiên bị lệch. */
export function assertLinesMatch(bills: readonly BillLines[]): void {
  for (const bill of bills) {
    const sum = bill.lines.reduce((total, line) => total + line.amountVnd, 0)
    if (Math.abs(sum + bill.feeVnd - bill.discountVnd - bill.totalVnd) >= ROUNDING_VND) {
      throw new AppError(422, 'IPOS_LINES_MISMATCH', `Bill ${bill.code}: các món cộng lại khác tổng bill. File có thể thiếu dòng, hãy xuất lại.`)
    }
  }
}

/** Xoá rồi ghi lại món của đúng các bill này. Gọi trong một transaction. */
export async function saveLines(
  connection: PoolConnection, scope: VenueScope, bills: readonly BillLines[],
): Promise<{ bills: number; lines: number }> {
  assertLinesMatch(bills)
  const totals = new Map(bills.map((bill) => [bill.code, bill.totalVnd]))
  const parts = chunksOf(bills.map((bill) => bill.code))
  for (const codes of parts) {
    const [rows] = await connection.query<(RowDataPacket & { code: string; total_vnd: string })[]>(
      'SELECT code, total_vnd FROM ipos_bills WHERE organization_id = ? AND venue_id = ? AND code IN (?)', [scope.organizationId, scope.venueId, codes])
    const known = new Map(rows.map((row) => [row.code, Number(row.total_vnd)]))
    for (const code of codes) if (known.get(code) !== totals.get(code)) throw billMissing(code)
  }
  for (const codes of parts) {
    await connection.query('DELETE FROM ipos_bill_lines WHERE organization_id = ? AND venue_id = ? AND bill_code IN (?)',
      [scope.organizationId, scope.venueId, codes])
  }
  const lines = bills.flatMap((bill) => bill.lines.map((line) => [scope.organizationId, scope.venueId, bill.code, line.lineNo, bill.totalVnd,
    line.itemCode, line.itemName, line.groupName, line.unit, line.quantity, line.unitPriceVnd, line.amountVnd]))
  for (const values of chunksOf(lines)) {
    await connection.query(
      `INSERT INTO ipos_bill_lines (organization_id, venue_id, bill_code, line_no, bill_total_vnd, item_code, item_name, group_name, unit,
         quantity, unit_price_vnd, amount_vnd) VALUES ?`, [values])
  }
  return { bills: bills.length, lines: lines.length }
}
