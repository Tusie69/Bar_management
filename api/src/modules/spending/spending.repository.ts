/**
 * Luật của đề xuất chi: một tin trong nhóm Telegram làm đổi điều gì trong database.
 *
 * Mỗi lần gọi chạy trong transaction của người gọi, để tin và vị trí đọc của bot cùng được ghi hoặc cùng không. Dòng của
 * nhóm bị khoá trước tiên, nên các tin của một nhóm luôn được xử lý lần lượt.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import { databasePool } from '../../database/pool.js'
import { inTransaction } from '../bills/transaction.js'
import type { VenueScope } from '../venues/venue-config.js'
import { parseAmountVnd } from './amount.js'
import { parseSpendingCommand } from './command.js'
import type { IncomingMessage, MessageEffect, ProposalStatus } from './spending.model.js'
import { statusLine, UNCHANGED, UNKNOWN_COMMAND, UNKNOWN_PROPOSAL } from './status-line.js'

type EventKind =
  | 'PROPOSED' | 'EDITED' | 'EDITED_LATE' | 'APPROVED' | 'REJECTED' | 'PAID' | 'RECEIPT' | 'DENIED' | 'IGNORED'

interface ProposalRow extends RowDataPacket {
  id: string
  code: number
  chat_id: string
  message_id: string
  status: ProposalStatus
  content: string
  amount_vnd: string | null
  amount_is_manual: number
}

interface Context {
  connection: PoolConnection
  scope: VenueScope
  message: IncomingMessage
  actorName: string
}

/** Cắt theo ký tự, không cắt đôi một biểu tượng cảm xúc. */
const short = (text: string, max: number) => [...text].slice(0, max).join('')

const amountOf = (value: string | null) => value === null ? null : Number(value)

/** Ghi tên nhóm và khoá dòng của nhóm tới hết transaction. */
async function touchChat(connection: PoolConnection, chat: IncomingMessage['chat']): Promise<VenueScope | null> {
  await connection.execute(
    'INSERT INTO telegram_chats (chat_id, title) VALUES (?, ?) AS seen ON DUPLICATE KEY UPDATE title = seen.title',
    [chat.id, short(chat.title, 255)],
  )
  const [rows] = await connection.execute<(RowDataPacket & { organization_id: string | null; venue_id: string | null })[]>(
    'SELECT organization_id, venue_id FROM telegram_chats WHERE chat_id = ? FOR UPDATE', [chat.id],
  )
  const row = rows[0]!
  return row.venue_id === null ? null : { organizationId: Number(row.organization_id), venueId: Number(row.venue_id) }
}

/** Nhóm được nâng thành supergroup. Telegram báo từ cả hai nhóm, nên chạy hai lần phải như một. */
async function moveChat(connection: PoolConnection, from: number, to: number, title: string): Promise<void> {
  const scope = await touchChat(connection, { id: from, title })
  const target = await touchChat(connection, { id: to, title })
  await connection.execute(
    'UPDATE telegram_chats SET organization_id = NULL, venue_id = NULL, migrated_to_chat_id = ? WHERE chat_id = ?', [to, from])
  if (scope && !target) {
    await connection.execute('UPDATE telegram_chats SET organization_id = ?, venue_id = ? WHERE chat_id = ?',
      [scope.organizationId, scope.venueId, to])
  }
}

async function touchPerson(context: Context): Promise<{ canApprove: boolean; canPay: boolean }> {
  const { connection, scope, message: { from }, actorName } = context
  if (!from) return { canApprove: false, canPay: false }
  await connection.execute(
    `INSERT INTO telegram_people (venue_id, telegram_user_id, organization_id, display_name) VALUES (?, ?, ?, ?) AS seen
     ON DUPLICATE KEY UPDATE display_name = seen.display_name`,
    [scope.venueId, from.id, scope.organizationId, actorName],
  )
  const [rows] = await connection.execute<(RowDataPacket & { can_approve: number; can_pay: number })[]>(
    'SELECT can_approve, can_pay FROM telegram_people WHERE venue_id = ? AND telegram_user_id = ? FOR UPDATE', [scope.venueId, from.id])
  return { canApprove: Number(rows[0]!.can_approve) === 1, canPay: Number(rows[0]!.can_pay) === 1 }
}

async function record(context: Context, kind: EventKind, proposalId: string | number | null, detail: object = {}): Promise<void> {
  const { connection, scope, message, actorName } = context
  await connection.execute(
    `INSERT INTO spending_events
       (organization_id, venue_id, proposal_id, kind, occurred_at, actor_name, telegram_user_id, chat_id, message_id, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CAST(? AS JSON))`,
    [scope.organizationId, scope.venueId, proposalId, kind, message.sentAt, actorName, message.from?.id ?? null,
      message.chat.id, message.messageId, JSON.stringify(detail)],
  )
}

async function findProposals(
  { connection, scope }: Context, where: string, values: (string | number)[],
): Promise<ProposalRow[]> {
  const [rows] = await connection.execute<ProposalRow[]>(
    `SELECT id, code, chat_id, message_id, status, content, amount_vnd, amount_is_manual
       FROM spending_proposals WHERE venue_id = ? AND ${where} ORDER BY id LIMIT 2 FOR UPDATE`, [scope.venueId, ...values])
  return rows
}

async function proposalOfMessage(context: Context, messageId: number): Promise<ProposalRow | null> {
  const rows = await findProposals(context, 'chat_id = ? AND message_id = ?', [context.message.chat.id, messageId])
  return rows[0] ?? null
}

/**
 * Đề xuất của tin được trả lời: tin đề xuất, hoặc dòng trạng thái bot đã nhắn về nó. Số chỉ đúng trong một quán, nên đòi thêm
 * đúng nhóm: nhóm chuyển sang quán khác thì dòng cũ không trỏ nhầm sang đề xuất cùng số ở đó.
 */
async function repliedProposal(context: Context): Promise<ProposalRow | null> {
  const { replyTo, replyToCode, chat } = context.message
  if (replyTo === null) return null
  if (replyToCode === null) return proposalOfMessage(context, replyTo)
  const [row] = await findProposals(context, 'code = ? AND chat_id = ?', [replyToCode, chat.id])
  return row ?? null
}

/** Đề xuất mà lệnh nói tới. `null` khi không chắc: không bao giờ đoán. */
async function targetOf(context: Context, code: number | null, allowSolePending: boolean): Promise<ProposalRow | null> {
  const { replyTo } = context.message
  const replied = await repliedProposal(context)
  if (code !== null) {
    const [named] = await findProposals(context, 'code = ?', [code])
    return named && (replied === null || replied.id === named.id) ? named : null
  }
  if (replyTo !== null || !allowSolePending) return replied
  const pending = await findProposals(context, "status = 'PENDING'", [])
  return pending.length === 1 ? pending[0]! : null
}

/** Đề xuất ở nhóm cũ (trước khi nhóm đổi mã) không còn thả biểu tượng hay trả lời được, nên dùng tin vừa gửi. */
const onProposal = ({ message }: Context, proposal: ProposalRow) =>
  Number(proposal.chat_id) === message.chat.id ? Number(proposal.message_id) : message.messageId

async function unclear(context: Context, text: string, proposalId: string | null = null): Promise<MessageEffect> {
  await record(context, 'IGNORED', proposalId, { text: context.message.text })
  return { reaction: '🤔', onMessageId: context.message.messageId, text }
}

async function propose(context: Context, content: string): Promise<MessageEffect> {
  const { connection, scope, message, actorName } = context
  const amount = parseAmountVnd(content)
  const [codes] = await connection.execute<(RowDataPacket & { next: string })[]>(
    'SELECT COALESCE(MAX(code), 0) + 1 AS next FROM spending_proposals WHERE venue_id = ? FOR UPDATE', [scope.venueId])
  const [created] = await connection.execute<ResultSetHeader>(
    `INSERT INTO spending_proposals
       (organization_id, venue_id, code, chat_id, message_id, sender_telegram_id, sender_name, content, amount_vnd, sent_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [scope.organizationId, scope.venueId, Number(codes[0]!.next), message.chat.id, message.messageId, message.from?.id ?? null,
      actorName, content, amount, message.sentAt],
  )
  await record(context, 'PROPOSED', created.insertId, { content, amount })
  return { reaction: '👀', onMessageId: message.messageId, text: statusLine({ code: Number(codes[0]!.next), content }, 'PENDING') }
}

async function decide(
  context: Context, decision: 'APPROVED' | 'REJECTED', proposal: ProposalRow | null, reason: string | null,
): Promise<MessageEffect> {
  if (!proposal) return unclear(context, UNKNOWN_PROPOSAL)
  if (proposal.status !== 'PENDING') return unclear(context, `${statusLine(proposal, proposal.status)} ${UNCHANGED}`, proposal.id)
  const { connection, message, actorName } = context
  await connection.execute(
    `UPDATE spending_proposals SET status = ?, decided_telegram_id = ?, decided_name = ?, decided_at = ?, reject_reason = ?,
            version = version + 1 WHERE id = ?`,
    [decision, message.from!.id, actorName, message.sentAt, reason, proposal.id],
  )
  await record(context, decision, proposal.id, reason ? { reason } : {})
  return {
    reaction: decision === 'APPROVED' ? '👍' : '👎', onMessageId: onProposal(context, proposal),
    text: statusLine(proposal, decision, { reason }),
  }
}

async function edit(context: Context, proposal: ProposalRow, content: string): Promise<null> {
  if (content === proposal.content) return null
  const { connection } = context
  const before = amountOf(proposal.amount_vnd)
  const pending = proposal.status === 'PENDING'
  const after = !pending || Number(proposal.amount_is_manual) ? before : parseAmountVnd(content)
  await connection.execute(
    pending
      ? 'UPDATE spending_proposals SET content = ?, amount_vnd = ?, version = version + 1 WHERE id = ?'
      : 'UPDATE spending_proposals SET edited_after_decision = 1, version = version + 1 WHERE id = ?',
    pending ? [content, after, proposal.id] : [proposal.id],
  )
  await record(context, pending ? 'EDITED' : 'EDITED_LATE', proposal.id,
    { contentBefore: proposal.content, contentAfter: content, ...(pending ? { amountBefore: before, amountAfter: after } : {}) })
  return null
}

/** Ảnh trả lời tin đề xuất. Ảnh khác của album có khi không mang tin trả lời, nên tìm theo mã album. */
async function pay(context: Context, photoFileId: string, canPay: boolean): Promise<MessageEffect | null> {
  const { connection, scope, message, actorName } = context
  const proposal = message.replyTo !== null ? await repliedProposal(context) : await proposalOfAlbum(context)
  if (!proposal) return null
  if (!canPay) {
    await record(context, 'DENIED', proposal.id, { photo: true, text: message.text })
    return null
  }
  await connection.execute(
    `INSERT INTO spending_receipts
       (organization_id, venue_id, proposal_id, chat_id, message_id, media_group_id, file_id, sent_name, sent_at, next_attempt_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))`,
    [scope.organizationId, scope.venueId, proposal.id, message.chat.id, message.messageId, message.mediaGroupId, photoFileId,
      actorName, message.sentAt],
  )
  if (proposal.status === 'PAID' || proposal.status === 'REJECTED') {
    await record(context, 'RECEIPT', proposal.id, { text: message.text })
    return proposal.status === 'PAID' ? null
      : { reaction: '🤔', onMessageId: message.messageId, text: `${statusLine(proposal, 'REJECTED')} ${UNCHANGED}` }
  }
  const early = proposal.status === 'PENDING'
  await connection.execute(
    `UPDATE spending_proposals SET status = 'PAID', paid_telegram_id = ?, paid_name = ?, paid_at = ?, paid_before_approval = ?,
            version = version + 1 WHERE id = ?`,
    [message.from!.id, actorName, message.sentAt, early ? 1 : 0, proposal.id],
  )
  await record(context, 'PAID', proposal.id, { beforeApproval: early, text: message.text })
  return { reaction: '🎉', onMessageId: onProposal(context, proposal), text: statusLine(proposal, 'PAID', { early }) }
}

async function proposalOfAlbum(context: Context): Promise<ProposalRow | null> {
  const { message } = context
  if (message.mediaGroupId === null) return null
  const [row] = await findProposals(context,
    'id IN (SELECT proposal_id FROM spending_receipts WHERE chat_id = ? AND media_group_id = ?)', [message.chat.id, message.mediaGroupId])
  return row ?? null
}

async function alreadyHandled({ connection, message }: Context): Promise<boolean> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    'SELECT 1 FROM spending_events WHERE chat_id = ? AND message_id = ? LIMIT 1', [message.chat.id, message.messageId])
  return rows.length > 0
}

/** `null`: tin không cần bot phản ứng. */
export async function applyTelegramMessage(message: IncomingMessage, connection: PoolConnection): Promise<MessageEffect | null> {
  const { chat } = message
  if (message.migratedTo !== null || message.migratedFrom !== null) {
    await moveChat(connection, message.migratedFrom ?? chat.id, message.migratedTo ?? chat.id, chat.title)
    return null
  }
  const scope = await touchChat(connection, chat)
  if (!scope) return null
  const actorName = short((message.from?.name ?? message.anonymousName ?? '').trim(), 200) || 'Ẩn danh'
  const context: Context = { connection, scope, message, actorName }
  const { canApprove, canPay } = await touchPerson(context)
  const command = message.text === null ? null : parseSpendingCommand(message.text)

  if (message.isEdit) {
    // Sửa tin chỉ có nghĩa với đề xuất; một lệnh duyệt phải là tin mới.
    const proposal = await proposalOfMessage(context, message.messageId)
    if (!proposal) return command?.kind === 'PROPOSE' ? propose(context, command.content) : null
    const content = command?.kind === 'PROPOSE' ? command.content : command ? '' : message.text?.normalize('NFC').trim()
    return content ? edit(context, proposal, content) : null
  }
  if (await alreadyHandled(context)) return null

  switch (command?.kind) {
    case 'PROPOSE':
      return propose(context, command.content)
    case 'APPROVE':
    case 'REJECT':
      if (!canApprove) {
        const target = await repliedProposal(context)
        await record(context, 'DENIED', target?.id ?? null, { text: message.text })
        return null
      }
      return command.kind === 'APPROVE'
        ? decide(context, 'APPROVED', await targetOf(context, command.code, true), null)
        : decide(context, 'REJECTED', await targetOf(context, null, false), command.reason)
    case 'UNCLEAR':
      return unclear(context, UNKNOWN_COMMAND)
    default:
      return message.photoFileId === null ? null : pay(context, message.photoFileId, canPay)
  }
}

/** Gắn nhóm vào quán. Mỗi quán một nhóm, nên nhóm đang gắn (nếu có) bị gỡ ra; đề xuất cũ giữ nguyên. */
export async function linkChat(chatId: number, venueId: number): Promise<{ title: string; venueName: string; replaced: string[] }> {
  return inTransaction(undefined, async (connection) => {
    const [venues] = await connection.execute<(RowDataPacket & { organization_id: string; name: string })[]>(
      'SELECT organization_id, name FROM venues WHERE id = ?', [venueId])
    if (!venues[0]) throw new Error(`Không có quán mang mã ${venueId}.`)
    const [chats] = await connection.execute<(RowDataPacket & { chat_id: string; title: string; venue_id: string | null })[]>(
      'SELECT chat_id, title, venue_id FROM telegram_chats WHERE chat_id = ? OR venue_id = ? FOR UPDATE', [chatId, venueId])
    const chat = chats.find((row) => Number(row.chat_id) === chatId)
    if (!chat) throw new Error('Bot chưa thấy nhóm này. Nhắn một tin trong nhóm rồi xem lại bằng lệnh groups.')
    const replaced = chats.filter((row) => row !== chat)
    for (const row of replaced) {
      await connection.execute('UPDATE telegram_chats SET organization_id = NULL, venue_id = NULL WHERE chat_id = ?', [row.chat_id])
    }
    await connection.execute('UPDATE telegram_chats SET organization_id = ?, venue_id = ?, migrated_to_chat_id = NULL WHERE chat_id = ?',
      [venues[0].organization_id, venueId, chatId])
    return { title: chat.title, venueName: venues[0].name, replaced: replaced.map((row) => row.title) }
  })
}

/** Nhóm bot đã thấy. Nhóm đã đổi mã thì không còn dùng nên không liệt kê. */
export async function listChats(): Promise<{ chatId: number; title: string; venueName: string | null }[]> {
  const [rows] = await databasePool.execute<(RowDataPacket & { chat_id: string; title: string; name: string | null })[]>(
    `SELECT c.chat_id, c.title, v.name FROM telegram_chats c LEFT JOIN venues v ON v.id = c.venue_id
      WHERE c.migrated_to_chat_id IS NULL ORDER BY c.first_seen_at`)
  return rows.map((row) => ({ chatId: Number(row.chat_id), title: row.title, venueName: row.name }))
}
