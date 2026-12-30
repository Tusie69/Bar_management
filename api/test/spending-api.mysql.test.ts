/** API của trang "Đề xuất chi": lọc, tổng tiền, sửa số tiền, chọn người duyệt, và mỗi quán chỉ thấy quán mình. */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { createBotStore } from '../src/modules/spending/bot-store.js'
import { inTransaction } from '../src/modules/bills/transaction.js'
import { stripImageMetadata } from '../src/modules/bills/proof-image.js'
import type { IncomingMessage } from '../src/modules/spending/spending.model.js'
import { applyTelegramMessage, linkChat } from '../src/modules/spending/spending.repository.js'
import {
  actor, clearFixture, initializeFixture, login, otherVenueId, resetFixture, seedFixtureAccount, signInAtPortal,
} from './support/integration-fixture.js'
import { jpegWithLocation } from './support/proof-images.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && process.env.DB_NAME === 'gam21_platform_it_test' ? describe : describe.skip
type Session = Awaited<ReturnType<typeof login>>

const HOME = -1001
const OTHER = -1002
const OWNER = { id: 501, name: 'Người duyệt' }
const ACCOUNTANT = { id: 502, name: 'Kế toán' }
let nextId = 0
const apply = (over: Partial<IncomingMessage>) => {
  nextId += 1
  return inTransaction(undefined, (connection) => applyTelegramMessage({
    chat: { id: HOME, title: 'Nhóm thử' }, messageId: nextId, sentAt: new Date('2030-10-24T12:00:00Z'), isEdit: false,
    from: { id: 503, name: 'Nhân viên A' }, anonymousName: null, text: null, replyTo: null, replyToCode: null, photoFileId: null, mediaGroupId: null,
    migratedTo: null, migratedFrom: null, ...over,
  }, connection)).then(() => nextId)
}

interface Item { id: number; code: number; status: string; amountVnd: number | null; version: number; senderName: string }
interface List {
  items: Item[]; totals: { status: string; count: number; amountVnd: number; unknownCount: number }[]
  senders: { key: string; name: string }[]; bot: { lastOkAt: string | null; isStale: boolean; isLinked: boolean }
}
interface Detail {
  proposal: Item & { content: string }; events: { kind: string; actorName: string; detail: Record<string, unknown> }[]
  receipts: { id: number; hasImage: boolean; willRetry: boolean; lastCode: string | null }[]
}

const url = (path: string) => `/api/v1/spending${path}`
const get = (session: Session, path: string) => session.agent.get(url(path))
const patch = (session: Session, path: string, body: object) =>
  session.agent.patch(url(path)).set('Origin', env.webOrigin).set('x-csrf-token', session.csrfToken).send(body)
const code = (response: { body: unknown }) => (response.body as { error?: { code?: string } }).error?.code
const DAY = 'from=2030-10-24&to=2030-10-24'
async function list(session: Session, query = ''): Promise<List> {
  const response = await get(session, `/proposals?${DAY}${query}`)
  expect(response.status).toBe(200)
  return response.body as List
}
const detail = async (session: Session, id: number) => (await get(session, `/proposals/${id}`)).body as Detail

mysqlDescribe('API đề xuất chi (gam21_platform_it_test only)', () => {
  let owner: Session
  let accountant: Session

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    nextId = 0
    await seedFixtureAccount(9860, 'home_accountant', 'ACCOUNTANT')
    owner = await login('integration_owner')
    accountant = await signInAtPortal('home_accountant', 'accountant')
    await apply({ text: 'chào' })
    await apply({ chat: { id: OTHER, title: 'Nhóm kia' }, text: 'chào' })
    await linkChat(HOME, actor.venueId)
    await linkChat(OTHER, otherVenueId)
    for (const id of [HOME, OTHER]) {
      for (const from of [OWNER, ACCOUNTANT]) await apply({ chat: { id, title: 'Nhóm thử' }, from, text: 'chào' })
    }
    await databasePool.execute('UPDATE telegram_people SET can_approve = (telegram_user_id = 501), can_pay = (telegram_user_id = 502)')
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  /** Bốn đề xuất: 1 đã chi 10tr, 2 chờ 500k, 3 chờ chưa rõ tiền (ẩn danh), 4 từ chối 2tr. */
  async function seed(): Promise<void> {
    const paid = await apply({ text: '/đề xuất cọc 10tr' })
    await apply({ text: '/duyệt', from: OWNER, replyTo: paid })
    await apply({ photoFileId: 'anh', from: ACCOUNTANT, replyTo: paid })
    await apply({ text: '/đề xuất =HYPERLINK("x") 500k', from: { id: 504, name: 'Nhân viên B' } })
    await apply({ text: '/đề xuất mua loa', from: null, anonymousName: 'Nhóm thử' })
    const refused = await apply({ text: '/đề xuất mua ly 2tr' })
    await apply({ text: '/từ chối', from: OWNER, replyTo: refused })
  }

  it('danh sách mới nhất ở trên, tổng tiền theo trạng thái, số đề xuất chưa rõ tiền', async () => {
    await seed()
    const result = await list(accountant)
    expect(result.items.map((item) => [item.code, item.status, item.amountVnd])).toEqual([
      [4, 'REJECTED', 2_000_000], [3, 'PENDING', null], [2, 'PENDING', 500_000], [1, 'PAID', 10_000_000]])
    expect(result.totals).toEqual([
      { status: 'PENDING', count: 2, amountVnd: 500_000, unknownCount: 1 }, { status: 'APPROVED', count: 0, amountVnd: 0, unknownCount: 0 },
      { status: 'REJECTED', count: 1, amountVnd: 2_000_000, unknownCount: 0 }, { status: 'PAID', count: 1, amountVnd: 10_000_000, unknownCount: 0 }])
    expect(result.senders).toEqual([{ key: 'anonymous', name: 'Ẩn danh' }, { key: '503', name: 'Nhân viên A' }, { key: '504', name: 'Nhân viên B' }])
  })

  it('lọc theo người gửi, khoảng tiền, chưa rõ số tiền, trạng thái, ngày', async () => {
    await seed()
    const codes = async (query: string) => (await list(accountant, query)).items.map((item) => item.code)
    expect(await codes('&sender=503')).toEqual([4, 1])
    expect(await codes('&sender=anonymous')).toEqual([3])
    expect(await codes('&min=500000&max=2000000')).toEqual([4, 2])
    expect(await codes('&unknown=1')).toEqual([3])
    expect(await codes('&status=PENDING')).toEqual([3, 2])
    // Lọc trạng thái không làm mất tổng của trạng thái khác.
    expect((await list(accountant, '&status=PENDING')).totals.map((total) => total.count)).toEqual([2, 0, 1, 1])
    expect((await list(accountant, '&sender=504')).totals.map((total) => total.count)).toEqual([1, 0, 0, 0])
    // 23:30 ngày 24 và 00:30 ngày 25 giờ Việt Nam nằm ở hai ngày khác nhau.
    await apply({ text: '/đề xuất khuya 1tr', sentAt: new Date('2030-10-24T16:30:00Z') })
    await apply({ text: '/đề xuất sớm 1tr', sentAt: new Date('2030-10-24T17:30:00Z') })
    expect(await codes('')).toEqual([5, 4, 3, 2, 1])
    expect(((await get(accountant, '/proposals?from=2030-10-25&to=2030-10-25')).body as List).items.map((item) => item.code)).toEqual([6])
  })

  it('tham số sai bị từ chối', async () => {
    for (const query of ['', 'from=2030-10-24', 'from=2030-10-25&to=2030-10-24', 'from=2030-01-01&to=2030-12-31', `${DAY}&status=X`,
      `${DAY}&min=-1`, `${DAY}&min=abc`, `${DAY}&sender=x%27`, `${DAY}&min=5&max=2`]) {
      expect([query, (await get(accountant, `/proposals?${query}`)).status]).toEqual([query, 422])
    }
  })

  it('chi tiết có lịch sử, người duyệt và ảnh; ảnh không được trình duyệt giữ lại', async () => {
    await seed()
    const store = createBotStore()
    const [due] = await store.dueReceipts()
    const { id } = (await list(accountant)).items.at(-1)!
    expect((await detail(accountant, id)).receipts).toMatchObject([{ hasImage: false, willRetry: true }])
    expect((await get(accountant, `/proposals/${id}/receipts/${due!.id}`)).status).toBe(404)
    await store.saveReceipt(due!.id, stripImageMetadata(jpegWithLocation()))
    const view = await detail(accountant, id)
    expect(view.proposal).toMatchObject({ content: 'cọc 10tr', decidedName: 'Người duyệt', paidName: 'Kế toán', paidBeforeApproval: false })
    expect(view.events.map((event) => [event.kind, event.actorName])).toEqual([['PROPOSED', 'Nhân viên A'], ['APPROVED', 'Người duyệt'], ['PAID', 'Kế toán']])
    expect(view.receipts).toMatchObject([{ id: due!.id, hasImage: true, willRetry: false }])
    const image = await get(accountant, `/proposals/${id}/receipts/${due!.id}`)
    expect(image.headers['cache-control']).toBe('private, no-store')
    const { receipt } = image.body as { receipt: { contentType: string; dataBase64: string } }
    expect(receipt.contentType).toBe('image/jpeg')
    expect(Buffer.from(receipt.dataBase64, 'base64').includes('DU-LIEU-ANH')).toBe(true)
  })

  it('quán này không đọc, không sửa được đề xuất, ảnh và người của quán kia', async () => {
    // Một API chỉ đăng nhập được tài khoản của quán mình, nên dữ liệu đặt ở quán kia và hỏi từ quán này.
    const there = { chat: { id: OTHER, title: 'Nhóm kia' } }
    const sent = await apply({ ...there, text: '/đề xuất việc của quán kia 3tr', from: { id: 777, name: 'Người quán kia' } })
    await apply({ ...there, text: '/duyệt', from: OWNER, replyTo: sent })
    await apply({ ...there, photoFileId: 'anh', from: ACCOUNTANT, replyTo: sent })
    const store = createBotStore()
    const [due] = await store.dueReceipts()
    await store.saveReceipt(due!.id, stripImageMetadata(jpegWithLocation()))
    const [rows] = await databasePool.execute<RowDataPacket[]>('SELECT id, version FROM spending_proposals WHERE venue_id = ?', [otherVenueId])
    const id = Number(rows[0]!.id)

    for (const session of [accountant, owner]) {
      for (const query of ['', `&venueId=${otherVenueId}`]) {
        const result = await list(session, query)
        expect([result.items, result.senders, result.totals.map((total) => total.count)]).toEqual([[], [], [0, 0, 0, 0]])
      }
      expect((await get(session, `/proposals/${id}`)).status).toBe(404)
      expect((await get(session, `/proposals/${id}/receipts/${due!.id}`)).status).toBe(404)
      expect((await patch(session, `/proposals/${id}/amount`, { amountVnd: 1000, expectedVersion: Number(rows[0]!.version) })).status).toBe(404)
    }
    expect(JSON.stringify((await get(owner, '/people')).body)).not.toContain('Người quán kia')
    expect((await patch(owner, '/people/777', { canApprove: true, canPay: false, expectedVersion: 1 })).status).toBe(404)
    // Chọn người duyệt ở quán này không mở quyền duyệt ở quán kia.
    expect((await patch(owner, '/people/502', { canApprove: true, canPay: true, expectedVersion: 1 })).status).toBe(200)
    const [person] = await databasePool.execute<RowDataPacket[]>(
      'SELECT can_approve FROM telegram_people WHERE venue_id = ? AND telegram_user_id = 502', [otherVenueId])
    expect(Number(person[0]!.can_approve)).toBe(0)
    // Ảnh của đề xuất khác trong cùng quán cũng không lấy được qua mã đề xuất sai.
    await seed()
    const [mine] = (await list(accountant)).items
    expect((await get(accountant, `/proposals/${mine!.id}/receipts/${due!.id}`)).status).toBe(404)
  })

  it('chỉ Chủ quán, Admin, Kế toán xem được; Lễ tân thì không', async () => {
    const reception = await login()
    for (const path of [`/proposals?${DAY}`, '/people']) expect((await get(reception, path)).status).toBe(403)
    expect((await get(owner, `/proposals?${DAY}`)).status).toBe(200)
  })

  it('sửa số tiền: có lịch sử và nhật ký; người khác vừa sửa thì báo, không ghi đè', async () => {
    await seed()
    const target = (await list(accountant)).items.find((item) => item.code === 3)!
    const path = `/proposals/${target.id}/amount`
    for (const amountVnd of [0, -5, 1.5, '5', null, 100_000_000_001]) {
      expect([amountVnd, (await patch(accountant, path, { amountVnd, expectedVersion: 1 })).status]).toEqual([amountVnd, 422])
    }
    expect((await patch(accountant, path, { amountVnd: 5_000_000, expectedVersion: 1 })).status).toBe(200)
    const stale = await patch(owner, path, { amountVnd: 6_000_000, expectedVersion: 1 })
    expect([stale.status, code(stale)]).toEqual([409, 'SPENDING_PROPOSAL_CHANGED'])
    const view = await detail(accountant, target.id)
    expect(view.proposal).toMatchObject({ amountVnd: 5_000_000, amountIsManual: true, version: 2 })
    expect(view.events.at(-1)).toMatchObject({ kind: 'AMOUNT_SET', actorName: 'home_accountant', detail: { amountBefore: null, amountAfter: 5_000_000 } })
    const [logs] = await databasePool.execute<RowDataPacket[]>("SELECT entity_id, changes FROM operation_log WHERE action = 'SPENDING_AMOUNT_UPDATED'")
    expect(logs).toHaveLength(1)
  })

  it('Admin xem được mà không sửa được số tiền, không chọn được người duyệt', async () => {
    await seed()
    await seedFixtureAccount(9862, 'home_admin', 'ADMIN')
    await databasePool.execute("UPDATE membership_roles SET access_level = 'WRITE' WHERE membership_id = 9862")
    const admin = await signInAtPortal('home_admin', 'admin')
    const { id } = (await list(admin)).items[0]!
    expect((await patch(admin, `/proposals/${id}/amount`, { amountVnd: 1000, expectedVersion: 2 })).status).toBe(403)
    expect((await patch(admin, '/people/503', { canApprove: true, canPay: false, expectedVersion: 1 })).status).toBe(403)
  })

  it('chọn người duyệt và Kế toán: chỉ Chủ quán, có nhật ký, có tác dụng ngay với tin kế tiếp', async () => {
    const people = (await get(owner, '/people')).body as { people: { telegramUserId: number; displayName: string; canApprove: boolean; version: number }[] }
    expect(people.people.map((person) => [person.displayName, person.canApprove])).toEqual([['Người duyệt', true], ['Kế toán', false]])
    const body = { canApprove: true, canPay: true, expectedVersion: 1 }
    expect((await patch(accountant, '/people/502', body)).status).toBe(403)
    expect((await patch(owner, '/people/502', { ...body, canApprove: 1 })).status).toBe(422)
    expect((await patch(owner, '/people/502', body)).status).toBe(200)
    expect(code(await patch(owner, '/people/502', body))).toBe('SPENDING_PERSON_CHANGED')
    await apply({ text: '/đề xuất mua loa 5tr' })
    await apply({ text: '/duyệt', from: ACCOUNTANT })
    expect((await list(accountant)).items[0]).toMatchObject({ status: 'APPROVED' })
    const [logs] = await databasePool.execute<RowDataPacket[]>("SELECT entity_id FROM operation_log WHERE action = 'SPENDING_PERSON_UPDATED'")
    expect(logs.map((row) => Number(row.entity_id))).toEqual([502])
  })

  it('lần cuối bot nhận tin: chưa chạy, vừa chạy, im quá 10 phút', async () => {
    expect((await list(accountant)).bot).toEqual({ lastOkAt: null, isStale: true, isLinked: true })
    await databasePool.execute('UPDATE telegram_state SET last_ok_at = UTC_TIMESTAMP(3) - INTERVAL 9 MINUTE')
    expect((await list(accountant)).bot).toMatchObject({ isStale: false })
    await databasePool.execute('UPDATE telegram_state SET last_ok_at = UTC_TIMESTAMP(3) - INTERVAL 11 MINUTE')
    expect((await list(accountant)).bot).toMatchObject({ isStale: true })
    await databasePool.execute('UPDATE telegram_chats SET venue_id = NULL, organization_id = NULL')
    expect((await list(accountant)).bot).toMatchObject({ isLinked: false })
  })
})
