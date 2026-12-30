/** Đề xuất chi trên MySQL thật: từng luật chuyển trạng thái, và mỗi tin chỉ có tác dụng một lần. */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import type { IncomingMessage } from '../src/modules/spending/spending.model.js'
import { applyTelegramMessage, linkChat } from '../src/modules/spending/spending.repository.js'
import { inTransaction } from '../src/modules/bills/transaction.js'
import { actor, clearFixture, initializeFixture, otherVenueId, resetFixture } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && process.env.DB_NAME === 'gam21_platform_it_test' ? describe : describe.skip

const HOME = -1001
const OTHER = -1002
const OWNER = { id: 501, name: 'Người duyệt' }
const ACCOUNTANT = { id: 502, name: 'Kế toán' }
const STAFF = { id: 503, name: 'Nhân viên' }
const START = Date.UTC(2030, 9, 24, 12)
let nextId = 0

function message(over: Partial<IncomingMessage> = {}): IncomingMessage {
  nextId += 1
  return {
    chat: { id: HOME, title: 'Nhóm thử' }, messageId: nextId, sentAt: new Date(START + nextId * 60_000), isEdit: false,
    from: STAFF, anonymousName: null, text: null, replyTo: null, replyToCode: null, photoFileId: null, mediaGroupId: null, migratedTo: null, migratedFrom: null,
    ...over,
  }
}
const apply = (input: IncomingMessage) => inTransaction(undefined, (connection) => applyTelegramMessage(input, connection))

async function rows<T>(sql: string, values: (string | number)[] = []): Promise<T[]> {
  const [result] = await databasePool.execute<RowDataPacket[]>(sql, values)
  return result as T[]
}
interface Proposal {
  code: number; status: string; content: string; amount_vnd: string | null; sender_name: string; decided_name: string | null
  reject_reason: string | null; paid_name: string | null; paid_before_approval: number; edited_after_decision: number; version: number
}
const proposals = (venueId = actor.venueId) =>
  rows<Proposal>('SELECT * FROM spending_proposals WHERE venue_id = ? ORDER BY code', [venueId])
const events = async () =>
  (await rows<{ kind: string }>('SELECT kind FROM spending_events ORDER BY id')).map((row) => row.kind)
const receipts = () => rows<{ file_id: string; proposal_id: string }>('SELECT file_id, proposal_id FROM spending_receipts ORDER BY id')

/** Gửi một đề xuất và trả mã tin của nó. */
async function propose(text = 'cọc tiền đồng phục 10 triệu', over: Partial<IncomingMessage> = {}): Promise<number> {
  const input = message({ text: `/đề xuất ${text}`, ...over })
  expect(await apply(input)).toMatchObject({ reaction: '👀', onMessageId: input.messageId })
  return input.messageId
}
const approve = (replyTo: number | null, over: Partial<IncomingMessage> = {}) =>
  message({ text: '/duyệt', from: OWNER, replyTo, ...over })
const pay = (replyTo: number | null, over: Partial<IncomingMessage> = {}) =>
  message({ photoFileId: `anh-${nextId + 1}`, from: ACCOUNTANT, replyTo, ...over })

mysqlDescribe('Đề xuất chi: chuyển trạng thái (gam21_platform_it_test only)', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    nextId = 0
    for (const [chat, venueId] of [[HOME, actor.venueId], [OTHER, otherVenueId]] as const) {
      await apply(message({ chat: { id: chat, title: `Nhóm ${venueId}` }, text: 'chào' }))
      await linkChat(chat, venueId)
    }
    await databasePool.execute(
      `INSERT INTO telegram_people (venue_id, telegram_user_id, organization_id, display_name, can_approve, can_pay)
       VALUES (?, ?, ?, 'x', 1, 0), (?, ?, ?, 'x', 0, 1)`,
      [actor.venueId, OWNER.id, actor.organizationId, actor.venueId, ACCOUNTANT.id, actor.organizationId])
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('đề xuất → duyệt → ảnh chuyển khoản: biểu tượng nằm trên tin đề xuất, đủ người và giờ', async () => {
    const id = await propose()
    expect(await proposals()).toMatchObject([{ code: 1, status: 'PENDING', content: 'cọc tiền đồng phục 10 triệu', amount_vnd: '10000000', sender_name: 'Nhân viên' }])
    const approval = approve(id)
    expect(await apply(approval)).toMatchObject({ reaction: '👍', onMessageId: id })
    expect(await proposals()).toMatchObject([{ status: 'APPROVED', decided_name: 'Người duyệt', decided_at: approval.sentAt }])
    expect(await apply(pay(id))).toMatchObject({ reaction: '🎉', onMessageId: id })
    expect(await proposals()).toMatchObject([{ status: 'PAID', paid_name: 'Kế toán', paid_before_approval: 0, decided_name: 'Người duyệt', version: 3 }])
    expect(await events()).toEqual(['PROPOSED', 'APPROVED', 'PAID'])
  })

  it('từ chối có lý do; số đề xuất đếm riêng từng quán', async () => {
    const id = await propose('mua loa')
    await propose('mua ly 500k', { chat: { id: OTHER, title: 'x' } })
    expect(await apply(message({ text: '/từ chối để tháng sau', from: OWNER, replyTo: id }))).toMatchObject({ reaction: '👎', onMessageId: id })
    expect(await proposals()).toMatchObject([{ code: 1, status: 'REJECTED', reject_reason: 'để tháng sau', amount_vnd: null }])
    expect(await proposals(otherVenueId)).toMatchObject([{ code: 1, status: 'PENDING', amount_vnd: '500000' }])
  })

  it('từ chối mà không trả lời tin nào thì chưa rõ là tin nào, không đổi gì', async () => {
    await propose()
    const input = message({ text: '/từ chối', from: OWNER })
    expect(await apply(input)).toMatchObject({ reaction: '🤔', onMessageId: input.messageId })
    expect(await proposals()).toMatchObject([{ status: 'PENDING' }])
  })

  it('nhóm chưa gắn quán: chỉ ghi tên nhóm', async () => {
    expect(await apply(message({ chat: { id: -7, title: 'Nhóm lạ' }, text: '/đề xuất mua loa 5tr' }))).toBeNull()
    expect(await rows('SELECT title, venue_id FROM telegram_chats WHERE chat_id = -7')).toEqual([{ title: 'Nhóm lạ', venue_id: null }])
    expect(await rows('SELECT 1 FROM spending_proposals UNION ALL SELECT 1 FROM spending_events')).toEqual([])
    expect(await rows('SELECT 1 FROM telegram_people WHERE telegram_user_id = 503 AND venue_id = ?', [actor.venueId])).toEqual([])
  })

  it('ghi người đã nhắn, đổi tên thì theo mã tài khoản, không mất quyền', async () => {
    await apply(message({ text: 'xin chào', from: { id: OWNER.id, name: 'Tên mới' } }))
    expect(await rows('SELECT display_name, can_approve FROM telegram_people WHERE telegram_user_id = 501')).toEqual([{ display_name: 'Tên mới', can_approve: 1 }])
  })

  it('người không có quyền gõ duyệt hay từ chối: không đổi, không biểu tượng, có lưu lại', async () => {
    const id = await propose()
    expect(await apply(approve(id, { from: { id: 999, name: OWNER.name } }))).toBeNull()
    expect(await apply(approve(id, { from: ACCOUNTANT }))).toBeNull()
    expect(await apply(message({ text: '/từ chối thôi', replyTo: id }))).toBeNull()
    expect(await proposals()).toMatchObject([{ status: 'PENDING', version: 1 }])
    expect(await events()).toEqual(['PROPOSED', 'DENIED', 'DENIED', 'DENIED'])
  })

  it('người ẩn danh hoặc gửi thay mặt kênh: đề xuất được, không duyệt và không ghi đã chi được', async () => {
    const id = await propose('mua ly 500k', { from: null, anonymousName: 'Nhóm thử' })
    expect(await apply(approve(id, { from: null, anonymousName: 'Nhóm thử' }))).toBeNull()
    expect(await apply(pay(id, { from: null, anonymousName: 'Nhóm thử' }))).toBeNull()
    expect(await proposals()).toMatchObject([{ status: 'PENDING', sender_name: 'Nhóm thử', sender_telegram_id: null }])
  })

  it('người duyệt của quán này không duyệt được quán kia', async () => {
    const other = { chat: { id: OTHER, title: 'x' } }
    const id = await propose('mua loa 5tr', other)
    expect(await apply(approve(id, other))).toBeNull()
    expect(await apply(approve(null, { text: '/duyệt 1' }))).toMatchObject({ reaction: '🤔' })
    expect(await proposals(otherVenueId)).toMatchObject([{ status: 'PENDING' }])
  })

  it('/duyệt trần: chỉ duyệt khi có đúng một đề xuất đang chờ', async () => {
    const empty = approve(null)
    expect(await apply(empty)).toMatchObject({ reaction: '🤔', onMessageId: empty.messageId })
    const first = await propose('một 1tr')
    expect(await apply(approve(null))).toMatchObject({ reaction: '👍', onMessageId: first })
    const second = await propose('hai 2tr')
    const third = await propose('ba 3tr')
    const unclear = approve(null)
    expect(await apply(unclear)).toMatchObject({ reaction: '🤔', onMessageId: unclear.messageId })
    expect(await apply(approve(null, { text: '/duyệt 3' }))).toMatchObject({ reaction: '👍', onMessageId: third })
    expect(await apply(approve(null, { text: '/duyệt 99' }))).toMatchObject({ reaction: '🤔' })
    // Trả lời tin này mà gõ số của tin khác: không đoán.
    expect(await apply(approve(second, { text: '/duyệt 1' }))).toMatchObject({ reaction: '🤔' })
    expect((await proposals()).map((row) => row.status)).toEqual(['APPROVED', 'PENDING', 'APPROVED'])
  })

  it('trả lời một tin không phải đề xuất thì không duyệt nhầm đề xuất đang chờ', async () => {
    await propose()
    expect(await apply(approve(12345))).toMatchObject({ reaction: '🤔' })
    expect(await proposals()).toMatchObject([{ status: 'PENDING' }])
  })

  it('đã quyết định thì không đổi nữa', async () => {
    const id = await propose()
    await apply(approve(id))
    const again = approve(id)
    expect(await apply(again)).toMatchObject({ reaction: '🤔', onMessageId: again.messageId })
    expect(await apply(message({ text: '/từ chối', from: OWNER, replyTo: id }))).toMatchObject({ reaction: '🤔' })
    expect(await proposals()).toMatchObject([{ status: 'APPROVED', version: 2 }])
  })

  it('mỗi lần đổi có một dòng nói đề xuất nào đang ở trạng thái nào', async () => {
    const proposal = message({ text: '/đề xuất mua đèn 700k' })
    const lines = [await apply(proposal), await apply(approve(proposal.messageId)), await apply(approve(proposal.messageId)), await apply(pay(proposal.messageId))]
    expect(lines.map((line) => line?.text)).toEqual([
      'Số 1 · mua đèn 700k đang ở trạng thái: Chờ duyệt.',
      'Số 1 · mua đèn 700k đang ở trạng thái: Đã duyệt.',
      'Số 1 · mua đèn 700k đang ở trạng thái: Đã duyệt. Tin vừa gửi không đổi gì.',
      'Số 1 · mua đèn 700k đang ở trạng thái: Đã chi.',
    ])
    const early = await propose('mua ly 500k')
    expect((await apply(pay(early)))?.text).toBe('Số 2 · mua ly 500k đang ở trạng thái: Đã chi, chi trước khi duyệt.')
    const refused = await propose(`mua   loa\n${'x'.repeat(200)}`)
    expect((await apply(message({ text: '/từ chối giá\ncao', from: OWNER, replyTo: refused })))?.text)
      .toBe(`Số 3 · mua loa ${'x'.repeat(91)}… đang ở trạng thái: Từ chối. Lý do: giá cao`)
    expect((await apply(pay(refused)))?.text).toMatch(/Từ chối\. Tin vừa gửi không đổi gì\.$/)
  })

  it('lệnh chưa rõ thì dòng nhắn nói phải làm gì', async () => {
    expect((await apply(message({ text: '/đề xuất' })))?.text).toContain('Chưa hiểu lệnh')
    expect((await apply(message({ text: '/từ chối', from: OWNER })))?.text).toContain('Chưa rõ đề xuất nào')
  })

  it('trả lời dòng bot đã nhắn cũng như trả lời tin đề xuất: duyệt, từ chối, gửi ảnh', async () => {
    const onBotLine = (code: number) => ({ replyTo: 9000 + code, replyToCode: code })
    const first = await propose('một 1tr')
    const second = await propose('hai 2tr')
    expect(await apply(message({ text: '/duyệt', from: OWNER, ...onBotLine(1) }))).toMatchObject({ reaction: '👍', onMessageId: first })
    expect(await apply(pay(null, onBotLine(1)))).toMatchObject({ reaction: '🎉', onMessageId: first })
    expect(await apply(message({ text: '/từ chối thôi', from: OWNER, ...onBotLine(2) }))).toMatchObject({ reaction: '👎', onMessageId: second })
    // Gõ số khác với dòng đang trả lời: không đoán.
    await propose('ba 3tr')
    await propose('bốn 4tr')
    expect(await apply(message({ text: '/duyệt 3', from: OWNER, ...onBotLine(4) }))).toMatchObject({ reaction: '🤔' })
    expect((await proposals()).map((row) => row.status)).toEqual(['PAID', 'REJECTED', 'PENDING', 'PENDING'])
  })

  it('nhóm chuyển sang quán khác: dòng cũ của bot không trỏ nhầm sang đề xuất cùng số của quán mới', async () => {
    await propose('quán kia 1tr', { chat: { id: OTHER, title: 'x' } })
    await propose('quán này 1tr')
    await linkChat(HOME, otherVenueId)
    await databasePool.execute('UPDATE telegram_people SET can_approve = 1')
    await apply(message({ text: 'chào', from: OWNER }))
    await databasePool.execute('UPDATE telegram_people SET can_approve = 1')
    expect(await apply(message({ text: '/duyệt', from: OWNER, replyTo: 9001, replyToCode: 1 }))).toMatchObject({ reaction: '🤔' })
    expect(await proposals(otherVenueId)).toMatchObject([{ status: 'PENDING' }])
  })

  it('hai người duyệt cùng lúc: đúng một người được ghi', async () => {
    const second = { id: 504, name: 'Người duyệt hai' }
    await databasePool.execute(
      "INSERT INTO telegram_people (venue_id, telegram_user_id, organization_id, display_name, can_approve) VALUES (?, 504, ?, 'x', 1)",
      [actor.venueId, actor.organizationId])
    const id = await propose()
    const results = await Promise.all([apply(approve(id)), apply(approve(id, { from: second }))])
    expect(results.map((result) => result?.reaction).sort()).toEqual(['👍', '🤔'].sort())
    expect((await events()).filter((kind) => kind === 'APPROVED')).toHaveLength(1)
  })

  it('lệnh chưa rõ thì 🤔 trên tin lệnh và có lưu lại', async () => {
    const input = message({ text: '/đề xuất' })
    expect(await apply(input)).toMatchObject({ reaction: '🤔', onMessageId: input.messageId })
    expect(await events()).toEqual(['IGNORED'])
    expect(await proposals()).toEqual([])
  })

  it('ảnh khi chưa duyệt: vẫn đã chi, đánh dấu chi trước khi duyệt', async () => {
    const id = await propose()
    expect(await apply(pay(id))).toMatchObject({ reaction: '🎉', onMessageId: id })
    expect(await proposals()).toMatchObject([{ status: 'PAID', paid_before_approval: 1, decided_name: null }])
    expect(await apply(approve(id))).toMatchObject({ reaction: '🤔' })
  })

  it('ảnh khi đã từ chối: lưu ảnh, không đổi trạng thái, 🤔', async () => {
    const id = await propose()
    await apply(message({ text: '/từ chối', from: OWNER, replyTo: id }))
    const photo = pay(id)
    expect(await apply(photo)).toMatchObject({ reaction: '🤔', onMessageId: photo.messageId })
    expect(await proposals()).toMatchObject([{ status: 'REJECTED' }])
    expect(await receipts()).toHaveLength(1)
  })

  it('album nhiều ảnh: đủ ảnh, đổi trạng thái một lần, kể cả khi chỉ ảnh đầu mang tin trả lời', async () => {
    const id = await propose()
    await apply(approve(id))
    await apply(pay(id, { mediaGroupId: 'a1' }))
    await apply(pay(id, { mediaGroupId: 'a1' }))
    await apply(pay(null, { mediaGroupId: 'a1' }))
    expect(await receipts()).toHaveLength(3)
    expect(await events()).toEqual(['PROPOSED', 'APPROVED', 'PAID', 'RECEIPT', 'RECEIPT'])
    expect(await proposals()).toMatchObject([{ status: 'PAID', version: 3 }])
  })

  it('ảnh của người chưa được khai, và ảnh không trả lời đề xuất nào: không đổi, không lưu ảnh', async () => {
    const id = await propose()
    expect(await apply(pay(id, { from: STAFF }))).toBeNull()
    expect(await apply(pay(null))).toBeNull()
    expect(await apply(pay(4444))).toBeNull()
    expect(await receipts()).toEqual([])
    expect(await proposals()).toMatchObject([{ status: 'PENDING' }])
    expect(await events()).toEqual(['PROPOSED', 'DENIED'])
  })

  it('ảnh có chú thích là lệnh thì làm theo lệnh', async () => {
    const id = await propose('mua loa 5tr', { photoFileId: 'bao-gia', from: ACCOUNTANT })
    expect(await proposals()).toMatchObject([{ status: 'PENDING', amount_vnd: '5000000' }])
    expect(await apply(approve(id, { photoFileId: 'anh' }))).toMatchObject({ reaction: '👍' })
    expect(await receipts()).toEqual([])
  })

  it('sửa tin khi đang chờ: cập nhật, bản cũ nằm trong lịch sử; số tiền đã sửa tay thì giữ', async () => {
    const id = await propose('mua loa 5tr')
    const edit = (text: string) => apply(message({ messageId: id, isEdit: true, text }))
    await edit('/đề xuất mua loa và dây 6tr')
    expect(await proposals()).toMatchObject([{ content: 'mua loa và dây 6tr', amount_vnd: '6000000', edited_after_decision: 0 }])
    expect(await rows("SELECT detail FROM spending_events WHERE kind = 'EDITED'"))
      .toEqual([{ detail: { contentBefore: 'mua loa 5tr', contentAfter: 'mua loa và dây 6tr', amountBefore: 5_000_000, amountAfter: 6_000_000 } }])
    await databasePool.execute('UPDATE spending_proposals SET amount_vnd = 7000000, amount_is_manual = 1')
    await edit('/đề xuất mua loa 8tr')
    expect(await proposals()).toMatchObject([{ content: 'mua loa 8tr', amount_vnd: '7000000' }])
  })

  it('sửa tin sau khi quyết định: chỉ đánh dấu; Telegram báo sửa mà chữ như cũ thì không', async () => {
    const id = await propose('mua loa 5tr')
    await apply(approve(id))
    await apply(message({ messageId: id, isEdit: true, text: '/đề xuất mua loa 5tr' }))
    expect(await proposals()).toMatchObject([{ edited_after_decision: 0 }])
    await apply(message({ messageId: id, isEdit: true, text: '/đề xuất mua loa 50tr' }))
    expect(await proposals()).toMatchObject([{ content: 'mua loa 5tr', amount_vnd: '5000000', edited_after_decision: 1, status: 'APPROVED' }])
  })

  it('quên gõ lệnh rồi sửa tin thành đề xuất: nhận; sửa tin cũ thành /duyệt: không nhận', async () => {
    const plain = message({ text: 'mua loa 5tr' })
    expect(await apply(plain)).toBeNull()
    expect(await apply({ ...plain, isEdit: true, text: '/đề xuất mua loa 5tr' })).toMatchObject({ reaction: '👀', onMessageId: plain.messageId })
    expect(await apply(approve(plain.messageId, { isEdit: true }))).toBeNull()
    expect(await proposals()).toMatchObject([{ status: 'PENDING' }])
  })

  it('tin gửi trùng không có tác dụng lần hai', async () => {
    const first = message({ text: '/đề xuất mua loa 5tr' })
    await apply(first)
    await apply(first)
    expect(await proposals()).toHaveLength(1)
    const approval = approve(null)
    await apply(approval)
    await propose('hai 2tr')
    // Lệnh trần gửi trùng không được duyệt tiếp đề xuất mới.
    expect(await apply(approval)).toBeNull()
    const photo = pay(first.messageId)
    await apply(photo)
    await apply(photo)
    expect((await proposals()).map((row) => row.status)).toEqual(['PAID', 'PENDING'])
    expect(await receipts()).toHaveLength(1)
  })

  it.each(['migratedTo', 'migratedFrom'] as const)('nhóm đổi mã (%s): gắn tiếp quán, giữ đề xuất cũ, mã tin đếm lại không lẫn', async (field) => {
    const oldId = await propose('cũ 1tr')
    await apply(field === 'migratedTo' ? message({ migratedTo: -2001 }) : message({ chat: { id: -2001, title: 'Nhóm thử' }, migratedFrom: HOME }))
    // Báo hai lần, từ cả hai phía, vẫn như một.
    await apply(message({ migratedTo: -2001 }))
    const chat = { id: -2001, title: 'Nhóm thử' }
    // Mã tin ở nhóm mới trùng mã tin của đề xuất cũ.
    await propose('mới 2tr', { chat, messageId: oldId })
    expect(await proposals()).toMatchObject([{ code: 1, content: 'cũ 1tr' }, { code: 2, content: 'mới 2tr' }])
    expect(await apply(approve(oldId, { chat }))).toMatchObject({ reaction: '👍', onMessageId: oldId })
    const byCode = approve(null, { chat, text: '/duyệt 1' })
    // Tin cũ nằm ở nhóm đã đóng nên thả biểu tượng lên tin lệnh.
    expect(await apply(byCode)).toMatchObject({ reaction: '👍', onMessageId: byCode.messageId })
    expect((await proposals()).map((row) => row.status)).toEqual(['APPROVED', 'APPROVED'])
  })

  it('gắn nhóm: báo lỗi khi chưa thấy nhóm hoặc quán không có; gắn nhóm mới thì nhóm cũ thôi nhận', async () => {
    await expect(linkChat(-99, actor.venueId)).rejects.toThrow('chưa thấy nhóm')
    await expect(linkChat(HOME, 777)).rejects.toThrow('Không có quán')
    await apply(message({ chat: { id: -8, title: 'Nhóm mới' }, text: 'x' }))
    expect(await linkChat(-8, actor.venueId)).toMatchObject({ replaced: [`Nhóm ${actor.venueId}`] })
    expect(await apply(message({ text: '/đề xuất mua loa' }))).toBeNull()
    await propose('mua loa', { chat: { id: -8, title: 'Nhóm mới' } })
  })
})
