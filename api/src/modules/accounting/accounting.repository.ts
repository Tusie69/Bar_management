/**
 * Số liệu cho Kế toán của một quán (Q47, Q48). Chỉ đọc.
 *
 * Doanh thu chỉ tính bill `PAID` và trừ tiền hoàn từng món, cùng luật với `reports/report.repository.ts`. Không câu trả lời nào ở đây có tên hay
 * số điện thoại khách: kế toán không cần, mà file xuất ra thì đi khỏi hệ thống.
 */
import type { RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { netBillSql, netCapturedSql, refundedSql } from '../bills/refund-sql.js'
import { dailyReconciliation } from '../reports/report.repository.js'

type Scope = Pick<AuthenticatedActor, 'organizationId' | 'venueId'>
export interface DateRange { from: string; to: string }

type Amount = string | number | null

/** Thà báo lỗi còn hơn đưa kế toán một con số đã bị làm tròn âm thầm. */
function vnd(value: Amount): number {
  const parsed = Number(value ?? 0)
  if (!Number.isSafeInteger(parsed)) throw new AppError(500, 'REPORT_AMOUNT_UNREADABLE', 'Không đọc được số tiền trong báo cáo.')
  return parsed
}
const dateOnly = (value: Date | string) => (value instanceof Date ? value.toISOString() : String(value)).slice(0, 10)
const instant = (value: Date | string | null) => (value === null ? null : (value instanceof Date ? value : new Date(`${value}Z`)).toISOString())
const values = (scope: Scope, { from, to }: DateRange) => [scope.organizationId, scope.venueId, from, to]

interface DayRow extends RowDataPacket {
  business_date: Date | string; bills: Amount; subtotal: Amount; vat: Amount; rounding: Amount; total: Amount
}
interface MethodRow extends RowDataPacket { business_date: Date | string; method: string; amount: Amount }

/** Từng ngày có bill đã thu. `methods` là tiền đã nhận theo hình thức, xếp theo ngày của bill. */
export async function accountingRevenue(scope: Scope, range: DateRange) {
  const [days] = await databasePool.execute<DayRow[]>(
    `SELECT b.business_date, COUNT(*) AS bills, SUM(${netBillSql('b', 'subtotal_vnd')}) AS subtotal, SUM(${netBillSql('b', 'vat_vnd')}) AS vat,
            SUM(${netBillSql('b', 'rounding_adjustment_vnd')}) AS rounding, SUM(${netBillSql('b')}) AS total
       FROM bills AS b
      WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date BETWEEN ? AND ? AND b.status = 'PAID'
      GROUP BY business_date ORDER BY business_date`, values(scope, range))
  const [methods] = await databasePool.execute<MethodRow[]>(
    `SELECT b.business_date, p.method, SUM(${netCapturedSql('p')}) AS amount
       FROM bills AS b
       JOIN bill_payments AS p ON p.venue_id = b.venue_id AND p.bill_id = b.id AND p.status = 'CAPTURED'
      WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date BETWEEN ? AND ? AND b.status = 'PAID'
      GROUP BY b.business_date, p.method`, values(scope, range))
  return {
    range,
    /** Hình thức thật có trong khoảng này, nên thêm hình thức mới ở phần thu tiền thì báo cáo tự có cột. */
    methods: [...new Set(methods.map((row) => row.method))].sort(),
    days: days.map((row) => {
      const businessDate = dateOnly(row.business_date)
      return {
        businessDate, paidBills: Number(row.bills), subtotalVnd: vnd(row.subtotal), vatVnd: vnd(row.vat),
        roundingVnd: vnd(row.rounding), totalVnd: vnd(row.total),
        methods: Object.fromEntries(methods.filter((item) => dateOnly(item.business_date) === businessDate)
          .map((item) => [item.method, vnd(item.amount)])),
      }
    }),
  }
}

interface BillRow extends RowDataPacket {
  id: string; bill_code: string; business_date: Date | string; status: string; table_codes: string | null
  vat_rate_basis_points: number; subtotal_vnd: Amount; vat_vnd: Amount; rounding_adjustment_vnd: Amount; total_vnd: Amount
  refunded_vnd: Amount
  closed_at: Date | string; closed_by: string; paid_at: Date | string | null; paid_by: string | null; method: string | null
}

/**
 * Mọi bill trong khoảng, kể cả bill chưa thu và bill đã hủy, để số bill không bị hụt mà không ai biết vì sao. Bill đã thu ghi số sau
 * khi trừ `refundedVnd` (hoàn tiền từng món), nên cộng các bill lại đúng bằng dòng doanh thu của ngày.
 */
export async function accountingBills(scope: Scope, range: DateRange) {
  const [rows] = await databasePool.execute<BillRow[]>(
    `SELECT b.id, b.bill_code, b.business_date, b.status, b.vat_rate_basis_points, ${netBillSql('b', 'subtotal_vnd')} AS subtotal_vnd,
            ${netBillSql('b', 'vat_vnd')} AS vat_vnd, ${netBillSql('b', 'rounding_adjustment_vnd')} AS rounding_adjustment_vnd,
            ${netBillSql('b')} AS total_vnd, ${refundedSql('b')} AS refunded_vnd, b.closed_at, cu.display_name AS closed_by, b.paid_at,
            pu.display_name AS paid_by, p.method,
            (SELECT GROUP_CONCAT(DISTINCT dt.code ORDER BY dt.code SEPARATOR ', ')
               FROM table_allocations AS ta
               JOIN dining_tables AS dt ON dt.venue_id = ta.venue_id AND dt.id = ta.table_id
              WHERE ta.venue_id = b.venue_id AND ta.visit_id = b.visit_id AND ta.kind = 'USAGE') AS table_codes
       FROM bills AS b
       JOIN users AS cu ON cu.id = b.closed_by_user_id
       LEFT JOIN users AS pu ON pu.id = b.paid_by_user_id
       LEFT JOIN bill_payments AS p ON p.venue_id = b.venue_id AND p.bill_id = b.id AND p.status = 'CAPTURED'
      WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date BETWEEN ? AND ?
      ORDER BY b.business_date, b.daily_seq, b.id`, values(scope, range))
  return {
    range,
    bills: rows.map((row) => ({
      billId: Number(row.id), billCode: row.bill_code, businessDate: dateOnly(row.business_date), status: row.status,
      tables: row.table_codes ?? '', vatRateBasisPoints: Number(row.vat_rate_basis_points),
      subtotalVnd: vnd(row.subtotal_vnd), vatVnd: vnd(row.vat_vnd), roundingVnd: vnd(row.rounding_adjustment_vnd),
      totalVnd: vnd(row.total_vnd), refundedVnd: vnd(row.refunded_vnd), closedAt: instant(row.closed_at), closedBy: row.closed_by,
      paidAt: instant(row.paid_at), paidBy: row.paid_by, method: row.method,
    })),
  }
}

interface LineRow extends RowDataPacket {
  item_name: string; variant_display_name: string; quantity: number; unit_price_vnd: Amount
  refunded: number | string
}

export async function accountingBillLines(scope: Scope, billId: number) {
  const [bills] = await databasePool.execute<RowDataPacket[]>(
    'SELECT id FROM bills WHERE organization_id = ? AND venue_id = ? AND id = ?', [scope.organizationId, scope.venueId, billId])
  if (!bills.length) throw new AppError(404, 'BILL_NOT_FOUND', 'Không tìm thấy bill này ở quán của bạn.')
  const [rows] = await databasePool.execute<LineRow[]>(
    `SELECT bl.item_name, bl.variant_display_name, bl.quantity, bl.unit_price_vnd,
            (SELECT IFNULL(SUM(rfl.quantity), 0) FROM bill_refund_lines AS rfl JOIN bills AS b ON b.id = bl.bill_id AND b.status = 'PAID'
              WHERE rfl.bill_line_id = bl.id) AS refunded
       FROM bill_lines AS bl
      WHERE bl.organization_id = ? AND bl.venue_id = ? AND bl.bill_id = ? ORDER BY bl.line_no`,
    [scope.organizationId, scope.venueId, billId])
  return {
    billId,
    lines: rows.map((row) => {
      const refundedQuantity = Number(row.refunded)
      const quantity = Number(row.quantity) - refundedQuantity
      return {
        itemName: row.item_name, variantName: row.variant_display_name, quantity, refundedQuantity,
        unitPriceVnd: vnd(row.unit_price_vnd), amountVnd: quantity * vnd(row.unit_price_vnd),
      }
    }),
  }
}

interface ReceiptRow extends RowDataPacket {
  document_id: string; line_no: number; business_date: Date | string; created_at: Date | string; created_by: string
  supplier_name: string | null; voided_at: Date | string | null; void_reason: string | null; code: string; name: string
  category: string; unit_name: string; unit_content: number; quantity_milli: string; amount_vnd: Amount
}

/** Từng dòng của phiếu nhập. Thành tiền là trước VAT, đúng như thủ kho ghi. */
export async function accountingReceipts(scope: Scope, range: DateRange) {
  const [rows] = await databasePool.execute<ReceiptRow[]>(
    `SELECT d.id AS document_id, l.line_no, d.business_date, d.created_at, u.display_name AS created_by, d.supplier_name,
            d.voided_at, d.void_reason, i.code, i.name, i.category, i.unit_name, i.unit_content, l.quantity_milli, l.amount_vnd
       FROM stock_documents AS d
       JOIN stock_document_lines AS l ON l.venue_id = d.venue_id AND l.document_id = d.id
       JOIN stock_items AS i ON i.venue_id = l.venue_id AND i.id = l.item_id
       JOIN users AS u ON u.id = d.created_by_user_id
      WHERE d.organization_id = ? AND d.venue_id = ? AND d.business_date BETWEEN ? AND ? AND d.kind = 'RECEIPT'
      ORDER BY d.business_date, d.id, l.line_no`, values(scope, range))
  return {
    range,
    lines: rows.map((row) => ({
      documentId: Number(row.document_id), lineNo: Number(row.line_no), businessDate: dateOnly(row.business_date),
      createdAt: instant(row.created_at), createdBy: row.created_by, supplierName: row.supplier_name,
      isVoided: row.voided_at !== null, voidReason: row.void_reason, itemCode: row.code, itemName: row.name,
      category: row.category, unitName: row.unit_name,
      quantity: Math.round(Number(row.quantity_milli) / Number(row.unit_content)) / 1000, amountVnd: vnd(row.amount_vnd),
    })),
  }
}

/** Cùng số với màn Đối soát của Admin; tên nhóm khách khu Social được thay bằng chữ chung. */
export async function accountingReconciliation(actor: AuthenticatedActor, date: string) {
  const result = await dailyReconciliation(actor, date)
  const hideGuest = <T extends { socialLabel: string | null }>(row: T): T =>
    ({ ...row, socialLabel: row.socialLabel === null ? null : 'Khu Social' })
  return { ...result, openBills: result.openBills.map(hideGuest), unbilledVisits: result.unbilledVisits.map(hideGuest) }
}
