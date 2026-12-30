/**
 * TU-45 — chốt bill.
 *
 * Mọi luật nghiệp vụ nằm ở đây, TRONG transaction đang giữ khóa dòng `visits`,
 * không ở route. Kiểm ở route là kiểm trên dữ liệu đã cũ ngay khi câu lệnh tiếp
 * theo chạy: giữa `SELECT` của route và `INSERT` của repository, một máy khác
 * kịp gửi thêm một đơn, và tờ bill thiếu một ly.
 *
 * Thứ tự khóa, và nó là luật chứ không ngẫu nhiên:
 *
 * 1. Khóa dòng `venues`. Số thứ tự bill trong ngày (`daily_seq`) dùng chung cho
 *    MỌI Phiên của quán, nên khóa theo Phiên không đủ: hai bàn chốt cùng lúc sẽ
 *    cùng đọc `MAX(daily_seq)` và cùng xin số 412. Khóa venue serialize việc
 *    chốt bill trong một quán — một hàng đợi rất ngắn, vì transaction này chỉ
 *    đọc và ghi vài chục dòng.
 * 2. Khóa dòng `visits`. Nó serialize với `lockOrderableVisit` của module gọi
 *    món, nên không có đơn nào được chèn vào giữa lúc bill đang được dựng.
 * 3. Đọc món, kiểm luật, ghi bill.
 *
 * Bill đã chốt là BẤT BIẾN. Không hàm nào ở đây UPDATE `bill_lines` hay
 * `bill_charge_lines`. Sửa một bill là một revision mới — một con số khách đã
 * nhìn thì phải còn đọc lại được.
 */
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { redactPhoneNumbersInNote } from '../../security/note-privacy.js'
import { applicationNow } from '../../time/application-clock.js'
import { createHash } from 'node:crypto'

import { businessDateAt } from '../bookings/business-date.js'
import { assertPendingOrdersAcknowledged, readWaitingOrders } from '../orders/pending-order.repository.js'
import { groupDisplayCode } from '../tables/floor-projection.repository.js'
import { socialLabel, socialVisitSql, unpaidVisitSql } from '../tables/social-table.js'
import { toBillRequest } from '../tables/visit-bill-request.js'
import { ORDERING_PRESENCE_TTL_MS } from '../tables/waiter-visit-phase.js'
import { getVenueShift } from '../venues/venue-shift.js'
import { billShortCode, buildBillCode, businessDateString, buildTransferNote } from './bill-code.js'
import {
  assertGroupingIsConsistent,
  groupBillableLines,
  splitLines,
  type BillableOrderLine,
  type GroupedBillLine,
} from './bill-grouping.js'
import { readVenueInvoice } from '../venues/venue-invoice.js'
import { readBackupQrConfiguration, readQrConfiguration, savedQrBeneficiary, type QrConfiguration } from './qr-config.js'
import { buildVietQrPayload, normalizeBeneficiaryName } from './vietqr.js'
import {
  MAX_BILL_LINES,
  buildBillTotals,
  buildChargeLedger,
  buildPricingPolicySnapshot,
  type BillTotals,
} from './bill-total.js'
import {
  BILL_FEATURES_IN_DEVELOPMENT,
  type BillLineState,
  type BillVisitContext,
  paymentMethodOptions,
  type BillActor,
  type BillBlocker,
  type BillChargeView,
  type BillLineView,
  type BillMergeRef,
  type BillListItem,
  type BillListView,
  type SessionBillsView,
  type BillPreviewView,
  type SettledPaymentView,
  type SplitSelection,
  type BillStatus,
  type BillView,
  type CloseBillInput,
  type OutstandingBillsView,
  type VisitSignals,
} from './bill.model.js'
import { readBillMerges, readVisitMerges } from './merge-state.js'
import { readPaymentFeatures } from './payment-features.js'
import { readRefunds, refundedTotal } from './refund-history.js'
import { billedQuantitySql } from './refund-sql.js'

type Queryable = Pool | PoolConnection

/* ------------------------------- đọc số liệu ------------------------------ */

function isoDateTime(value: Date | string): string {
  return (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()
}

/**
 * Đọc một con số tiền từ database.
 *
 * `bigNumberStrings: true` nên BIGINT về dưới dạng chuỗi; `Number()` trên một
 * chuỗi quá lớn cho ra một số đã làm tròn mà không báo gì. Thà trả lỗi 500 còn
 * hơn trả một hoá đơn lệch: một màn hình báo lỗi thì có người gọi điện, một
 * tổng tiền sai thì không.
 */
function readMoney(value: unknown, field: string): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new AppError(500, 'BILL_AMOUNT_UNREADABLE', 'Không đọc được số tiền của bill.', { field })
  }
  return parsed
}

export interface VisitRow extends RowDataPacket {
  id: number | string
  business_date: Date | string
  started_at: Date | string
  ended_at: Date | string | null
  paid_marked_at: Date | string | null
  version: number | string
}

interface VenueRow extends RowDataPacket {
  vat_rate_basis_points: number | string
}

interface SeatingRow extends RowDataPacket {
  table_codes: string | null
  group_symbol_no: number | string | null
}

interface BillableLineRow extends RowDataPacket {
  order_line_id: number | string
  variant_id: number | string
  item_code: string
  item_name: string
  variant_display_name: string
  unit_code: string
  note: string | null
  unit_price_vnd: number | string
  remaining_quantity: number | string
  order_round: number | string
  line_state: BillLineState
}

/**
 * Món của Phiên CHƯA LÊN BILL NÀO — nguồn duy nhất để dựng một hoá đơn.
 *
 * V12 đổi câu hỏi: một Phiên có nhiều bill, nên "Phiên này có món gì" không còn
 * là câu đúng. Trừ ra phần đã góp vào các bill chưa huỷ, nếu không bill thứ hai
 * lặp lại toàn bộ món của bill thứ nhất và khách bị thu tiền hai lần.
 *
 * Bill ĐÃ HUỶ nhả món của nó ra: `status <> 'VOIDED'` trong câu con. Một bill bị
 * huỷ nghĩa là tiền đó chưa thu, nên món phải quay lại hàng chờ xuất hoá đơn.
 *
 * Trả về dòng đơn THÔ, chưa gộp. Phép gộp nằm ở `bill-grouping.ts` để nó test
 * được không cần MySQL, và để mỗi dòng bill mang theo danh sách dòng đơn đã góp
 * vào nó — thứ mà lần xuất hoá đơn sau cần để trừ cho đúng.
 *
 * Câu này KHÔNG join `menu_variant_prices`: bill đọc snapshot trên dòng đơn, nên
 * một lần đổi giá lúc 23h không viết lại tờ bill của đơn gửi lúc 21h.
 *
 * `except = 'SPLIT'`: mọi món chia lại được khi tách bill: chưa thu và chưa nằm trên một tờ tách khác, kể cả món đang nằm trên
 * tạm tính. Tờ tách chưa thu là của khách đang cầm nó, nên lần tách sau không được đụng tới.
 */
export async function readBillableOrderLines(
  connection: Queryable,
  actor: AuthenticatedActor,
  visitId: number,
  except: 'BILLED' | 'SPLIT' = 'BILLED',
): Promise<BillableOrderLine[]> {
  const [rows] = await connection.execute<BillableLineRow[]>(
    `SELECT l.id AS order_line_id,
            l.menu_item_variant_id AS variant_id,
            l.item_code, l.item_name, l.variant_display_name, l.unit_code, l.note,
            l.unit_price_vnd,
            (l.net_quantity - IFNULL(billed.quantity, 0)) AS remaining_quantity,
            o.visit_sequence AS order_round,
            ${LINE_STATE_SQL} AS line_state
       FROM sales_order_lines l
       JOIN sales_orders o ON o.venue_id = l.venue_id AND o.id = l.order_id
       LEFT JOIN preparation_tickets pt
         ON pt.venue_id = l.venue_id AND pt.order_id = l.order_id
        AND pt.station = l.preparation_station
       LEFT JOIN (
         SELECT s.order_line_id, SUM(${billedQuantitySql('s')}) AS quantity
           FROM bill_line_sources s
           JOIN bills b ON b.venue_id = s.venue_id AND b.id = s.bill_id
          WHERE s.venue_id = ? AND b.status <> 'VOIDED'${except === 'SPLIT' ? " AND (b.status = 'PAID' OR b.is_split = 1)" : ''}
          GROUP BY s.order_line_id
       ) AS billed ON billed.order_line_id = l.id
      WHERE l.venue_id = ? AND o.visit_id = ?
        AND CAST(l.net_quantity AS SIGNED) > IFNULL(billed.quantity, 0)
      ORDER BY l.id`,
    [actor.venueId, actor.venueId, visitId],
  )
  return rows.map((row) => ({
    orderLineId: Number(row.order_line_id),
    variantId: Number(row.variant_id),
    itemCode: row.item_code,
    itemName: row.item_name,
    variantDisplayName: row.variant_display_name,
    unitCode: row.unit_code,
    // Ghi chú là ô gõ tự do và đã có lần mang theo số điện thoại khách. Lược ở
    // đây, nơi dữ liệu đi vào bill, chứ không ở màn hình: một tờ hoá đơn in ra
    // không đi qua màn hình nào.
    note: redactPhoneNumbersInNote(row.note),
    unitPriceVnd: readMoney(row.unit_price_vnd, 'unit_price_vnd'),
    remainingQuantity: Number(row.remaining_quantity),
    orderRound: Number(row.order_round),
    state: row.line_state,
  }))
}

/** Dòng bill sẽ xuất, đã gộp — dùng cho cả preview và lúc ghi. */
async function readBillableLines(
  connection: Queryable,
  actor: AuthenticatedActor,
  visitId: number,
): Promise<GroupedBillLine[]> {
  return groupConsistently(await readBillableOrderLines(connection, actor, visitId))
}

export function groupConsistently(lines: readonly BillableOrderLine[]): GroupedBillLine[] {
  const grouped = groupBillableLines(lines)
  assertGroupingIsConsistent(grouped)
  return grouped
}

/** Dòng bill dưới dạng hợp đồng API (bỏ `sources`, thứ chỉ máy chủ cần). */
export function toLineView(line: GroupedBillLine): BillLineView {
  return {
    lineNo: line.lineNo,
    orderRound: line.orderRound,
    state: line.state,
    sourceOrderLineId: line.sourceOrderLineId,
    itemCode: line.itemCode,
    itemName: line.itemName,
    variantDisplayName: line.variantDisplayName,
    unitCode: line.unitCode,
    note: line.note,
    quantity: line.quantity,
    unitPriceVnd: line.unitPriceVnd,
    amountVnd: line.amountVnd,
  }
}

/**
 * Bàn và cụm của Phiên.
 *
 * Một cụm bàn ghép dùng MỘT `visits.id` (mọi `table_allocations` của cụm trỏ về
 * cùng một Phiên), nên "một cụm, một bill" đúng tự nhiên — không cần code riêng,
 * chỉ cần không làm sai. `GROUP_CONCAT` cho ra "A1,A2" đúng như bảng thao tác bàn.
 *
 * Bàn ĐANG ngồi thắng, nhưng khi Phiên đã đóng thì không còn bàn nào đang ngồi
 * — và một tờ hoá đơn in lại sau đó phải vẫn nói được khách ngồi bàn nào. Nên
 * khi không còn phân bổ nào mở, hàm lấy những phân bổ ĐÃ TRẢ của chính Phiên
 * đó. Cụm cũng vậy: cụm đã rã vẫn là cụm khách đã ngồi, nên `dissolved_at`
 * không được xoá ký hiệu cụm khỏi tờ hoá đơn.
 */
async function readSeating(
  connection: Queryable,
  actor: AuthenticatedActor,
  visitId: number,
): Promise<{ tableCodes: string[]; groupSymbol: string | null }> {
  const [rows] = await connection.execute<SeatingRow[]>(
    `SELECT GROUP_CONCAT(DISTINCT dt.code ORDER BY dt.code SEPARATOR ',') AS table_codes,
            MIN(g.symbol_no) AS group_symbol_no
       FROM table_allocations ta
       JOIN dining_tables dt
         ON dt.organization_id = ta.organization_id AND dt.venue_id = ta.venue_id AND dt.id = ta.table_id
       LEFT JOIN table_groups g
         ON g.venue_id = ta.venue_id AND g.id = ta.group_id
      WHERE ta.organization_id = ? AND ta.venue_id = ? AND ta.visit_id = ?
        AND ta.kind = 'USAGE'
        AND (ta.released_at IS NULL OR NOT EXISTS (
              SELECT 1 FROM table_allocations open_ta
               WHERE open_ta.organization_id = ta.organization_id
                 AND open_ta.venue_id = ta.venue_id
                 AND open_ta.visit_id = ta.visit_id
                 AND open_ta.kind = 'USAGE'
                 AND open_ta.released_at IS NULL))`,
    [actor.organizationId, actor.venueId, visitId],
  )
  const row = rows[0]
  const symbolNo = row?.group_symbol_no === null || row?.group_symbol_no === undefined
    ? null
    : Number(row.group_symbol_no)
  return {
    tableCodes: row?.table_codes ? row.table_codes.split(',') : [],
    groupSymbol: symbolNo === null ? null : groupDisplayCode(symbolNo),
  }
}

async function countOrders(connection: Queryable, actor: AuthenticatedActor, visitId: number): Promise<number> {
  const [rows] = await connection.execute<(RowDataPacket & { order_count: number | string })[]>(
    'SELECT COUNT(*) AS order_count FROM sales_orders WHERE venue_id = ? AND visit_id = ?',
    [actor.venueId, visitId],
  )
  return Number(rows[0]?.order_count ?? 0)
}

/**
 * Số yêu cầu hủy món còn chờ duyệt (Q5).
 *
 * `net_quantity` CHƯA trừ những dòng này, nên chốt bill khi còn yêu cầu treo
 * nghĩa là khách trả tiền một món sắp được hủy — và đường hoàn lại là "hủy bill
 * đã thanh toán", thứ đang chờ HU-43. Nên chặn, và nói rõ còn mấy yêu cầu để
 * màn hình dẫn người dùng tới chỗ duyệt.
 */
async function countPendingCancellations(
  connection: Queryable,
  actor: AuthenticatedActor,
  visitId: number,
): Promise<number> {
  const [rows] = await connection.execute<(RowDataPacket & { pending_count: number | string })[]>(
    `SELECT COUNT(*) AS pending_count
       FROM sales_order_cancellations c
       JOIN sales_orders o ON o.venue_id = c.venue_id AND o.id = c.order_id
      WHERE c.venue_id = ? AND o.visit_id = ? AND c.status = 'PENDING'`,
    [actor.venueId, visitId],
  )
  return Number(rows[0]?.pending_count ?? 0)
}

interface OpenBillRow extends RowDataPacket {
  id: number | string
  bill_code: string
  total_vnd: number | string
}

async function findOpenBill(
  connection: Queryable,
  actor: AuthenticatedActor,
  visitId: number,
): Promise<{ billId: number; billCode: string; totalVnd: number } | null> {
  const [rows] = await connection.execute<OpenBillRow[]>(
    `SELECT id, bill_code, total_vnd FROM bills
      WHERE venue_id = ? AND visit_id = ? AND status = 'AWAITING_PAYMENT'`,
    [actor.venueId, visitId],
  )
  const row = rows[0]
  if (!row) return null
  return { billId: Number(row.id), billCode: row.bill_code, totalVnd: readMoney(row.total_vnd, 'total_vnd') }
}

export async function readVisit(
  connection: Queryable,
  actor: AuthenticatedActor,
  visitId: number,
  forUpdate: boolean,
): Promise<VisitRow> {
  const [rows] = await connection.execute<VisitRow[]>(
    `SELECT id, business_date, started_at, ended_at, paid_marked_at, version FROM visits
      WHERE organization_id = ? AND venue_id = ? AND id = ?${forUpdate ? ' FOR UPDATE' : ''}`,
    [actor.organizationId, actor.venueId, visitId],
  )
  const visit = rows[0]
  if (!visit) throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy Phiên bàn trong địa điểm này.')
  return visit
}

/**
 * Bối cảnh Phiên mà tờ bill nào cũng cần (NA-45).
 *
 * Gom vào MỘT câu thay vì rải ra: màn Thu ngân hiện bàn, số khách, Phục vụ phụ
 * trách và số đợt gọi cạnh nhau trên cùng một thẻ, nên đọc chúng bằng bốn lần
 * round-trip là bốn lần có thể lệch nhau.
 *
 * `waiterName` là NHÂN VIÊN gửi đơn đầu tiên của Phiên, không phải tên khách.
 * Phiên chưa ai gọi món thì không có tên nào để hiện, và chuỗi rỗng là câu trả
 * lời đúng — bịa "Khách" vào đó là nói một điều không biết.
 */
async function readVisitContext(
  connection: Queryable,
  actor: AuthenticatedActor,
  visitId: number,
): Promise<BillVisitContext> {
  const [rows] = await connection.execute<(RowDataPacket & {
    venue_name: string
    guest_count: number | string
    started_at: Date | string
    waiter_name: string | null
    round_count: number | string
    social_no: number | null
    guest_name: string | null
  })[]>(
    `SELECT ve.name AS venue_name, v.guest_count, v.started_at, IF(${socialVisitSql('v')}, v.social_no, NULL) AS social_no,
            COALESCE(v.contact_name, c.display_name) AS guest_name,
            (SELECT u.display_name
               FROM sales_orders o JOIN users u ON u.id = o.ordered_by_user_id
              WHERE o.venue_id = v.venue_id AND o.visit_id = v.id
              ORDER BY o.visit_sequence LIMIT 1) AS waiter_name,
            (SELECT COUNT(*) FROM sales_orders o
              WHERE o.venue_id = v.venue_id AND o.visit_id = v.id) AS round_count
       FROM visits v
       JOIN venues ve ON ve.organization_id = v.organization_id AND ve.id = v.venue_id
       LEFT JOIN customers c ON c.organization_id = v.organization_id AND c.id = v.customer_id
      WHERE v.organization_id = ? AND v.venue_id = ? AND v.id = ?`,
    [actor.organizationId, actor.venueId, visitId],
  )
  const row = rows[0]
  if (!row) throw new AppError(404, 'VISIT_NOT_FOUND', 'Không tìm thấy Phiên bàn trong địa điểm này.')
  const seating = await readSeating(connection, actor, visitId)
  const { address } = await readVenueInvoice(actor, connection)
  return {
    venueName: row.venue_name,
    venueAddress: address || null,
    sessionCode: `S-${String(visitId).padStart(4, '0')}`,
    code: seating.groupSymbol ?? seating.tableCodes[0] ?? '—',
    label: row.social_no === null ? null : socialLabel(row.guest_name, Number(row.social_no)),
    tableCodes: seating.tableCodes,
    groupSymbol: seating.groupSymbol,
    guests: Number(row.guest_count),
    waiterName: row.waiter_name ?? '',
    openedAt: isoDateTime(row.started_at),
    roundCount: Number(row.round_count),
  }
}

/** Hạn của dấu "đang gọi món" so bằng giờ database, cùng chiếc đồng hồ đã ghi nó. */
const VISIT_SIGNAL_COLUMNS = `v.bill_requested_at, requester.display_name AS bill_requested_by,
  IF(v.ordering_since > UTC_TIMESTAMP(3) - INTERVAL ${ORDERING_PRESENCE_TTL_MS / 1000} SECOND, orderer.display_name, NULL) AS ordering_by`
const VISIT_SIGNAL_JOINS = `LEFT JOIN users requester ON requester.id = v.bill_requested_by_user_id
  LEFT JOIN users orderer ON orderer.id = v.ordering_by_user_id`

interface VisitSignalRow {
  ended_at: Date | string | null
  bill_requested_at: Date | string | null
  bill_requested_by: string | null
  ordering_by: string | null
}

/** Lượt đã đóng thì không còn ai chờ ở bàn: cả hai đều trống. */
const toVisitSignals = (row: VisitSignalRow): VisitSignals => row.ended_at === null
  ? { billRequest: toBillRequest(row.bill_requested_at, row.bill_requested_by), orderingBy: row.ordering_by }
  : { billRequest: null, orderingBy: null }

/**
 * Trạng thái chế biến của một dòng món.
 *
 * Mức chi tiết thật sự có là PHIẾU của quầy, không phải từng dòng (xem
 * `order.model.ts`): một đơn sinh một phiếu cho Bar và một cho Bếp. Dòng nào
 * thuộc phiếu đã `COLLECTED` thì đã mang ra; còn lại là đang làm. Món đang làm
 * VẪN tính tiền — mockup NA-44 nói rõ điều đó.
 */
const LINE_STATE_SQL = `IF(pt.status = 'COLLECTED', 'SERVED', 'MAKING')`

/* --------------------------------- preview -------------------------------- */

/**
 * Con số sẽ được chốt, cùng danh sách lý do chưa chốt được.
 *
 * `blockers` trả về thay vì `throw`: màn hình cần hiện nút ở trạng thái khoá KÈM
 * LÝ DO trước khi người dùng bấm. Một nút xám không nói vì sao là một nút nhân
 * viên sẽ bấm mười lần rồi gọi điện.
 */
export async function previewBill(actor: AuthenticatedActor, visitId: number): Promise<BillPreviewView> {
  const visit = await readVisit(databasePool, actor, visitId, false)
  const ended = visit.ended_at !== null

  const [venues] = await databasePool.execute<VenueRow[]>(
    'SELECT vat_rate_basis_points FROM venues WHERE organization_id = ? AND id = ?',
    [actor.organizationId, actor.venueId],
  )
  const venue = venues[0]
  if (!venue) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')

  const [lines, context, orderCount, pendingCancellations, openBill, waiting] = await Promise.all([
    readBillableLines(databasePool, actor, visitId),
    readVisitContext(databasePool, actor, visitId),
    countOrders(databasePool, actor, visitId),
    countPendingCancellations(databasePool, actor, visitId),
    findOpenBill(databasePool, actor, visitId),
    readWaitingOrders(actor, [visitId]),
  ])

  // Lượt đã đóng mà còn món chưa lên bill thì vẫn xem và thu bù được; hết món thì không còn gì để xem.
  if (ended && lines.length === 0) throw new AppError(409, 'VISIT_ALREADY_CLOSED', 'Phiên bàn đã kết thúc.')

  const totals = buildBillTotals(lines, Number(venue.vat_rate_basis_points))
  const itemCount = lines.reduce((sum, line) => sum + line.quantity, 0)

  const blockers: BillBlocker[] = []
  if (lines.length === 0) {
    blockers.push({
      code: 'BILL_EMPTY',
      message: openBill
        ? `Mọi món đã nằm trên hoá đơn ${openBill.billCode}. Gọi thêm món mới xuất được hoá đơn tiếp.`
        : 'Bàn chưa gọi món nào, nên chưa có gì để xuất hoá đơn.',
    })
  }
  if (pendingCancellations > 0 && !ended) {
    blockers.push({
      code: 'ORDER_CANCELLATION_PENDING',
      message: `Còn ${pendingCancellations} yêu cầu hủy món chờ duyệt. Duyệt hoặc từ chối trước khi chốt bill.`,
      context: { pendingCount: pendingCancellations },
    })
  }
  // V12: có bill chưa thu KHÔNG còn chặn việc xuất hoá đơn tiếp. Khách gọi thêm
  // sau khi đã cầm hoá đơn là chuyện bình thường, và món mới phải lên một bill
  // mới của cùng Phiên. `openBill` vẫn được đọc để màn hình nói cho người dùng
  // biết Phiên đang còn bill nào chưa thu.
  if (visit.paid_marked_at !== null) {
    blockers.push({ code: 'VISIT_ALREADY_PAID', message: 'Phiên đã thanh toán.' })
  }

  return {
    visitId,
    ...context,
    orderCount,
    lines: lines.map(toLineView),
    charges: buildChargeLedger(totals, itemCount),
    ...totals,
    version: Number(visit.version ?? 1),
    previewedAt: applicationNow().toISOString(),
    blockers,
    pendingOrders: waiting.get(visitId) ?? [],
    notAvailable: BILL_FEATURES_IN_DEVELOPMENT,
  }
}

/* -------------------------------- chốt bill ------------------------------- */

/**
 * Khóa dòng `venues` và trả về thuế suất.
 *
 * Hai việc trong một câu, cố ý: thuế suất phải đọc TRONG transaction (một lần
 * đổi thuế đang chạy song song không được chen vào giữa), và khóa này cũng là
 * thứ serialize việc cấp `daily_seq` giữa các Phiên khác nhau của cùng quán.
 */
export async function lockVenue(connection: PoolConnection, actor: AuthenticatedActor): Promise<number> {
  const [rows] = await connection.execute<VenueRow[]>(
    `SELECT vat_rate_basis_points FROM venues
      WHERE organization_id = ? AND id = ? FOR UPDATE`,
    [actor.organizationId, actor.venueId],
  )
  const venue = rows[0]
  if (!venue) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
  return Number(venue.vat_rate_basis_points)
}

async function nextDailySeq(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  businessDate: string,
): Promise<number> {
  const [rows] = await connection.execute<(RowDataPacket & { next_seq: number | string })[]>(
    `SELECT COALESCE(MAX(daily_seq), 0) + 1 AS next_seq FROM bills
      WHERE venue_id = ? AND business_date = ?`,
    [actor.venueId, businessDate],
  )
  return Number(rows[0]?.next_seq ?? 1)
}

async function nextRevision(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  visitId: number,
): Promise<number> {
  const [rows] = await connection.execute<(RowDataPacket & { next_revision: number | string })[]>(
    `SELECT COALESCE(MAX(revision), 0) + 1 AS next_revision FROM bills
      WHERE venue_id = ? AND visit_id = ?`,
    [actor.venueId, visitId],
  )
  return Number(rows[0]?.next_revision ?? 1)
}

function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'ER_DUP_ENTRY'
}

export interface BillQr {
  provider: string
  payload: string
  sha256: string
  transferNote: string
}

/**
 * Chuỗi QR của hoá đơn, hoặc `null` khi quán chưa khai tài khoản nhận tiền.
 *
 * Không ném lỗi khi thiếu cấu hình: v1.1 đặt QR lên hoá đơn, và chặn xuất hoá
 * đơn vì thiếu số tài khoản sẽ chặn luôn cả luồng TIỀN MẶT — thứ chạy được mà
 * không cần ngân hàng nào. Hoá đơn vẫn ra, phần QR để trống, và màn Thu ngân
 * khoá thẻ Chuyển khoản kèm lý do (TN-09-K4).
 */
async function buildBillQr(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  billCode: string,
  totalVnd: number,
): Promise<BillQr | null> {
  return qrFor(await readQrConfiguration(connection, actor), billCode, totalVnd)
}

/** Mã QR của một tài khoản cho đúng mã bill và số tiền; `null` khi tài khoản chưa khai hoặc khai sai dạng. */
export function qrFor(config: QrConfiguration | null, billCode: string, totalVnd: number): BillQr | null {
  if (!config) return null
  const transferNote = buildTransferNote(config.venueShortName, billCode)
  try {
    const payload = buildVietQrPayload({
      beneficiary: {
        bankBin: config.bankBin,
        accountNumber: config.accountNumber,
        accountName: normalizeBeneficiaryName(config.accountName),
      },
      amountVnd: totalVnd,
      transferNote,
    })
    return {
      provider: 'VIETQR_DYNAMIC',
      payload,
      sha256: createHash('sha256').update(payload).digest('hex'),
      transferNote,
    }
  } catch {
    // Cấu hình sai dạng (BIN không phải 6 chữ số, tên có dấu…) không được làm
    // hỏng việc xuất hoá đơn. Hoá đơn ra không QR, và Thu ngân thu tiền mặt.
    return null
  }
}

async function insertBill(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  visit: VisitRow,
  input: CloseBillInput,
  lines: GroupedBillLine[],
  totals: BillTotals,
  itemCount: number,
  origin: BillOrigin = { isSplit: false, fromBillId: null, note: null },
): Promise<number> {
  const businessDate = businessDateString(visit.business_date)
  const dailySeq = await nextDailySeq(connection, actor, businessDate)
  const revision = await nextRevision(connection, actor, visit.id as number)
  const billCode = buildBillCode(businessDate, dailySeq)

  // HU-44 v1.1 — QR nằm TRÊN HOÁ ĐƠN, sinh ngay lúc xuất (TN-02-K4): Phục vụ
  // bấm Xuất hoá đơn là có mã đúng số tiền để đưa khách cầm ra quầy. Ở bản
  // trước nó được sinh lúc Thu ngân chọn phương thức, tức là khách phải đứng
  // tại quầy mới thấy QR.
  //
  // Thiếu cấu hình tài khoản thì VẪN xuất hoá đơn, chỉ không có QR. Chặn ở đây
  // sẽ chặn luôn cả luồng tiền mặt, và quán chưa cung cấp số tài khoản (HD-06).
  const qr = await buildBillQr(connection, actor, billCode, totals.totalVnd)

  const [result] = await connection.execute<ResultSetHeader>(
    `INSERT INTO bills
       (organization_id, venue_id, visit_id, business_date, bill_code, daily_seq, revision, status,
        vat_rate_basis_points, subtotal_vnd, vat_vnd, pre_round_total_vnd, rounding_adjustment_vnd, total_vnd,
        line_count, item_count, pricing_policy_snapshot, closed_by_user_id, idempotency_key,
        qr_provider, qr_payload, qr_payload_sha256, qr_transfer_note, is_split, split_from_bill_id, split_note)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'AWAITING_PAYMENT', ?, ?, ?, ?, ?, ?, ?, ?, CAST(? AS JSON), ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      actor.organizationId, actor.venueId, Number(visit.id), businessDate, billCode, dailySeq, revision,
      totals.vatRateBasisPoints, totals.subtotalVnd, totals.vatVnd, totals.preRoundTotalVnd,
      totals.roundingAdjustmentVnd, totals.totalVnd,
      lines.length, itemCount,
      JSON.stringify(buildPricingPolicySnapshot(totals.vatRateBasisPoints)),
      actor.userId, input.idempotencyKey,
      qr?.provider ?? null, qr?.payload ?? null, qr?.sha256 ?? null, qr?.transferNote ?? null,
      origin.isSplit ? 1 : 0, origin.fromBillId, origin.note,
    ],
  )
  const billId = Number(result.insertId)

  for (const line of lines) {
    const [lineResult] = await connection.execute<ResultSetHeader>(
      `INSERT INTO bill_lines
         (organization_id, venue_id, bill_id, line_no, source_order_line_id,
          item_code, item_name, variant_display_name, unit_code, note, quantity, unit_price_vnd)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        actor.organizationId, actor.venueId, billId, line.lineNo, line.sourceOrderLineId,
        line.itemCode, line.itemName, line.variantDisplayName, line.unitCode, line.note,
        line.quantity, line.unitPriceVnd,
      ],
    )
    // V12 — dòng đơn nào góp bao nhiêu vào dòng bill này. Thiếu bảng này thì
    // lần Xuất hoá đơn sau lấy lại toàn bộ món của lần trước, và khách bị thu
    // tiền hai lần.
    const lineId = Number(lineResult.insertId)
    for (const source of line.sources) {
      await connection.execute(
        `INSERT INTO bill_line_sources
           (organization_id, venue_id, bill_id, bill_line_id, order_line_id, quantity)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [actor.organizationId, actor.venueId, billId, lineId, source.orderLineId, source.quantity],
      )
    }
  }

  for (const charge of buildChargeLedger(totals, itemCount)) {
    await connection.execute(
      `INSERT INTO bill_charge_lines
         (organization_id, venue_id, bill_id, sequence_no, charge_code,
          basis_amount_vnd, rate_basis_points, signed_amount_vnd, explanation)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        actor.organizationId, actor.venueId, billId, charge.sequenceNo, charge.chargeCode,
        charge.basisAmountVnd, charge.rateBasisPoints, charge.signedAmountVnd, charge.explanation,
      ],
    )
  }

  // Nhật ký: ai chốt, cho Phiên nào, bao nhiêu tiền.
  //
  // `changes` KHÔNG mang `lines[]` và KHÔNG mang ghi chú món — ghi chú là ô gõ
  // tự do, và nhật ký này đọc được qua `audit.read` rồi xuất ra CSV. Đúng tiền
  // lệ của `SALES_ORDER_CREATED` (0036).
  await connection.execute(
    `INSERT INTO operation_log
       (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
        idempotency_key, action, entity_type, entity_id, entity_version_before, entity_version_after,
        changes, reason_code, is_undoable)
     VALUES (?, ?, 'USER', ?, ?, ?, ?, 'BILL_CLOSED', 'bill', ?, NULL, 1, CAST(? AS JSON), 'MANUAL', 0)`,
    [
      actor.organizationId, actor.venueId, actor.userId, actor.membershipId, actor.authSessionId ?? null,
      input.idempotencyKey, billId,
      JSON.stringify([{
        type: 'bill_closed',
        billCode,
        visitId: Number(visit.id),
        revision,
        lineCount: lines.length,
        itemCount,
        subtotalVnd: totals.subtotalVnd,
        vatRateBasisPoints: totals.vatRateBasisPoints,
        vatVnd: totals.vatVnd,
        preRoundTotalVnd: totals.preRoundTotalVnd,
        roundingAdjustmentVnd: totals.roundingAdjustmentVnd,
        totalVnd: totals.totalVnd,
        ...(origin.isSplit ? { isSplit: true } : {}),
      }]),
    ],
  )

  // Con trỏ realtime. Mọi mutation đã bump cột này trong transaction của nó;
  // SSE chỉ phát sau khi commit (xem `afterIdempotencyCommit` ở route), nên một
  // transaction rollback không thể phát ra một event.
  await connection.execute(
    `UPDATE venues SET change_seq = change_seq + 1, version = version + 1, updated_at = UTC_TIMESTAMP(3)
      WHERE organization_id = ? AND id = ?`,
    [actor.organizationId, actor.venueId],
  )

  return billId
}

/**
 * Chốt bill: khoá con số khách phải trả, Phiên chuyển sang Chờ thanh toán.
 *
 * `transaction` là transaction của middleware chống trùng. Khi có nó, middleware
 * tự COMMIT/ROLLBACK và việc gọi rollback ở đây sẽ đóng transaction trước khi
 * middleware kịp lưu kết quả — nên hàm này không chạm vào nó.
 */
export async function closeBill(
  actor: AuthenticatedActor,
  input: CloseBillInput,
  transaction?: PoolConnection,
): Promise<BillView> {
  const connection = transaction ?? await databasePool.getConnection()
  const ownsTransaction = transaction === undefined
  try {
    if (ownsTransaction) await connection.beginTransaction()

    // Lượt khách trước, quán sau, như gửi đơn, thu tiền và trả bàn; ngược lại thì hai máy trên cùng một bàn khoá chéo nhau.
    const visit = await readVisit(connection, actor, input.visitId, true)
    const vatRateBasisPoints = await lockVenue(connection, actor)

    const ended = visit.ended_at !== null
    if (ended && visit.paid_marked_at !== null) {
      throw new AppError(409, 'VISIT_ALREADY_CLOSED', 'Phiên bàn đã kết thúc, không chốt bill được.')
    }
    if (visit.paid_marked_at !== null) {
      throw new AppError(409, 'VISIT_ALREADY_PAID', 'Phiên bàn đã thanh toán.')
    }

    // V12: KHÔNG chặn khi Phiên đã có bill chưa thu. Khách gọi thêm sau khi đã
    // cầm hoá đơn là chuyện bình thường, và món mới lên một bill mới của cùng
    // Phiên (TN-02-K6). Thứ chặn trùng lặp không còn là "một bill mỗi Phiên" mà
    // là `bill_line_sources`: món đã lên bill thì không lên lần nữa.

    // Lượt đã đóng (cắt ca 05:00, trả bàn tay) mà còn món chưa lên bill thì vẫn xuất bill thu bù được. Khi đó không
    // còn bàn nào để kiểm, và yêu cầu huỷ còn treo không ai duyệt được nữa nên không chặn: món chưa huỷ vẫn là nợ.
    if (!ended) {
      await assertNoPendingCancellations(connection, actor, input.visitId)
      await assertSeated(connection, actor, input.visitId)
      await assertPendingOrdersAcknowledged(connection, actor, [input.visitId], input.acknowledgePendingOrders)
    }

    const view = await issueBill(connection, actor, visit, input, vatRateBasisPoints)
    if (ownsTransaction) await connection.commit()
    return view
  } catch (error) {
    if (ownsTransaction) await connection.rollback().catch(() => undefined)
    throw error
  } finally {
    if (ownsTransaction) connection.release()
  }
}

export async function assertNoPendingCancellations(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  visitId: number,
): Promise<void> {
  const pendingCancellations = await countPendingCancellations(connection, actor, visitId)
  if (pendingCancellations > 0) {
    throw new AppError(
      409,
      'ORDER_CANCELLATION_PENDING',
      'Còn yêu cầu hủy món chờ duyệt. Duyệt hoặc từ chối trước khi chốt bill.',
      { pendingCount: pendingCancellations },
    )
  }
}

export async function assertSeated(connection: PoolConnection, actor: AuthenticatedActor, visitId: number): Promise<void> {
  const [allocations] = await connection.execute<RowDataPacket[]>(
    `SELECT 1 FROM table_allocations
      WHERE organization_id = ? AND venue_id = ? AND visit_id = ?
        AND kind = 'USAGE' AND released_at IS NULL LIMIT 1`,
    [actor.organizationId, actor.venueId, visitId],
  )
  if (!allocations[0]) {
    throw new AppError(409, 'VISIT_NOT_SEATED', 'Phiên chưa gắn với bàn đang có khách.')
  }
}

/** Bill tách từ đâu. `isSplit` chỉ đúng với phần khách trả trước; phần còn lại vẫn nhớ tạm tính cũ của nó. */
export interface BillOrigin {
  isSplit: boolean
  fromBillId: number | null
  note: string | null
}

export interface IssueOptions {
  /** Chỉ lấy phần món này; vắng thì lấy hết món chưa lên bill. */
  selection?: readonly SplitSelection[]
  origin?: BillOrigin
}

/** Dựng và ghi bill từ món chưa lên bill. Người gọi đang giữ khoá lượt khách rồi khoá quán. */
export async function issueBill(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  visit: VisitRow,
  input: CloseBillInput,
  vatRateBasisPoints: number,
  options: IssueOptions = {},
): Promise<BillView> {
  const available = await readBillableOrderLines(connection, actor, input.visitId)
  const chosen = options.selection ? splitLines(available, options.selection)?.chosen : available
  if (!chosen) throw splitLinesChanged()
  const lines = groupConsistently(chosen)
  if (lines.length === 0) {
    if (visit.ended_at !== null) throw new AppError(409, 'VISIT_ALREADY_CLOSED', 'Phiên bàn đã kết thúc.')
    throw new AppError(
      422,
      'BILL_EMPTY',
      'Không còn món nào chưa lên hoá đơn.',
    )
  }
  if (lines.length > MAX_BILL_LINES) {
    throw new AppError(422, 'BILL_TOO_MANY_LINES', 'Bill có quá nhiều dòng món.', { lineCount: lines.length })
  }

  const totals = buildBillTotals(lines, vatRateBasisPoints)
  const itemCount = lines.reduce((sum, line) => sum + line.quantity, 0)

  // Khách gọi thêm một ly giữa lúc đưa tạm tính cho khách xem và lúc bấm Chốt
  // là chuyện xảy ra thật. Thà trả 409 kèm tổng mới còn hơn chốt một con số
  // khác con số khách vừa đồng ý.
  if (input.expectedTotalVnd !== undefined && input.expectedTotalVnd !== totals.totalVnd) {
    throw new AppError(409, 'BILL_TOTAL_CHANGED', 'Tổng tiền đã thay đổi. Xem lại rồi chốt lại.', {
      expectedTotalVnd: input.expectedTotalVnd,
      actualTotalVnd: totals.totalVnd,
    })
  }

  let billId: number
  try {
    billId = await insertBill(connection, actor, visit, input, lines, totals, itemCount, options.origin)
  } catch (error) {
    // Lưới cuối: `uq_bills_daily_seq`, `uq_bills_visit_revision` và
    // `uq_bill_line_sources_pair`. Cái cuối là cái quan trọng từ V12: nó chặn
    // một dòng đơn được tính vào cùng một dòng bill hai lần, kể cả khi hai
    // thiết bị bấm Xuất hoá đơn đồng thời và cả hai cùng đọc thấy "còn món".
    if (isDuplicateKey(error)) {
      throw new AppError(
        409,
        'BILL_LINES_ALREADY_BILLED',
        'Máy khác vừa xuất hoá đơn cho những món này. Xem lại rồi xuất lại.',
      )
    }
    throw error
  }

  return readBillView(connection, actor, billId)
}

/**
 * Xuất lại bill cho phần món còn hiệu lực sau khi bill cũ đã `VOIDED`; `null` khi không còn món nào.
 * Người gọi đã khoá lượt khách và huỷ bill cũ trong cùng transaction.
 *
 * `own`: món của chính bill cũ. Có nó thì bill mới chỉ giữ phần của những món đó còn trống, không gom món khác của bàn vào.
 */
export async function reissueBill(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  input: CloseBillInput,
  own?: readonly SplitSelection[],
  origin?: BillOrigin,
): Promise<BillView | null> {
  const visit = await readVisit(connection, actor, input.visitId, true)
  const vatRateBasisPoints = await lockVenue(connection, actor)
  if (visit.ended_at === null) await assertNoPendingCancellations(connection, actor, input.visitId)
  const available = new Map((await readBillableOrderLines(connection, actor, input.visitId))
    .map((line) => [line.orderLineId, line.remainingQuantity]))
  const selection = own?.map(({ orderLineId, quantity }) =>
    ({ orderLineId, quantity: Math.min(quantity, available.get(orderLineId) ?? 0) })).filter((line) => line.quantity > 0)
  if ((selection ?? [...available]).length === 0) return null
  return issueBill(connection, actor, visit, input, vatRateBasisPoints, {
    ...(selection ? { selection } : {}), ...(origin ? { origin } : {}),
  })
}

/** Món đang nằm trên một bill CHƯA THU, theo dòng đơn. Chỉ bill đã thu mới có hoàn tiền, nên không phải trừ. */
export async function readBillSources(
  connection: Queryable, actor: AuthenticatedActor, billId: number,
): Promise<SplitSelection[]> {
  const [rows] = await connection.execute<(RowDataPacket & { order_line_id: number | string; quantity: number | string })[]>(
    `SELECT order_line_id, SUM(quantity) AS quantity FROM bill_line_sources
      WHERE venue_id = ? AND bill_id = ? GROUP BY order_line_id ORDER BY order_line_id`,
    [actor.venueId, billId],
  )
  return rows.map((row) => ({ orderLineId: Number(row.order_line_id), quantity: Number(row.quantity) }))
}

export const splitLinesChanged = () => new AppError(
  409, 'SPLIT_LINES_CHANGED', 'Món của bàn vừa thay đổi trên máy khác. Tải lại rồi tách lại.')

/**
 * Bill chưa thu mà có món vừa bị huỷ hoặc giảm số lượng: tổng số đã lên bill của một dòng món vượt số còn hiệu lực.
 * Gọi thêm món không làm bill cũ sai, vì món mới lên bill khác.
 */
export function staleBillSql(bill: string): string {
  return `(${bill}.status = 'AWAITING_PAYMENT' AND EXISTS (
      SELECT 1 FROM bill_line_sources stale_s
        JOIN sales_order_lines stale_l ON stale_l.id = stale_s.order_line_id
       WHERE stale_s.venue_id = ${bill}.venue_id AND stale_s.bill_id = ${bill}.id
         AND stale_l.net_quantity < (
           SELECT SUM(${billedQuantitySql('all_s')}) FROM bill_line_sources all_s
             JOIN bills all_b ON all_b.venue_id = all_s.venue_id AND all_b.id = all_s.bill_id
            WHERE all_s.venue_id = stale_s.venue_id AND all_s.order_line_id = stale_s.order_line_id
              AND all_b.status <> 'VOIDED')))`
}

export async function billNeedsRecalculation(
  connection: Queryable,
  actor: AuthenticatedActor,
  billId: number,
): Promise<boolean> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT 1 FROM bills b WHERE b.venue_id = ? AND b.id = ? AND ${staleBillSql('b')}`,
    [actor.venueId, billId],
  )
  return rows.length > 0
}

/* ------------------------------- đọc một bill ----------------------------- */

interface BillRow extends RowDataPacket {
  id: number | string
  visit_id: number | string
  business_date: Date | string
  bill_code: string
  daily_seq: number | string
  revision: number | string
  status: BillStatus
  vat_rate_basis_points: number | string
  subtotal_vnd: number | string
  vat_vnd: number | string
  pre_round_total_vnd: number | string
  rounding_adjustment_vnd: number | string
  total_vnd: number | string
  line_count: number | string
  item_count: number | string
  closed_by_user_id: number | string
  closed_by_display_name: string
  closed_at: Date | string
  paid_by_user_id: number | string | null
  paid_by_display_name: string | null
  paid_at: Date | string | null
  qr_provider: string | null
  qr_payload: string | null
  qr_transfer_note: string | null
  needs_recalculation: number | string
  is_split: number | string
  split_from_bill_id: number | string | null
  split_note: string | null
  version: number | string
}

const billSelect = `SELECT b.id, b.visit_id, b.business_date, b.bill_code, b.daily_seq, b.revision, b.status,
       b.vat_rate_basis_points, b.subtotal_vnd, b.vat_vnd, b.pre_round_total_vnd,
       b.rounding_adjustment_vnd, b.total_vnd, b.line_count, b.item_count,
       b.closed_by_user_id, cu.display_name AS closed_by_display_name, b.closed_at,
       b.paid_by_user_id, pu.display_name AS paid_by_display_name, b.paid_at,
       b.qr_provider, b.qr_payload, b.qr_transfer_note, b.is_split, b.split_from_bill_id, b.split_note, b.version,
       ${staleBillSql('b')} AS needs_recalculation
     FROM bills b
     JOIN users cu ON cu.id = b.closed_by_user_id
     LEFT JOIN users pu ON pu.id = b.paid_by_user_id`

function actorOf(userId: unknown, displayName: string | null): BillActor | null {
  if (userId === null || userId === undefined || displayName === null) return null
  return { userId: Number(userId), displayName }
}

/** Bill đã thu bằng cách nào, vào tài khoản nào. Số tài khoản đọc từ chính mã QR đã lưu và đã che. */
async function readSettledPayment(
  connection: Queryable, actor: AuthenticatedActor, billId: number,
): Promise<SettledPaymentView | null> {
  const [rows] = await connection.execute<(RowDataPacket & {
    id: number | string
    method: SettledPaymentView['method']
    receiving_account: SettledPaymentView['receivingAccount']
    qr_payload: string | null
    overpaid_vnd: number | string | null
    proof_skip_reason: string | null
    proof_count: number | string
    card_reference: string | null
  })[]>(
    `SELECT p.id, p.method, p.receiving_account, p.qr_payload, p.overpaid_vnd, p.proof_skip_reason, p.card_reference,
            (SELECT COUNT(*) FROM bill_transfer_proofs pr WHERE pr.venue_id = p.venue_id AND pr.bill_id = p.bill_id) AS proof_count
       FROM bill_payments p WHERE p.venue_id = ? AND p.bill_id = ? AND p.status = 'CAPTURED'`,
    [actor.venueId, billId],
  )
  const row = rows[0]
  if (!row) return null
  const account = row.qr_payload === null ? null : savedQrBeneficiary(row.qr_payload).beneficiary
  return {
    paymentId: Number(row.id),
    method: row.method,
    receivingAccount: row.receiving_account,
    accountNumberMasked: account?.accountNumber ?? null,
    accountName: account?.accountName ?? null,
    overpaidVnd: Number(row.overpaid_vnd ?? 0),
    proofCount: Number(row.proof_count),
    proofSkipReason: row.proof_skip_reason,
    cardReference: row.card_reference,
  }
}

/**
 * `connection` cho phép đọc lại bill NGAY TRONG transaction vừa tạo nó, nên
 * response mang đúng trạng thái sẽ được commit — không phải trạng thái cũ đọc
 * từ pool ở ngoài.
 */
export async function readBillView(
  connection: Queryable,
  actor: AuthenticatedActor,
  billId: number,
): Promise<BillView> {
  const [rows] = await connection.execute<BillRow[]>(
    `${billSelect} WHERE b.organization_id = ? AND b.venue_id = ? AND b.id = ?`,
    [actor.organizationId, actor.venueId, billId],
  )
  const row = rows[0]
  // 404 chứ không 403 khi bill thuộc quán khác: một 403 nói với người gọi rằng
  // bill đó có tồn tại.
  if (!row) throw new AppError(404, 'BILL_NOT_FOUND', 'Không tìm thấy bill trong địa điểm này.')

  const visitId = Number(row.visit_id)
  const [lineRows] = await connection.execute<(RowDataPacket & {
    line_no: number | string
    source_order_line_id: number | string
    item_code: string
    item_name: string
    variant_display_name: string
    unit_code: string
    note: string | null
    quantity: number | string
    unit_price_vnd: number | string
    amount_vnd: number | string
    order_round: number | string
    line_state: BillLineState
  })[]>(
    // Đợt gọi và trạng thái chế biến KHÔNG lưu trên `bill_lines`: chúng thuộc
    // về dòng đơn, và một dòng bill gộp nhiều dòng đơn. Đọc qua
    // `bill_line_sources`, lấy đợt sớm nhất và coi cả dòng là "đang làm" nếu
    // còn bất kỳ phần nào chưa mang ra.
    `SELECT bl.line_no, bl.source_order_line_id, bl.item_code, bl.item_name,
            bl.variant_display_name, bl.unit_code, bl.note, bl.quantity,
            bl.unit_price_vnd, bl.amount_vnd,
            MIN(o.visit_sequence) AS order_round,
            IF(MIN(${LINE_STATE_SQL} = 'SERVED') = 1, 'SERVED', 'MAKING') AS line_state
       FROM bill_lines bl
       LEFT JOIN bill_line_sources bs ON bs.bill_line_id = bl.id
       LEFT JOIN sales_order_lines l ON l.id = bs.order_line_id
       LEFT JOIN sales_orders o ON o.venue_id = l.venue_id AND o.id = l.order_id
       LEFT JOIN preparation_tickets pt
         ON pt.venue_id = l.venue_id AND pt.order_id = l.order_id
        AND pt.station = l.preparation_station
      WHERE bl.venue_id = ? AND bl.bill_id = ?
      GROUP BY bl.id, bl.line_no, bl.source_order_line_id, bl.item_code, bl.item_name,
               bl.variant_display_name, bl.unit_code, bl.note, bl.quantity,
               bl.unit_price_vnd, bl.amount_vnd
      ORDER BY bl.line_no`,
    [actor.venueId, billId],
  )
  const [chargeRows] = await connection.execute<(RowDataPacket & {
    sequence_no: number | string
    charge_code: BillChargeView['chargeCode']
    basis_amount_vnd: number | string
    rate_basis_points: number | string | null
    signed_amount_vnd: number | string
    explanation: string
  })[]>(
    `SELECT sequence_no, charge_code, basis_amount_vnd, rate_basis_points, signed_amount_vnd, explanation
       FROM bill_charge_lines WHERE venue_id = ? AND bill_id = ? ORDER BY sequence_no`,
    [actor.venueId, billId],
  )

  const [context, orderCount, qrConfig, backupConfig, settledPayment, features, merges, refundsByBill] = await Promise.all([
    readVisitContext(connection, actor, visitId),
    countOrders(connection, actor, visitId),
    readQrConfiguration(connection, actor),
    readBackupQrConfiguration(connection, actor),
    readSettledPayment(connection, actor, billId),
    readPaymentFeatures(actor, connection),
    readBillMerges(connection, actor, [billId]),
    readRefunds(connection, actor, [billId]),
  ])
  const totalVnd = readMoney(row.total_vnd, 'total_vnd')
  const backupQr = row.status === 'AWAITING_PAYMENT' ? qrFor(backupConfig, row.bill_code, totalVnd) : null

  return {
    id: Number(row.id),
    billCode: row.bill_code,
    shortCode: billShortCode(Number(row.daily_seq)),
    visitId,
    businessDate: businessDateString(row.business_date),
    revision: Number(row.revision),
    status: row.status,
    ...context,
    // `roundCount` của một TỜ là số đợt gọi món nằm TRÊN tờ đó, không phải số
    // đợt của cả Phiên. V12 cho một Phiên nhiều tờ, nên hai con số khác nhau,
    // và tờ hoá đơn đưa cho khách phải nói về chính nó: một tờ gom đợt 1-2 mà
    // in "3 đợt" là một tờ hoá đơn sai.
    roundCount: new Set(lineRows.map((line) => Number(line.order_round ?? 1))).size,
    orderCount,
    lineCount: Number(row.line_count),
    itemCount: Number(row.item_count),
    lines: lineRows.map((line): BillLineView => ({
      lineNo: Number(line.line_no),
      orderRound: Number(line.order_round ?? 1),
      state: line.line_state ?? 'SERVED',
      sourceOrderLineId: Number(line.source_order_line_id),
      itemCode: line.item_code,
      itemName: line.item_name,
      variantDisplayName: line.variant_display_name,
      unitCode: line.unit_code,
      note: redactPhoneNumbersInNote(line.note),
      quantity: Number(line.quantity),
      unitPriceVnd: readMoney(line.unit_price_vnd, 'unit_price_vnd'),
      amountVnd: readMoney(line.amount_vnd, 'amount_vnd'),
    })),
    charges: chargeRows.map((charge): BillChargeView => ({
      sequenceNo: Number(charge.sequence_no),
      chargeCode: charge.charge_code,
      basisAmountVnd: readMoney(charge.basis_amount_vnd, 'basis_amount_vnd'),
      rateBasisPoints: charge.rate_basis_points === null ? null : Number(charge.rate_basis_points),
      signedAmountVnd: Number(charge.signed_amount_vnd),
      explanation: charge.explanation,
    })),
    subtotalVnd: readMoney(row.subtotal_vnd, 'subtotal_vnd'),
    vatRateBasisPoints: Number(row.vat_rate_basis_points),
    vatVnd: readMoney(row.vat_vnd, 'vat_vnd'),
    preRoundTotalVnd: readMoney(row.pre_round_total_vnd, 'pre_round_total_vnd'),
    roundingAdjustmentVnd: readMoney(row.rounding_adjustment_vnd, 'rounding_adjustment_vnd'),
    totalVnd: readMoney(row.total_vnd, 'total_vnd'),
    closedBy: actorOf(row.closed_by_user_id, row.closed_by_display_name) ?? {
      userId: Number(row.closed_by_user_id),
      displayName: '',
    },
    closedAt: isoDateTime(row.closed_at),
    paidBy: actorOf(row.paid_by_user_id, row.paid_by_display_name),
    paidAt: row.paid_at === null ? null : isoDateTime(row.paid_at),
    qr: row.qr_payload === null
      ? null
      : {
          provider: row.qr_provider ?? 'VIETQR_DYNAMIC',
          payload: row.qr_payload,
          transferNote: row.qr_transfer_note ?? '',
          ...savedQrBeneficiary(row.qr_payload, qrConfig),
          amountVnd: totalVnd,
        },
    backupQr: backupQr && {
      provider: backupQr.provider,
      payload: backupQr.payload,
      transferNote: backupQr.transferNote,
      ...savedQrBeneficiary(backupQr.payload, backupConfig),
      amountVnd: totalVnd,
    },
    settledPayment,
    needsRecalculation: Number(row.needs_recalculation) === 1,
    // Chuyển khoản chỉ dùng được khi hoá đơn có QR. Thiếu cấu hình thì thẻ bị
    // khoá kèm lý do, và Tiền mặt vẫn chạy (TN-09-K4).
    paymentMethods: paymentMethodOptions(features).map((option) =>
      option.method === 'BANK_TRANSFER' && row.qr_payload === null
        ? {
            ...option,
            available: false,
            reason: 'Chưa cấu hình tài khoản nhận tiền của quán.',
          }
        : option),
    notAvailable: BILL_FEATURES_IN_DEVELOPMENT.filter((flag) => !(features.splitMerge && flag.feature === 'SPLIT_BILL')),
    isSplit: Number(row.is_split) === 1,
    splitFromBillId: row.split_from_bill_id === null ? null : Number(row.split_from_bill_id),
    splitNote: row.split_note,
    merge: merges.get(billId) ?? null,
    refunds: refundsByBill.get(billId) ?? [],
    refundedVnd: refundedTotal(refundsByBill.get(billId)),
    version: Number(row.version),
  }
}

export async function getBill(actor: AuthenticatedActor, billId: number): Promise<BillView> {
  return readBillView(databasePool, actor, billId)
}


/* --------------------- NA-45: mọi hoá đơn của một Phiên -------------------- */

/**
 * Mọi hoá đơn của một Phiên, cộng phần món chưa lên hoá đơn nào.
 *
 * Màn Thu ngân của NA-45 đọc đúng endpoint này cho các bước Chi tiết → Chọn
 * phương thức → Thu tiền. V12 làm nó cần thiết: một Phiên có thể vừa có bill đã
 * thu, vừa có bill đang chờ, vừa còn món chưa xuất — ba thứ phải đọc trong MỘT
 * lần, nếu không màn hình ghép từ hai lần gọi và cho ra một bức tranh chắp vá.
 *
 * `status` là trạng thái nhìn TỪ PHÍA THU TIỀN, không phải `waiterVisitPhase`:
 * - `PAID` — Phiên đã đóng và đã thu đủ.
 * - `CLOSED_UNPAID` — Phiên đóng (cắt ca 05:00 hoặc trả bàn tay) mà vẫn còn bill
 *   chưa thu hoặc còn món chưa lên bill. Thu ngân vẫn thu bù được.
 * - `AWAITING_PAYMENT` — còn hoá đơn chưa thu và không còn món nào chưa xuất.
 * - `SERVING` — mọi trường hợp còn lại, kể cả khi đang có bill chưa thu mà
 *   khách vừa gọi thêm (TN-13-K4).
 */
export async function getSessionBills(
  actor: AuthenticatedActor,
  visitId: number,
): Promise<SessionBillsView> {
  const visit = await readVisit(databasePool, actor, visitId, false)
  const [context, signals, unbilled, billRows, waiting] = await Promise.all([
    readVisitContext(databasePool, actor, visitId),
    databasePool.execute<(RowDataPacket & VisitSignalRow)[]>(
      `SELECT v.ended_at, ${VISIT_SIGNAL_COLUMNS} FROM visits v ${VISIT_SIGNAL_JOINS}
        WHERE v.organization_id = ? AND v.venue_id = ? AND v.id = ?`,
      [actor.organizationId, actor.venueId, visitId],
    ).then(([rows]) => toVisitSignals(rows[0]!)),
    readBillableLines(databasePool, actor, visitId),
    databasePool.execute<(RowDataPacket & { id: number | string })[]>(
      `SELECT id FROM bills WHERE venue_id = ? AND visit_id = ? AND status <> 'VOIDED' ORDER BY revision`,
      [actor.venueId, visitId],
    ).then(([rows]) => rows),
    readWaitingOrders(actor, [visitId]),
  ])

  const bills: BillView[] = []
  for (const row of billRows) {
    bills.push(await readBillView(databasePool, actor, Number(row.id)))
  }

  const hasUnpaid = bills.some((bill) => bill.status === 'AWAITING_PAYMENT')
  const closed = visit.ended_at !== null
  const status: SessionBillsView['status'] = closed
    ? (hasUnpaid || unbilled.length > 0 ? 'CLOSED_UNPAID' : 'PAID')
    : hasUnpaid && unbilled.length === 0
      ? 'AWAITING_PAYMENT'
      : 'SERVING'

  return {
    visitId,
    ...context,
    ...signals,
    status,
    unbilledLineCount: unbilled.length,
    unbilledLines: unbilled.map(toLineView),
    pendingOrders: waiting.get(visitId) ?? [],
    bills,
    version: Number(visit.version ?? 1),
  }
}

/* --------------------------- Màn 1: Phiên đang mở ------------------------- */

interface ListRow extends RowDataPacket, VisitSignalRow {
  unpaid_note: string | null
  visit_id: number | string
  started_at: Date | string
  visit_version: number | string
  bill_id: number | string | null
  bill_code: string | null
  daily_seq: number | string | null
  bill_status: BillStatus | null
  closed_at: Date | string | null
  business_date: Date | string
  ended_at: Date | string | null
  vat_rate_basis_points: number | string
  bill_vat_rate_basis_points: number | string | null
  outstanding_count: number | string
  item_count: number | string | null
  subtotal_vnd: number | string | null
  vat_vnd: number | string | null
  pre_round_total_vnd: number | string | null
  rounding_adjustment_vnd: number | string | null
  total_vnd: number | string | null
  unpaid_bill_count: number | string | null
  unpaid_total_vnd: number | string | null
  unpaid_item_count: number | string | null
  unpaid_split: number | string | null
}

/**
 * Màn 1 — mọi Phiên CHƯA thanh toán của một ngày kinh doanh.
 *
 * Một cụm bàn ghép cho ra ĐÚNG MỘT hàng, vì cả cụm dùng một `visits.id`. Đó là
 * yêu cầu "cụm bàn ghép chỉ có 1 thẻ" của mockup, và nó không cần code riêng —
 * chỉ cần không GROUP BY theo bàn.
 *
 * Phiên chưa chốt bill vẫn xuất hiện, với `status = 'SERVING'` và tổng tính
 * sống từ món đang có. Hai lý do: bộ lọc của mockup có nhóm "Đang phục vụ", và
 * Thu ngân cần thấy bàn nào sắp tới lượt chứ không chỉ bàn đã chốt.
 *
 * V12 bỏ ràng buộc "mỗi Phiên một hoá đơn mở", nên phần hoá đơn phải GOM trước
 * khi join: một `LEFT JOIN bills` thẳng sẽ nhân hàng của Phiên lên theo số hoá
 * đơn chưa thu, và cụm bàn ghép lại hiện hai thẻ — đúng cái mockup cấm.
 */
export async function listOpenBills(
  actor: AuthenticatedActor,
  businessDate: string,
): Promise<BillListView> {
  const rows = await readListRows(
    actor,
    'v.business_date = ? AND v.ended_at IS NULL AND v.paid_marked_at IS NULL ORDER BY v.started_at',
    [businessDate],
  )
  const items: BillListItem[] = []
  const merges = await readVisitMerges(databasePool, actor, rows.map((row) => Number(row.visit_id)))
  for (const row of rows) items.push(await toListItem(actor, row, merges))

  const awaitingPayment = items.filter((item) => item.status === 'AWAITING_PAYMENT').length
  return {
    businessDate,
    counts: {
      all: items.length,
      serving: items.length - awaitingPayment,
      awaitingPayment,
    },
    items,
  }
}

const OUTSTANDING_LIMIT = 100

/**
 * Tiền chưa thu mà Màn 1 của ca đang chạy không thấy: lượt của ca trước còn mở (đóng ngày 05:00 không đóng lượt còn nợ)
 * và lượt đã đóng. Không có danh sách này thì không ai thu được khoản đó nữa.
 */
export async function listOutstandingBills(actor: AuthenticatedActor): Promise<OutstandingBillsView> {
  const currentDate = businessDateAt(applicationNow(), await getVenueShift(actor))
  const rows = await readListRows(
    actor,
    `(v.ended_at IS NOT NULL OR v.business_date < ?) AND v.paid_marked_at IS NULL AND ${unpaidVisitSql('v')}
      ORDER BY COALESCE(v.ended_at, v.started_at) DESC, v.id DESC LIMIT ${OUTSTANDING_LIMIT}`,
    [currentDate],
  )
  const merges = await readVisitMerges(databasePool, actor, rows.map((row) => Number(row.visit_id)))
  const items: OutstandingBillsView['items'] = []
  for (const row of rows) {
    items.push({
      ...await toListItem(actor, row, merges),
      businessDate: businessDateString(row.business_date),
      endedAt: row.ended_at === null ? null : isoDateTime(row.ended_at),
      note: row.unpaid_note,
    })
  }
  return { totalCount: Number(rows[0]?.outstanding_count ?? 0), items }
}

async function readListRows(actor: AuthenticatedActor, condition: string, values: string[] = []): Promise<ListRow[]> {
  const [rows] = await databasePool.execute<ListRow[]>(
    `SELECT v.id AS visit_id, v.started_at, v.version AS visit_version, v.business_date, v.ended_at,
            COUNT(*) OVER () AS outstanding_count, b.vat_rate_basis_points AS bill_vat_rate_basis_points,
            b.id AS bill_id, b.bill_code, b.daily_seq, b.status AS bill_status, b.closed_at,
            ve.vat_rate_basis_points, b.item_count,
            b.subtotal_vnd, b.vat_vnd, b.pre_round_total_vnd, b.rounding_adjustment_vnd, b.total_vnd,
            unpaid.bill_count AS unpaid_bill_count,
            unpaid.total_vnd AS unpaid_total_vnd,
            unpaid.item_count AS unpaid_item_count, unpaid.has_split AS unpaid_split, vn.note AS unpaid_note, ${VISIT_SIGNAL_COLUMNS}
       FROM visits v
       ${VISIT_SIGNAL_JOINS}
       LEFT JOIN visit_unpaid_notes AS vn ON vn.venue_id = v.venue_id AND vn.visit_id = v.id
       JOIN venues ve ON ve.organization_id = v.organization_id AND ve.id = v.venue_id
       LEFT JOIN (
              SELECT venue_id, visit_id,
                     COUNT(*) AS bill_count,
                     SUM(total_vnd) AS total_vnd,
                     SUM(item_count) AS item_count,
                     MAX(is_split) AS has_split,
                     MIN(id) AS oldest_bill_id
                FROM bills
               WHERE venue_id = ? AND status = 'AWAITING_PAYMENT'
               GROUP BY venue_id, visit_id
            ) unpaid ON unpaid.venue_id = v.venue_id AND unpaid.visit_id = v.id
       LEFT JOIN bills b ON b.venue_id = v.venue_id AND b.id = unpaid.oldest_bill_id
      WHERE v.organization_id = ? AND v.venue_id = ? AND ${condition}`,
    [actor.venueId, actor.organizationId, actor.venueId, ...values],
  )
  return rows
}

async function toListItem(
  actor: AuthenticatedActor, row: ListRow, merges: ReadonlyMap<number, BillMergeRef>,
): Promise<BillListItem> {
  const visitId = Number(row.visit_id)
  const [context, orderCount] = await Promise.all([
    readVisitContext(databasePool, actor, visitId),
    countOrders(databasePool, actor, visitId),
  ])
  // Bàn chưa chốt bill thì chưa có con số nào được khoá, nên tổng được tính
  // sống từ món đang có — cùng công thức, cùng hàm, nên con số trên thẻ Phiên
  // không bao giờ lệch con số trên tờ bill sau khi chốt.
  const closed = row.bill_id !== null
  // V12: món gọi thêm SAU khi đã xuất hoá đơn vẫn phải được cộng vào số nợ,
  // nên phần chưa lên hoá đơn luôn được tính, kể cả khi Phiên đã có bill.
  const lines = await readBillableLines(databasePool, actor, visitId)
  const live = buildBillTotals(lines, Number(row.vat_rate_basis_points))
  const unbilledItemCount = lines.reduce((sum, line) => sum + line.quantity, 0)
  const unpaidBillCount = Number(row.unpaid_bill_count ?? 0)
  const unpaidBillsTotalVnd = row.unpaid_total_vnd === null ? 0 : readMoney(row.unpaid_total_vnd, 'unpaid_total_vnd')
  const unpaidBillsItemCount = Number(row.unpaid_item_count ?? 0)

  return {
    billId: closed ? Number(row.bill_id) : null,
    billCode: row.bill_code,
    shortCode: row.daily_seq === null ? null : billShortCode(Number(row.daily_seq)),
    visitId,
    ...context,
    ...toVisitSignals(row),
    status: closed ? (row.bill_status ?? 'AWAITING_PAYMENT') : 'SERVING',
    orderCount,
    itemCount: unpaidBillsItemCount + unbilledItemCount,
    startedAt: isoDateTime(row.started_at),
    closedAt: row.closed_at === null ? null : isoDateTime(row.closed_at),
    unpaidBillCount,
    version: Number(row.visit_version ?? 1),
    dueTotalVnd: unpaidBillsTotalVnd + live.totalVnd,
    merge: merges.get(visitId) ?? null,
    hasSplitBill: Boolean(Number(row.unpaid_split ?? 0)),
    subtotalVnd: closed ? readMoney(row.subtotal_vnd, 'subtotal_vnd') : live.subtotalVnd,
    // Bill đã xuất giữ thuế suất của chính nó, kể cả khi quán đổi cấu hình sau đó.
    vatRateBasisPoints: Number(closed ? row.bill_vat_rate_basis_points : row.vat_rate_basis_points),
    vatVnd: closed ? readMoney(row.vat_vnd, 'vat_vnd') : live.vatVnd,
    preRoundTotalVnd: closed ? readMoney(row.pre_round_total_vnd, 'pre_round_total_vnd') : live.preRoundTotalVnd,
    roundingAdjustmentVnd: closed
      ? readMoney(row.rounding_adjustment_vnd, 'rounding_adjustment_vnd')
      : live.roundingAdjustmentVnd,
    totalVnd: closed ? readMoney(row.total_vnd, 'total_vnd') : live.totalVnd,
  }
}
