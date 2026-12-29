/** Bill nào đang nằm trong nhóm gộp nào. Tách riêng để đọc bill, thu tiền và gộp bill cùng dùng mà không gọi vòng nhau. */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { tableCodesSql } from '../reports/report-sql.js'
import { socialLabelSql } from '../tables/social-table.js'
import type { BillMergeRef } from './bill.model.js'

type Executor = Pick<PoolConnection, 'execute'>

/** Tên chỗ ngồi của một lượt: nhãn khách đứng, hoặc mã bàn. */
export const placeSql = (visit = 'v') => `COALESCE(${socialLabelSql(`${visit}.venue_id`, `${visit}.id`)}, ${tableCodesSql(visit)})`

interface MembershipRow extends RowDataPacket {
  bill_id: number | string
  merge_id: number | string
  status: BillMergeRef['status']
  payer_visit_id: number | string
  payer: string | null
  merged_at: Date | string
  merged_by: string
}

const iso = (value: Date | string) => (value instanceof Date ? value : new Date(`${value}Z`)).toISOString()
const marks = (ids: readonly number[]) => ids.map(() => '?').join(', ')

const membershipSelect = `SELECT mm.bill_id, m.id AS merge_id, m.status, m.payer_visit_id, ${placeSql('pv')} AS payer, mm.merged_at,
       u.display_name AS merged_by
  FROM bill_merge_members AS mm
  JOIN bill_merges AS m ON m.venue_id = mm.venue_id AND m.id = mm.merge_id
  JOIN visits AS pv ON pv.venue_id = m.venue_id AND pv.id = m.payer_visit_id
  JOIN users AS u ON u.id = mm.merged_by_user_id`

const toRef = (row: MembershipRow): BillMergeRef => ({
  id: Number(row.merge_id),
  status: row.status,
  payerVisitId: Number(row.payer_visit_id),
  payerTableLabel: row.payer ?? '—',
  mergedAt: iso(row.merged_at),
  mergedBy: row.merged_by,
})

/** Nhóm của từng bill, kể cả nhóm đã thu. Bill đã rời nhóm thì không có. */
export async function readBillMerges(
  executor: Executor, actor: AuthenticatedActor, billIds: readonly number[],
): Promise<Map<number, BillMergeRef>> {
  if (!billIds.length) return new Map()
  const [rows] = await executor.execute<MembershipRow[]>(
    `${membershipSelect} WHERE mm.venue_id = ? AND mm.bill_id IN (${marks(billIds)}) AND mm.removed_at IS NULL`,
    [actor.venueId, ...billIds],
  )
  return new Map(rows.map((row) => [Number(row.bill_id), toRef(row)]))
}

export const billInMerge = (merge: BillMergeRef, billId?: number) => new AppError(409, 'BILL_IN_MERGE',
  `Bill này đã gộp vào bill bàn ${merge.payerTableLabel}. Thu ở bill gộp, hoặc bỏ gộp trước.`,
  { mergeId: merge.id, payerTableLabel: merge.payerTableLabel, ...(billId === undefined ? {} : { billId }) })

/** Bill trong nhóm đang mở chỉ thu được ở bill gộp. Gọi khi đang giữ khoá lượt khách của các bill này. */
export async function assertNotInMerge(
  connection: PoolConnection, actor: AuthenticatedActor, billIds: readonly number[],
): Promise<void> {
  for (const [billId, merge] of await readBillMerges(connection, actor, billIds)) {
    if (merge.status === 'OPEN') throw billInMerge(merge, billId)
  }
}

/** Nhóm đang mở mà lượt khách này có bill trong đó, hoặc đang đứng ra trả. */
export async function readVisitMerges(
  executor: Executor, actor: AuthenticatedActor, visitIds: readonly number[],
): Promise<Map<number, BillMergeRef>> {
  if (!visitIds.length) return new Map()
  const [rows] = await executor.execute<(MembershipRow & { visit_id: number | string })[]>(
    `SELECT member.*, b.visit_id FROM (${membershipSelect} WHERE m.venue_id = ? AND m.status = 'OPEN' AND mm.removed_at IS NULL) AS member
       JOIN bills AS b ON b.venue_id = ? AND b.id = member.bill_id`,
    [actor.venueId, actor.venueId],
  )
  const merges = new Map<number, BillMergeRef>()
  for (const row of rows) {
    for (const visitId of [Number(row.visit_id), Number(row.payer_visit_id)]) {
      if (visitIds.includes(visitId) && !merges.has(visitId)) merges.set(visitId, toRef(row))
    }
  }
  return merges
}

export async function countOpenMerges(executor: Executor, scope: { venueId: number }): Promise<number> {
  const [rows] = await executor.execute<(RowDataPacket & { total: number | string })[]>(
    "SELECT COUNT(*) AS total FROM bill_merges WHERE venue_id = ? AND status = 'OPEN'", [scope.venueId])
  return Number(rows[0]!.total)
}

/** Giữ dòng nhóm. Chỉ gọi khi đã khoá xong lượt khách và bill cần dùng. */
export async function lockMerge(
  connection: PoolConnection, actor: AuthenticatedActor, mergeId: number,
): Promise<{ id: number; status: BillMergeRef['status']; payerVisitId: number }> {
  const [rows] = await connection.execute<(RowDataPacket & { status: BillMergeRef['status']; payer_visit_id: number | string })[]>(
    'SELECT status, payer_visit_id FROM bill_merges WHERE organization_id = ? AND venue_id = ? AND id = ? FOR UPDATE',
    [actor.organizationId, actor.venueId, mergeId],
  )
  if (!rows[0]) throw new AppError(404, 'MERGE_NOT_FOUND', 'Không tìm thấy bill gộp này.')
  return { id: mergeId, status: rows[0].status, payerVisitId: Number(rows[0].payer_visit_id) }
}

/** Rời nhóm; giữ dòng để tra lại. */
export async function leaveMerge(connection: PoolConnection, actor: AuthenticatedActor, billId: number): Promise<void> {
  await connection.execute(
    'UPDATE bill_merge_members SET removed_at = UTC_TIMESTAMP(3) WHERE venue_id = ? AND active_slot = ?', [actor.venueId, billId])
}

/** Vào nhóm. Bill thay cho bill cũ của nhóm thì giữ giờ và người gộp của bill cũ (`replacing`). */
export async function joinMerge(
  connection: PoolConnection, actor: AuthenticatedActor, mergeId: number, billId: number, replacing?: number,
): Promise<void> {
  if (replacing === undefined) {
    await connection.execute(
      'INSERT INTO bill_merge_members (venue_id, merge_id, bill_id, merged_by_user_id) VALUES (?, ?, ?, ?)',
      [actor.venueId, mergeId, billId, actor.userId])
    return
  }
  await connection.execute(
    `INSERT INTO bill_merge_members (venue_id, merge_id, bill_id, merged_by_user_id, merged_at)
     SELECT venue_id, merge_id, ?, merged_by_user_id, merged_at FROM bill_merge_members
      WHERE venue_id = ? AND merge_id = ? AND bill_id = ? ORDER BY id DESC LIMIT 1`,
    [billId, actor.venueId, mergeId, replacing])
}

/** Một bàn thì không còn là gộp: trả mọi bill về bàn cũ. `payerLeft`: bàn đứng ra trả vừa rời nhóm. */
export async function dissolveIfAlone(
  connection: PoolConnection, actor: AuthenticatedActor, merge: { id: number; payerVisitId: number }, payerLeft = false,
): Promise<void> {
  const [rows] = await connection.execute<(RowDataPacket & { visit_id: number | string })[]>(
    `SELECT DISTINCT b.visit_id FROM bill_merge_members AS mm JOIN bills AS b ON b.venue_id = mm.venue_id AND b.id = mm.bill_id
      WHERE mm.venue_id = ? AND mm.merge_id = ? AND mm.removed_at IS NULL`, [actor.venueId, merge.id])
  const visits = rows.map((row) => Number(row.visit_id))
  if (visits.length > 1 && !(payerLeft && !visits.includes(merge.payerVisitId))) return
  await connection.execute(
    'UPDATE bill_merge_members SET removed_at = UTC_TIMESTAMP(3) WHERE venue_id = ? AND merge_id = ? AND removed_at IS NULL',
    [actor.venueId, merge.id])
  await connection.execute(
    "UPDATE bill_merges SET status = 'DISSOLVED', closed_at = UTC_TIMESTAMP(3) WHERE venue_id = ? AND id = ?", [actor.venueId, merge.id])
}
