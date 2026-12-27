/**
 * Đợt 1 — 210, 401, 403, 404: chốt và thu tiền qua Express + MySQL thật.
 *
 * Bù cho `bill-close` và `bill-payment`: VAT 8% ở cả ba quán, món đổi sau khi đã xuất bill, và khoản chưa thu
 * của lượt khách đã đóng (cắt ca 05:00). Đặt `RECON_OUT=<file>` để ghi bảng đối chiếu từng ca cho Agent 4.
 */
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const clock = vi.hoisted(() => ({ now: '2030-10-24T23:30:00+07:00' }))
vi.mock('../src/time/application-clock.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/time/application-clock.js')>(),
  applicationNow: () => new Date(clock.now),
}))

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import type { BillListItem, BillPreviewView, BillView, SessionBillsView, SettlementView } from '../src/modules/bills/bill.model.js'
import { createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { decideOrderLineCancellation } from '../src/modules/orders/order-adjustment.repository.js'
import { runBusinessDayEndSweep } from '../src/modules/visits/business-day.worker.js'
import {
  actor, businessDate, clearFixture, initializeFixture, login, resetFixture, seedFixtureAccount, signInAtPortal, tableId,
} from './support/integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './support/menu-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const secondTableId = 9841
const PRICE = 100_000
/** 100.000đ ở 8% → 108.000đ. */
const DUE = 108_000

type Session = Awaited<ReturnType<typeof login>>
type Method = 'get' | 'post' | 'put'

async function rows<T>(sql: string, values: (string | number)[] = []): Promise<(RowDataPacket & T)[]> {
  const [result] = await databasePool.execute<(RowDataPacket & T)[]>(sql, values)
  return result
}

function clientOf(session: Session) {
  return (method: Method, path: string, body: object = {}, key: string = randomUUID()) => {
    const call = session.agent[method](`/api/v1${path}`).set('Origin', env.webOrigin)
    return method === 'get'
      ? call
      : call.set('X-CSRF-Token', session.csrfToken).set('Idempotency-Key', key).send({ ...body, idempotencyKey: key })
  }
}
type Client = ReturnType<typeof clientOf>

const errorOf = (response: { body: unknown }) =>
  (response.body as { error?: { code: string; details?: Record<string, unknown> } }).error
const codeOf = (response: { body: unknown }) => errorOf(response)?.code

const reconciliation: string[] = []

mysqlDescribe('Đợt 1 — Thu ngân (MySQL)', () => {
  let waiter: Client
  let cashier: Client
  let otherCashier: Client
  let reception: Client
  let glass: { variantId: number; priceId: number }
  let food: { variantId: number; priceId: number }

  beforeAll(initializeFixture)
  beforeEach(async () => {
    clock.now = '2030-10-24T23:30:00+07:00'
    await resetFixture()
    await databasePool.execute('UPDATE venues SET vat_rate_basis_points = 800 WHERE id = ?', [actor.venueId])
    await databasePool.execute(
      `INSERT INTO dining_tables (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
       VALUES (?, ?, ?, ?, 'A2', 'A2', 'TABLE', 4, 50, 60)`,
      [secondTableId, actor.organizationId, actor.venueId, tableId],
    )
    await seedFixtureAccount(9851, 'dot1_waiter', 'WAITER')
    await seedFixtureAccount(9852, 'dot1_cashier', 'CASHIER')
    await seedFixtureAccount(9853, 'dot1_cashier2', 'CASHIER')
    waiter = clientOf(await signInAtPortal('dot1_waiter', 'waiter'))
    cashier = clientOf(await signInAtPortal('dot1_cashier', 'cashier'))
    otherCashier = clientOf(await signInAtPortal('dot1_cashier2', 'cashier'))
    reception = clientOf(await login())
    const category = await insertMenuCategory(actor.venueId, 'WHISKY')
    const variant = async (code: string, station: 'BAR' | 'KITCHEN') => {
      const itemId = await insertMenuItem({
        venueId: actor.venueId, categoryId: category, code, name: code, station, verifiedByUserId: actor.userId,
      })
      const variantId = await insertMenuVariant({ venueId: actor.venueId, itemId, code: 'GLASS', unit: 'GLASS' })
      return { variantId, priceId: await insertMenuPrice(actor.venueId, variantId, PRICE) }
    }
    glass = await variant('GIN', 'BAR')
    food = await variant('KHO_BO', 'KITCHEN')
  })
  afterAll(async () => {
    if (process.env.RECON_OUT) writeFileSync(process.env.RECON_OUT, `${reconciliation.join('\n')}\n`)
    await clearFixture()
    await databasePool.end()
  })

  const seat = async (id = tableId) => (await createWalkIn(actor, { tableIds: [id], partySize: 2, businessDate })).visitId
  async function order(visitId: number, items = [glass]): Promise<number> {
    const response = await waiter('post', '/waiter/orders', {
      visitId, lines: items.map((item) => ({ ...item, priceVersion: 1, quantity: 1 })),
    })
    expect(response.status, JSON.stringify(response.body)).toBe(201)
    return (response.body as { order: { orderId: number } }).order.orderId
  }
  /** Huỷ một dòng. Luồng cũ cần duyệt, luồng Q19 huỷ thẳng: hai đường cùng kết thúc ở "đã huỷ". */
  async function cancel(orderId: number, lineNo = 1): Promise<void> {
    const [line] = await rows<{ version: number }>(
      'SELECT version FROM sales_order_lines WHERE order_id = ? AND line_no = ?', [orderId, lineNo])
    const response = await waiter('post', `/waiter/orders/${orderId}/lines/${lineNo}/cancellations`, {
      expectedLineVersion: Number(line!.version), quantity: 1, reason: 'Khách đổi ý nên bỏ món',
    })
    expect(response.status, JSON.stringify(response.body)).toBeLessThan(300)
    const [pending] = await rows<{ id: number; version: number }>(
      "SELECT id, version FROM sales_order_cancellations WHERE order_id = ? AND line_no = ? AND status = 'PENDING'",
      [orderId, lineNo])
    if (pending) {
      await decideOrderLineCancellation({ ...actor, userId: 9802, membershipId: 9802 }, {
        cancellationId: Number(pending.id), expectedVersion: Number(pending.version), decision: 'APPROVED',
        idempotencyKey: randomUUID(),
      })
    }
  }
  const issue = (visitId: number, body: object = {}, by = cashier) => by('post', '/bills', { visitId, ...body })
  async function bill(visitId: number): Promise<BillView> {
    const response = await issue(visitId)
    expect(response.status, JSON.stringify(response.body)).toBe(201)
    return (response.body as { bill: BillView }).bill
  }
  const cash = (billId: number, by = cashier, key?: string) =>
    by('post', `/bills/${billId}/payments`, { method: 'CASH', tenderedAmountVnd: 1_000_000 }, key)
  const transfer = (billId: number, by = cashier) => by('post', `/bills/${billId}/payments`, { method: 'BANK_TRANSFER' })
  const confirm = (billId: number, paymentId: number, by = cashier) =>
    by('post', `/bills/${billId}/payments/${paymentId}/confirm`, { observedTransfer: true })
  const recalculate = (billId: number, by = cashier) => by('post', `/bills/${billId}/recalculate`)
  const session = async (visitId: number) =>
    ((await cashier('get', `/bills/session/${visitId}`)).body as { session: SessionBillsView }).session
  const openList = async () => {
    const response = await cashier('get', `/bills?businessDate=${businessDate}`)
    return (response.body as { items: BillListItem[] }).items
  }
  const outstanding = async (by = cashier) => {
    const response = await by('get', '/bills/outstanding')
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    return response.body as { totalCount: number; items: (BillListItem & { businessDate: string; endedAt: string | null })[] }
  }
  const seatedAt = async (id: number) => (await rows<{ visit_id: number }>(
    "SELECT visit_id FROM table_allocations WHERE table_id = ? AND kind = 'USAGE' AND released_at IS NULL", [id],
  )).map((row) => Number(row.visit_id))
  const payments = (billId: number) => rows<{ status: string; failure_code: string | null }>(
    'SELECT status, failure_code FROM bill_payments WHERE bill_id = ? ORDER BY id', [billId])
  const sweep = () => {
    clock.now = '2030-10-25T05:01:00+07:00'
    return runBusinessDayEndSweep({ organizationId: actor.organizationId, venueId: actor.venueId, now: new Date(clock.now) })
  }
  /** Lượt đã đóng khi còn nợ: chỉ còn trong dữ liệu có trước quy tắc giữ lượt chưa thu. */
  async function closeUnpaid(visitId: number): Promise<void> {
    await databasePool.execute(
      "UPDATE visits SET ended_at = GREATEST(started_at, UTC_TIMESTAMP(3)), ended_by_user_id = ?, end_reason = 'GUEST_LEFT' WHERE id = ?",
      [actor.userId, visitId])
    await databasePool.execute(
      `UPDATE table_allocations SET released_at = GREATEST(starts_at, UTC_TIMESTAMP(3)), released_by_user_id = ?,
         release_reason = 'GUEST_LEFT' WHERE visit_id = ?`,
      [actor.userId, visitId])
  }

  async function demoAccount(): Promise<void> {
    for (const [key, value] of [
      ['payment.vietqr.bank_bin', '"970415"'], ['payment.vietqr.account_number', '"000000000000"'],
      ['payment.vietqr.account_name', '"TAI KHOAN THU"'], ['payment.vietqr.is_demo', 'true'],
    ] as const) {
      await databasePool.execute(
        'INSERT INTO venue_settings (organization_id, venue_id, `key`, `value`) VALUES (?, ?, ?, CAST(? AS JSON))',
        [actor.organizationId, actor.venueId, key, value])
    }
  }

  /** Một dòng của bảng đối chiếu, đọc thẳng từ database chứ không từ kỳ vọng của test. */
  async function record(name: string, visitId: number): Promise<void> {
    const [money] = await rows<Record<'goods' | 'vat' | 'collected' | 'open_bills', number>>(
      `SELECT IFNULL(SUM(b.subtotal_vnd), 0) AS goods, IFNULL(SUM(b.vat_vnd), 0) AS vat,
              IFNULL(SUM((SELECT SUM(p.amount_vnd) FROM bill_payments p WHERE p.bill_id = b.id AND p.status = 'CAPTURED')), 0) AS collected,
              IFNULL(SUM(IF(b.status = 'AWAITING_PAYMENT', b.total_vnd, 0)), 0) AS open_bills
         FROM bills b WHERE b.visit_id = ? AND b.status <> 'VOIDED'`, [visitId])
    const unbilled = (await session(visitId)).unbilledLines.reduce((sum, line) => sum + line.amountVnd, 0)
    const tables = await rows<{ code: string }>(
      `SELECT dt.code FROM table_allocations ta JOIN dining_tables dt ON dt.id = ta.table_id
        WHERE ta.visit_id = ? AND ta.kind = 'USAGE' AND ta.released_at IS NULL`, [visitId])
    const vnd = (value: number) => Number(value).toLocaleString('vi-VN')
    reconciliation.push(`| ${name} | ${vnd(money!.goods)} | ${vnd(money!.vat)} | ${vnd(money!.collected)} | ${
      vnd(money!.open_bills)} | ${vnd(unbilled)} | ${tables.length ? `Đang giữ ${tables.map((row) => row.code).join(', ')}` : 'Đã trả bàn'} |`)
  }

  describe('401, 403 — VAT và nhận diện quán', () => {
    it.each(['21GAM', 'MID9', 'BLANK'])('%s: 100.000đ ở 8% ra 108.000đ, nội dung chuyển khoản mang đúng tên quán', async (code) => {
      await databasePool.execute('UPDATE venues SET code = ?, name = ? WHERE id = ?', [code, code, actor.venueId])
      await demoAccount()
      const visitId = await seat()
      await order(visitId)
      const issued = await bill(visitId)
      expect(issued).toMatchObject({ venueName: code, subtotalVnd: PRICE, vatRateBasisPoints: 800, vatVnd: 8_000, totalVnd: DUE })
      expect(issued.qr).toMatchObject({ transferNote: `${code} ${issued.billCode}`, isDemo: true })
      await record(`${code}: xuất bill, chưa thu`, visitId)
      expect((await cash(issued.id)).status).toBe(201)
      expect(await seatedAt(tableId)).toEqual([])
      await record(`${code}: thu tiền mặt`, visitId)
    })

    it('quán chưa khai tài khoản: bill không có QR, chuyển khoản bị khoá, tiền mặt vẫn thu được', async () => {
      const visitId = await seat()
      await order(visitId)
      const issued = await bill(visitId)
      expect(issued.qr).toBeNull()
      expect(codeOf(await transfer(issued.id))).toBe('PAYMENT_QR_NOT_CONFIGURED')
      expect((await cash(issued.id)).status).toBe(201)
    })

    it('gộp ba lần gọi, bỏ món huỷ và món đã thu', async () => {
      const visitId = await seat()
      await order(visitId)
      expect((await cash((await bill(visitId)).id)).status).toBe(201)
      const again = await seat(secondTableId)
      await order(again)
      const cancelled = await order(again, [glass, food])
      await order(again, [food])
      await cancel(cancelled, 1)
      const issued = await bill(again)
      expect(issued.subtotalVnd).toBe(300_000)
      expect(issued.lines.reduce((sum, line) => sum + line.quantity, 0)).toBe(3)
      await record('Ba lần gọi, một món huỷ', again)
    })
  })

  describe('404 — món đổi sau khi đã xuất bill', () => {
    it('huỷ món rồi thu tiền mặt: báo tính lại, chưa ghi tiền, chưa trả bàn; tính lại xong thu đúng số', async () => {
      const visitId = await seat()
      await order(visitId)
      const dropped = await order(visitId)
      const old = await bill(visitId)
      expect(old).toMatchObject({ totalVnd: 216_000, needsRecalculation: false })
      await cancel(dropped)

      expect((await session(visitId)).bills[0]).toMatchObject({ id: old.id, needsRecalculation: true })
      expect(codeOf(await cash(old.id))).toBe('BILL_LINES_CHANGED')
      expect(await payments(old.id)).toEqual([])
      expect(await seatedAt(tableId)).toEqual([visitId])

      const response = await recalculate(old.id)
      expect(response.status, JSON.stringify(response.body)).toBe(201)
      const fresh = (response.body as { bill: BillView }).bill
      expect(fresh).toMatchObject({ totalVnd: DUE, revision: 2, status: 'AWAITING_PAYMENT', needsRecalculation: false })
      expect((await rows<{ status: string; total_vnd: number }>('SELECT status, total_vnd FROM bills WHERE id = ?', [old.id]))[0])
        .toMatchObject({ status: 'VOIDED' })
      expect(codeOf(await cash(old.id))).toBe('BILL_NOT_PAYABLE')
      await record('Huỷ món sau khi xuất bill, đã tính lại', visitId)
      expect((await cash(fresh.id)).status).toBe(201)
      expect(await seatedAt(tableId)).toEqual([])
      await record('Huỷ món, tính lại rồi thu', visitId)
    })

    it('huỷ món khi đang chờ chuyển khoản: không xác nhận được số cũ, giao dịch chờ bị đóng khi tính lại', async () => {
      await demoAccount()
      const visitId = await seat()
      await order(visitId)
      const dropped = await order(visitId)
      const old = await bill(visitId)
      const pending = (await transfer(old.id)).body as { payment: { id: number } }
      await cancel(dropped)
      expect(codeOf(await confirm(old.id, pending.payment.id))).toBe('BILL_LINES_CHANGED')
      const fresh = ((await recalculate(old.id)).body as { bill: BillView }).bill
      expect(await payments(old.id)).toMatchObject([{ status: 'CANCELLED', failure_code: 'BILL_RECALCULATED' }])
      const next = (await transfer(fresh.id)).body as { payment: { id: number } }
      expect((await confirm(fresh.id, next.payment.id)).status).toBe(200)
      expect(await seatedAt(tableId)).toEqual([])
      await record('Chuyển khoản giả lập sau khi tính lại', visitId)
    })

    it('huỷ hết món: bill cũ bị bỏ, không có bill 0đ, bàn vẫn do nhân viên trả', async () => {
      const visitId = await seat()
      const only = await order(visitId)
      const old = await bill(visitId)
      await cancel(only)
      const response = await recalculate(old.id)
      expect(response.status, JSON.stringify(response.body)).toBe(201)
      expect((response.body as { bill: BillView | null }).bill).toBeNull()
      expect(await session(visitId)).toMatchObject({ bills: [], unbilledLineCount: 0, status: 'SERVING' })
      expect(await seatedAt(tableId)).toEqual([visitId])
      await record('Huỷ hết món sau khi xuất bill', visitId)
    })

    it('bill không đổi hoặc đã thu thì không tính lại được; Phục vụ không có quyền', async () => {
      const visitId = await seat()
      await order(visitId)
      const issued = await bill(visitId)
      expect((await recalculate(issued.id, waiter)).status).toBe(403)
      expect(codeOf(await recalculate(issued.id))).toBe('BILL_UP_TO_DATE')
      expect((await cash(issued.id)).status).toBe(201)
      expect(codeOf(await recalculate(issued.id))).toBe('BILL_ALREADY_PAID')
    })

    it('gửi lại lệnh tính lại vì mất phản hồi: chỉ một bill mới', async () => {
      const visitId = await seat()
      await order(visitId)
      const dropped = await order(visitId)
      const old = await bill(visitId)
      await cancel(dropped)
      const key = randomUUID()
      const first = await cashier('post', `/bills/${old.id}/recalculate`, {}, key)
      const again = await cashier('post', `/bills/${old.id}/recalculate`, {}, key)
      expect(again.headers['idempotent-replayed']).toBe('true')
      expect(again.body).toEqual(first.body)
      expect(await rows('SELECT id FROM bills WHERE visit_id = ?', [visitId])).toHaveLength(2)
    })

    it('huỷ món và thu tiền cùng lúc: không bao giờ vừa thu đủ vừa huỷ', async () => {
      const visitId = await seat()
      await order(visitId)
      const dropped = await order(visitId)
      const issued = await bill(visitId)
      const [, paid] = await Promise.allSettled([cancel(dropped), cash(issued.id)])
      if (paid.status === 'rejected') throw paid.reason
      const [line] = await rows<{ net_quantity: number }>('SELECT net_quantity FROM sales_order_lines WHERE order_id = ?', [dropped])
      if (paid.value.status === 201) expect(Number(line!.net_quantity)).toBe(1)
      else expect(codeOf(paid.value)).toBe('BILL_LINES_CHANGED')
    })

    it('hai máy cùng thu, một tiền mặt một chuyển khoản: chỉ một lần thu, máy sau biết ai đã thu', async () => {
      await demoAccount()
      const visitId = await seat()
      await order(visitId)
      const issued = await bill(visitId)
      const pending = (await transfer(issued.id, otherCashier)).body as { payment: { id: number } }
      const results = await Promise.all([cash(issued.id), confirm(issued.id, pending.payment.id, otherCashier)])
      expect(results.filter((result) => result.status < 300)).toHaveLength(1)
      const lost = errorOf(results.find((result) => result.status >= 300)!)!
      expect(lost.code).toBe('BILL_ALREADY_PAID')
      expect(lost.details).toMatchObject({ billCode: issued.billCode, paidBy: expect.any(String) as string })
      expect((await payments(issued.id)).filter((row) => row.status === 'CAPTURED')).toHaveLength(1)
      await record('Hai máy cùng thu', visitId)
    })

    it('tổng đã đổi so với màn hình: không xuất bill', async () => {
      const visitId = await seat()
      await order(visitId)
      const preview = ((await cashier('get', `/bills/preview?visitId=${visitId}`)).body as { preview: BillPreviewView }).preview
      await order(visitId)
      expect(codeOf(await issue(visitId, { expectedTotalVnd: preview.totalVnd }))).toBe('BILL_TOTAL_CHANGED')
      expect(await rows('SELECT id FROM bills WHERE visit_id = ?', [visitId])).toEqual([])
    })
  })

  describe('210 — MID9 gọi trước trả sau, hai nhóm đứng', () => {
    async function group(guestName: string): Promise<number> {
      const response = await reception('post', '/social/groups', {
        partySize: 2, guestName, guestMix: { local: 2, russian: 0, european: 0, asian: 0, foreignUnknown: 0 },
      })
      expect(response.status, JSON.stringify(response.body)).toBe(201)
      return (response.body as { visitId: number }).visitId
    }
    beforeEach(async () => {
      await databasePool.execute("UPDATE venues SET code = 'MID9' WHERE id = ?", [actor.venueId])
      expect((await reception('put', '/settings/social', { enabled: true })).status).toBe(200) })

    it('nhóm gọi hai lần trả một bill đủ món; nhóm kia vẫn mở', async () => {
      const [a, b] = [await group('Nhom A'), await group('Nhom B')]
      const sources = [await order(a), await order(a, [food])]
      await order(b)
      const tickets = await rows<{ station: string }>(
        `SELECT station FROM preparation_tickets WHERE order_id IN (${sources.join(',')}) ORDER BY station`)
      expect(tickets.map((row) => row.station)).toEqual(['BAR', 'KITCHEN'])

      const issued = await bill(a)
      expect(issued).toMatchObject({ subtotalVnd: 200_000, totalVnd: 216_000 })
      const linked = await rows<{ order_id: number }>(
        `SELECT DISTINCT l.order_id FROM bill_line_sources s JOIN sales_order_lines l ON l.id = s.order_line_id
          WHERE s.bill_id = ? ORDER BY l.order_id`, [issued.id])
      expect(linked.map((row) => Number(row.order_id))).toEqual(sources)
      expect((await cash(issued.id)).status).toBe(201)
      expect((await openList()).map((item) => [item.visitId, item.dueTotalVnd])).toEqual([[b, DUE]])
      await record('MID9 nhóm A: gọi 2 lần, thu 1 bill', a)
      await record('MID9 nhóm B: còn mở', b)
    })

    it('chuyển nhóm sang bàn thật: khoản chưa thu đi theo và thu xong mới trả bàn', async () => {
      const visitId = await group('Nhom chuyen')
      await order(visitId)
      const issued = await bill(visitId)
      const [visit] = await rows<{ version: number }>('SELECT version FROM visits WHERE id = ?', [visitId])
      const moved = await reception('post', `/visits/${visitId}/move`, { version: Number(visit!.version), tableIds: [secondTableId] })
      expect(moved.status, JSON.stringify(moved.body)).toBe(200)
      await order(visitId, [food])
      expect((await openList())[0]).toMatchObject({ visitId, code: 'A2', dueTotalVnd: 2 * DUE })
      expect(((await cash(issued.id)).body as { settlement: SettlementView | null }).settlement).toBeNull()
      expect(await seatedAt(secondTableId)).toEqual([visitId])
      await record('MID9 chuyển sang A2: đã thu bill 1, còn món mới', visitId)
      expect((await cash((await bill(visitId)).id)).status).toBe(201)
      expect(await seatedAt(secondTableId)).toEqual([])
      await record('MID9 chuyển sang A2: thu đủ', visitId)
    })

    it('cắt ca khi còn nợ: lượt giữ nguyên bàn, ca sau tìm thấy và thu đủ thì mới trả bàn', async () => {
      const visitId = await seat()
      await order(visitId)
      const issued = await bill(visitId)
      await order(visitId, [food])
      const social = await group('Nhom chua tra')
      await order(social)
      expect(await outstanding()).toMatchObject({ totalCount: 0, items: [] })
      expect(await sweep()).toMatchObject({ closed: 0 })

      const list = await outstanding()
      expect(list.totalCount).toBe(2)
      expect(list.items.map((item) => [item.visitId, item.dueTotalVnd, item.unpaidBillCount]).sort()).toEqual(
        [[visitId, 2 * DUE, 1], [social, DUE, 0]].sort())
      expect(list.items.every((item) => item.businessDate === businessDate && item.endedAt === null)).toBe(true)
      expect(await seatedAt(tableId)).toEqual([visitId])

      expect((await cash(issued.id)).status).toBe(201)
      expect(await seatedAt(tableId)).toEqual([visitId])
      const late = await bill(visitId)
      expect(late).toMatchObject({ totalVnd: DUE, businessDate })
      expect((await cash(late.id)).status).toBe(201)
      expect(await seatedAt(tableId)).toEqual([])
      expect((await outstanding()).items.map((item) => item.visitId)).toEqual([social])
    })

    it('lượt cũ đã đóng khi còn bill và món chưa lên bill: vẫn truy được và thu được, không đụng khách mới', async () => {
      const visitId = await seat()
      await order(visitId)
      const issued = await bill(visitId)
      await order(visitId, [food])
      const social = await group('Nhom chua tra')
      await order(social)
      for (const id of [visitId, social]) await closeUnpaid(id)

      expect(await openList()).toEqual([])
      const list = await outstanding()
      expect(list.totalCount).toBe(2)
      expect(list.items.map((item) => [item.visitId, item.dueTotalVnd, item.unpaidBillCount]).sort()).toEqual(
        [[visitId, 2 * DUE, 1], [social, DUE, 0]].sort())
      expect(list.items.every((item) => item.businessDate === businessDate && item.endedAt)).toBe(true)
      expect(await session(social)).toMatchObject({ status: 'CLOSED_UNPAID', unbilledLineCount: 1 })
      await record('Cắt ca: bàn A1 còn 1 bill và 1 món', visitId)

      // Khách khác đã ngồi A1 khi Thu ngân thu khoản cũ.
      const newcomer = await seat()
      expect(((await cash(issued.id)).body as { settlement: SettlementView | null }).settlement).toBeNull()
      const late = await bill(visitId)
      expect(late).toMatchObject({ totalVnd: DUE, businessDate })
      const paid = await cash(late.id)
      expect(paid.status, JSON.stringify(paid.body)).toBe(201)
      expect((paid.body as { settlement: SettlementView }).settlement).toMatchObject({ releasedTables: [], turn: null })
      expect(await seatedAt(tableId)).toEqual([newcomer])
      expect(await session(visitId)).toMatchObject({ status: 'PAID' })
      expect((await outstanding()).items.map((item) => item.visitId)).toEqual([social])
      await record('Cắt ca: thu bù đủ', visitId)

      expect(codeOf(await issue(visitId))).toBe('VISIT_ALREADY_CLOSED')
      const preview = await cashier('get', `/bills/preview?visitId=${social}`)
      expect((preview.body as { preview: BillPreviewView }).preview.totalVnd).toBe(DUE)
      expect((await cash((await bill(social)).id)).status).toBe(201)
      expect((await outstanding()).totalCount).toBe(0)
      await record('Cắt ca: nhóm đứng trả bù', social)
    })

    it('danh sách khoản treo chỉ dành cho người được thu tiền', async () => {
      expect((await waiter('get', '/bills/outstanding')).status).toBe(403)
    })
  })
})
