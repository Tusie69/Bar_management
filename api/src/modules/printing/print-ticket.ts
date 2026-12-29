/**
 * Đợt 4 — nội dung của một phiếu giấy, đọc tại lúc cấp việc cho chương trình in.
 *
 * Trên giấy không có tên khách, số điện thoại hay giá tiền. Màn hình gọi nhóm khách đứng bằng tên; giấy chỉ ghi số thứ tự.
 */
import type { RowDataPacket } from 'mysql2/promise'

import { redactPhoneNumbersInNote } from '../../security/note-privacy.js'
import type { PreparationStation } from '../preparation/preparation.model.js'
import type { QueryExecutor } from '../venues/venue-config.js'

export interface PrintLine {
  quantity: number
  name: string
  note: string | null
}

export interface PrintContent {
  tableLabel: string
  /** Lúc đơn xuống Bar/Bếp, không phải lúc in. */
  sentAt: string
  orderedBy: string
  lines: PrintLine[]
}

export interface PrintJob extends PrintContent {
  id: number
  leaseId: string
  station: PreparationStation
  kind: 'TICKET' | 'CANCEL'
  /** Giấy của phiếu này có thể đã ra trước đó. */
  reprint: boolean
  /** Số lượng đã đổi sau khi phiếu ra giấy: tờ này thay tờ cũ. */
  revised: boolean
  paperMm: 58 | 80
  printer: { kind: 'NETWORK' | 'WINDOWS_SHARE'; address: string }
}

interface HeaderRow extends RowDataPacket {
  visit_id: number
  submitted_at: Date | string
  ordered_by: string | null
  social_no: number | null
}

interface LineRow extends RowDataPacket {
  item_name: string
  variant_display_name: string
  unit_code: string
  net_quantity: number
  cancelled: number | null
  note: string | null
}

const iso = (value: Date | string) => (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()

/** "Phần" là đơn vị mặc định của món ăn, in ra chỉ tốn chỗ; Ly hay Chai thì phải có. */
const lineName = (row: LineRow) =>
  !row.variant_display_name || (row.unit_code === 'PORTION' && row.variant_display_name === 'Phần')
    ? row.item_name : `${row.item_name} (${row.variant_display_name})`

/** Bàn đang ngồi; lượt đã trả bàn thì bàn cuối cùng. Nhóm khách đứng không có bàn thật nào. */
async function readTableLabel(
  executor: QueryExecutor, venueId: number, visitId: number, socialNo: number | null,
): Promise<string> {
  const [rows] = await executor.execute<(RowDataPacket & { code: string; released: Date | string | null })[]>(
    `SELECT dt.code, ta.released_at AS released
       FROM table_allocations ta JOIN dining_tables dt ON dt.venue_id = ta.venue_id AND dt.id = ta.table_id
      WHERE ta.venue_id = ? AND ta.visit_id = ? AND ta.kind = 'USAGE' AND ta.shared_table = 0
      ORDER BY dt.code`,
    [venueId, visitId],
  )
  const time = (value: Date | string | null) => (value === null ? Infinity : new Date(value).getTime())
  const latest = Math.max(...rows.map((row) => time(row.released)))
  const codes = [...new Set(rows.filter((row) => time(row.released) === latest).map((row) => row.code))]
  if (codes.length) return codes.join(' + ')
  return socialNo === null ? 'Chưa rõ bàn' : `Khách đứng #${socialNo}`
}

async function readHeader(executor: QueryExecutor, venueId: number, ticketId: number): Promise<Omit<PrintContent, 'lines'>> {
  const [rows] = await executor.execute<HeaderRow[]>(
    `SELECT t.visit_id, o.submitted_at, NULLIF(u.display_name, '') AS ordered_by, v.social_no
       FROM preparation_tickets t
       JOIN sales_orders o ON o.venue_id = t.venue_id AND o.id = t.order_id
       JOIN visits v ON v.venue_id = t.venue_id AND v.id = t.visit_id
       LEFT JOIN users u ON u.id = o.ordered_by_user_id
      WHERE t.venue_id = ? AND t.id = ?`,
    [venueId, ticketId],
  )
  const row = rows[0]
  if (!row) throw new Error(`Việc in trỏ tới phiếu ${ticketId} không có trong quán ${venueId}`)
  return {
    tableLabel: await readTableLabel(executor, venueId, Number(row.visit_id), row.social_no === null ? null : Number(row.social_no)),
    sentAt: iso(row.submitted_at),
    orderedBy: row.ordered_by ?? 'Nhân viên',
  }
}

const lineColumns = 'l.item_name, l.variant_display_name, l.unit_code, l.net_quantity, l.note'

/** Phiếu món: số còn hiệu lực lúc này. `lines` rỗng nghĩa là mọi món đã huỷ. */
export async function readTicketContent(executor: QueryExecutor, venueId: number, ticketId: number): Promise<PrintContent> {
  const [rows] = await executor.execute<LineRow[]>(
    `SELECT ${lineColumns}, NULL AS cancelled
       FROM preparation_tickets t
       JOIN sales_order_lines l ON l.venue_id = t.venue_id AND l.order_id = t.order_id AND l.preparation_station = t.station
      WHERE t.venue_id = ? AND t.id = ? AND l.net_quantity > 0 ORDER BY l.line_no`,
    [venueId, ticketId],
  )
  return {
    ...await readHeader(executor, venueId, ticketId),
    lines: rows.map((row) => ({ quantity: Number(row.net_quantity), name: lineName(row), note: redactPhoneNumbersInNote(row.note) })),
  }
}

/**
 * Phiếu HUỶ của một lần bỏ món. Luôn kèm số còn lại: phiếu món in lại đã trừ sẵn phần huỷ, nên chỉ ghi "HUỶ 1" thì
 * bartender cầm phiếu in lại sẽ trừ thêm lần nữa.
 */
export async function readCancelContent(
  executor: QueryExecutor, venueId: number, ticketId: number, cancellationId: number,
): Promise<PrintContent> {
  const [rows] = await executor.execute<LineRow[]>(
    `SELECT ${lineColumns}, c.quantity AS cancelled
       FROM sales_order_cancellations c JOIN sales_order_lines l ON l.venue_id = c.venue_id AND l.id = c.line_id
      WHERE c.venue_id = ? AND c.id = ?`,
    [venueId, cancellationId],
  )
  return {
    ...await readHeader(executor, venueId, ticketId),
    lines: rows.map((row) => ({
      quantity: Number(row.cancelled),
      name: lineName(row),
      note: [redactPhoneNumbersInNote(row.note), `Còn lại ${Number(row.net_quantity)}`].filter(Boolean).join(' · '),
    })),
  }
}

export const testContent = (requestedAt: Date | string): PrintContent => ({
  tableLabel: 'IN THỬ',
  sentAt: iso(requestedAt),
  orderedBy: 'Trang Cấu hình',
  lines: [
    { quantity: 1, name: 'Phiếu thử, không phải món khách gọi', note: null },
    { quantity: 2, name: 'Ắ Ằ Ẵ Ặ Ễ Ộ Ỡ Ự Ỹ Đ', note: 'Đọc rõ các dấu này là in được tiếng Việt' },
  ],
})
