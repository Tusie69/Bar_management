/** Phần trang "Đề xuất chi" đọc và sửa. Mọi câu lệnh đều lọc theo quán của phiên đăng nhập. */
import type { RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { logPaymentAction } from '../bills/payment-log.js'
import { inTransaction } from '../bills/transaction.js'
import type { VenueScope } from '../venues/venue-config.js'
import { PROPOSAL_STATUSES, type ProposalStatus } from './spending.model.js'

export const ANONYMOUS_SENDER = 'anonymous'
const BOT_STALE_MINUTES = 10

export interface ProposalFilter {
  /** Nửa đêm giờ Việt Nam của ngày đầu, và của ngày ngay sau ngày cuối. */
  since: Date
  before: Date
  sender: number | typeof ANONYMOUS_SENDER | null
  minVnd: number | null
  maxVnd: number | null
  unknownAmount: boolean
}

export interface ProposalView {
  id: number
  code: number
  status: ProposalStatus
  content: string
  amountVnd: number | null
  amountIsManual: boolean
  senderName: string
  sentAt: string
  decidedName: string | null
  decidedAt: string | null
  rejectReason: string | null
  paidName: string | null
  paidAt: string | null
  paidBeforeApproval: boolean
  editedAfterDecision: boolean
  receiptCount: number
  version: number
}

interface ProposalRow extends RowDataPacket {
  id: string; code: number; status: ProposalStatus; content: string; amount_vnd: string | null; amount_is_manual: number
  sender_name: string; sent_at: Date; decided_name: string | null; decided_at: Date | null; reject_reason: string | null
  paid_name: string | null; paid_at: Date | null; paid_before_approval: number; edited_after_decision: number
  receipt_count: string | number; version: number
}

const PROPOSAL_COLUMNS = `p.id, p.code, p.status, p.content, p.amount_vnd, p.amount_is_manual, p.sender_name, p.sent_at,
  p.decided_name, p.decided_at, p.reject_reason, p.paid_name, p.paid_at, p.paid_before_approval, p.edited_after_decision, p.version,
  (SELECT COUNT(*) FROM spending_receipts r WHERE r.venue_id = p.venue_id AND r.proposal_id = p.id) AS receipt_count`

const isoOf = (value: Date | null) => value?.toISOString() ?? null

const viewOf = (row: ProposalRow): ProposalView => ({
  id: Number(row.id), code: Number(row.code), status: row.status, content: row.content,
  amountVnd: row.amount_vnd === null ? null : Number(row.amount_vnd), amountIsManual: Number(row.amount_is_manual) === 1,
  senderName: row.sender_name, sentAt: row.sent_at.toISOString(),
  decidedName: row.decided_name, decidedAt: isoOf(row.decided_at), rejectReason: row.reject_reason,
  paidName: row.paid_name, paidAt: isoOf(row.paid_at), paidBeforeApproval: Number(row.paid_before_approval) === 1,
  editedAfterDecision: Number(row.edited_after_decision) === 1, receiptCount: Number(row.receipt_count), version: Number(row.version),
})

/** Danh sách theo bộ lọc, chưa lọc trạng thái: tổng của bốn trạng thái phải cùng tính trên danh sách này. */
export async function listProposals({ venueId }: VenueScope, filter: ProposalFilter): Promise<ProposalView[]> {
  const where = ['p.venue_id = ?', 'p.sent_at >= ?', 'p.sent_at < ?']
  const values: (string | number | Date)[] = [venueId, filter.since, filter.before]
  const add = (condition: string, value: number) => { where.push(condition); values.push(value) }
  if (filter.sender === ANONYMOUS_SENDER) where.push('p.sender_telegram_id IS NULL')
  else if (filter.sender !== null) add('p.sender_telegram_id = ?', filter.sender)
  if (filter.unknownAmount) where.push('p.amount_vnd IS NULL')
  if (filter.minVnd !== null) add('p.amount_vnd >= ?', filter.minVnd)
  if (filter.maxVnd !== null) add('p.amount_vnd <= ?', filter.maxVnd)
  const [rows] = await databasePool.execute<ProposalRow[]>(
    `SELECT ${PROPOSAL_COLUMNS} FROM spending_proposals p WHERE ${where.join(' AND ')} ORDER BY p.sent_at DESC, p.id DESC`, values)
  return rows.map(viewOf)
}

export const totalsOf = (proposals: readonly ProposalView[]) => PROPOSAL_STATUSES.map((status) => {
  const own = proposals.filter((proposal) => proposal.status === status)
  return {
    status, count: own.length, amountVnd: own.reduce((sum, { amountVnd }) => sum + (amountVnd ?? 0), 0),
    unknownCount: own.filter(({ amountVnd }) => amountVnd === null).length,
  }
})

/** Người đã từng gửi đề xuất, kèm tên mới nhất bot thấy. */
export async function listSenders({ venueId }: VenueScope): Promise<{ key: string; name: string }[]> {
  const [rows] = await databasePool.execute<(RowDataPacket & { id: string | null; name: string })[]>(
    `SELECT p.sender_telegram_id AS id, COALESCE(MAX(t.display_name), MAX(p.sender_name)) AS name
       FROM spending_proposals p
       LEFT JOIN telegram_people t ON t.venue_id = p.venue_id AND t.telegram_user_id = p.sender_telegram_id
      WHERE p.venue_id = ? GROUP BY p.sender_telegram_id`, [venueId])
  return rows
    .map((row) => row.id === null ? { key: ANONYMOUS_SENDER, name: 'Ẩn danh' } : { key: String(row.id), name: row.name })
    .sort((a, b) => a.name.localeCompare(b.name, 'vi'))
}

export async function botStatus({ venueId }: VenueScope): Promise<{ lastOkAt: string | null; isStale: boolean; isLinked: boolean }> {
  const [rows] = await databasePool.execute<(RowDataPacket & { last_ok_at: Date | null; fresh: number | string | null; linked: number | string })[]>(
    `SELECT last_ok_at, last_ok_at > UTC_TIMESTAMP(3) - INTERVAL ${BOT_STALE_MINUTES} MINUTE AS fresh,
            EXISTS (SELECT 1 FROM telegram_chats WHERE venue_id = ?) AS linked
       FROM telegram_state WHERE id = 1`, [venueId])
  const row = rows[0]
  return { lastOkAt: isoOf(row?.last_ok_at ?? null), isStale: Number(row?.fresh ?? 0) !== 1, isLinked: Number(row?.linked ?? 0) === 1 }
}

const notFound = () => new AppError(404, 'SPENDING_PROPOSAL_NOT_FOUND', 'Không tìm thấy đề xuất này.')

export async function readProposal({ venueId }: VenueScope, id: number) {
  const [proposals] = await databasePool.execute<ProposalRow[]>(
    `SELECT ${PROPOSAL_COLUMNS} FROM spending_proposals p WHERE p.venue_id = ? AND p.id = ?`, [venueId, id])
  if (!proposals[0]) throw notFound()
  const [events] = await databasePool.execute<(RowDataPacket & {
    id: string; kind: string; occurred_at: Date; actor_name: string; user_id: string | null; detail: Record<string, unknown>
  })[]>(
    `SELECT id, kind, occurred_at, actor_name, user_id, detail FROM spending_events
      WHERE venue_id = ? AND proposal_id = ? ORDER BY id`, [venueId, id])
  const [receipts] = await databasePool.execute<(RowDataPacket & {
    id: string; sent_name: string; sent_at: Date; byte_size: number | null; last_code: string | null; next_attempt_at: Date | null
  })[]>(
    `SELECT id, sent_name, sent_at, byte_size, last_code, next_attempt_at FROM spending_receipts
      WHERE venue_id = ? AND proposal_id = ? ORDER BY id`, [venueId, id])
  return {
    proposal: viewOf(proposals[0]),
    events: events.map((row) => ({
      id: Number(row.id), kind: row.kind, occurredAt: row.occurred_at.toISOString(), actorName: row.actor_name,
      isFromWeb: row.user_id !== null, detail: row.detail,
    })),
    receipts: receipts.map((row) => ({
      id: Number(row.id), sentName: row.sent_name, sentAt: row.sent_at.toISOString(), hasImage: row.byte_size !== null,
      willRetry: row.next_attempt_at !== null, lastCode: row.last_code,
    })),
  }
}

export async function readReceipt({ venueId }: VenueScope, proposalId: number, receiptId: number): Promise<{ contentType: string; bytes: Buffer }> {
  const [rows] = await databasePool.execute<(RowDataPacket & { content_type: string; image: Buffer })[]>(
    `SELECT content_type, image FROM spending_receipts
      WHERE venue_id = ? AND proposal_id = ? AND id = ? AND image IS NOT NULL`, [venueId, proposalId, receiptId])
  if (!rows[0]) throw new AppError(404, 'SPENDING_RECEIPT_NOT_FOUND', 'Không tìm thấy ảnh chuyển khoản.')
  return { contentType: rows[0].content_type, bytes: rows[0].image }
}

const moneyText = (amount: number | null) => amount === null ? 'chưa rõ' : `${amount.toLocaleString('vi-VN')} đ`

export async function setProposalAmount(
  actor: AuthenticatedActor, id: number, input: { amountVnd: number; expectedVersion: number },
): Promise<void> {
  await inTransaction(undefined, async (connection) => {
    const [rows] = await connection.execute<(RowDataPacket & { code: number; amount_vnd: string | null; version: number })[]>(
      'SELECT code, amount_vnd, version FROM spending_proposals WHERE venue_id = ? AND id = ? FOR UPDATE', [actor.venueId, id])
    const row = rows[0]
    if (!row) throw notFound()
    if (Number(row.version) !== input.expectedVersion) {
      throw new AppError(409, 'SPENDING_PROPOSAL_CHANGED', 'Đề xuất vừa thay đổi. Xem lại rồi sửa số tiền.')
    }
    const before = row.amount_vnd === null ? null : Number(row.amount_vnd)
    await connection.execute(
      'UPDATE spending_proposals SET amount_vnd = ?, amount_is_manual = 1, version = version + 1 WHERE id = ?', [input.amountVnd, id])
    await connection.execute(
      `INSERT INTO spending_events (organization_id, venue_id, proposal_id, kind, occurred_at, actor_name, user_id, detail)
       SELECT ?, ?, ?, 'AMOUNT_SET', UTC_TIMESTAMP(3), display_name, id, CAST(? AS JSON) FROM users WHERE id = ?`,
      [actor.organizationId, actor.venueId, id, JSON.stringify({ amountBefore: before, amountAfter: input.amountVnd }), actor.userId])
    await logPaymentAction(connection, actor, {
      action: 'SPENDING_AMOUNT_UPDATED', entityType: 'spending_proposal', entityId: id,
      changes: { setting: `Đề xuất #${row.code}: ${moneyText(before)} thành ${moneyText(input.amountVnd)}` },
    })
  })
}

export interface TelegramPerson { telegramUserId: number; displayName: string; canApprove: boolean; canPay: boolean; version: number }

export async function listPeople({ venueId }: VenueScope): Promise<TelegramPerson[]> {
  const [rows] = await databasePool.execute<(RowDataPacket & {
    telegram_user_id: string; display_name: string; can_approve: number; can_pay: number; version: number
  })[]>(
    `SELECT telegram_user_id, display_name, can_approve, can_pay, version FROM telegram_people
      WHERE venue_id = ? ORDER BY can_approve DESC, can_pay DESC, display_name, telegram_user_id`, [venueId])
  return rows.map((row) => ({
    telegramUserId: Number(row.telegram_user_id), displayName: row.display_name,
    canApprove: Number(row.can_approve) === 1, canPay: Number(row.can_pay) === 1, version: Number(row.version),
  }))
}

export async function setPersonRoles(
  actor: AuthenticatedActor, telegramUserId: number, input: { canApprove: boolean; canPay: boolean; expectedVersion: number },
): Promise<void> {
  await inTransaction(undefined, async (connection) => {
    const [rows] = await connection.execute<(RowDataPacket & { display_name: string; version: number })[]>(
      'SELECT display_name, version FROM telegram_people WHERE venue_id = ? AND telegram_user_id = ? FOR UPDATE', [actor.venueId, telegramUserId])
    const row = rows[0]
    if (!row) throw new AppError(404, 'SPENDING_PERSON_NOT_FOUND', 'Không tìm thấy người này trong nhóm của quán.')
    if (Number(row.version) !== input.expectedVersion) {
      throw new AppError(409, 'SPENDING_PERSON_CHANGED', 'Người khác vừa đổi quyền của người này. Xem lại rồi chọn.')
    }
    await connection.execute(
      'UPDATE telegram_people SET can_approve = ?, can_pay = ?, version = version + 1 WHERE venue_id = ? AND telegram_user_id = ?',
      [input.canApprove ? 1 : 0, input.canPay ? 1 : 0, actor.venueId, telegramUserId])
    await logPaymentAction(connection, actor, {
      action: 'SPENDING_PERSON_UPDATED', entityType: 'telegram_person', entityId: telegramUserId,
      changes: { setting: `${row.display_name}: duyệt ${input.canApprove ? 'có' : 'không'}, ghi đã chi ${input.canPay ? 'có' : 'không'}` },
    })
  })
}
