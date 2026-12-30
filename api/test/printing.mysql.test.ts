/** Đợt 4 · Phiên E: hàng chờ in của Bar và Bếp. Cần migration 0111. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { clearPrintAgentFailuresForTests } from '../src/modules/printing/print-agent.route.js'
import { issue, pay } from './support/bill-split-fixture.js'
import { enable, errorCode, get, key, mysqlDescribe, ok, post, put, rows } from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture, otherVenueId } from './support/integration-fixture.js'
import { approve, approval, pend, resetLeaderFixture, submit, visitAt, type LeaderFixture, type MenuLine } from './support/leader-fixture.js'
import {
  agentPost, claim, createAgent, printer, readPrinters, report, savePrinters, type Job,
} from './support/print-fixture.js'

interface Placed { orderId: number; tickets: { ticketId: number; station: string }[] }

mysqlDescribe('In phiếu Bar và Bếp', () => {
  let f: LeaderFixture
  let token: string
  let agentId: number
  let visit: number | null
  beforeAll(initializeFixture)
  beforeEach(async () => {
    clearPrintAgentFailuresForTests()
    f = await resetLeaderFixture()
    visit = null
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  const install = async (stations: ('BAR' | 'KITCHEN')[] = ['BAR', 'KITCHEN']) => {
    const created = await createAgent(f.owner)
    token = created.token
    agentId = created.agent.id
    await savePrinters(f.owner, stations.map((station) => printer(station, agentId)))
  }
  const place = async (lines: MenuLine[], visitId?: number): Promise<Placed> =>
    (await ok<{ order: Placed }>(submit(f.lan, visitId ?? (visit ??= await visitAt()), lines))).order
  const outbox = (event = 'PRINT_TICKET') => rows<{
    id: number; station: string; status: string; attempts: number; wait: number; prints: number; error: string | null
  }>(`SELECT id, station, status, attempt_count AS attempts, print_count AS prints, last_error_code AS error,
        TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(3), available_at) AS wait
      FROM preparation_print_outbox WHERE event_type = ? ORDER BY id`, [event])
  const age = (id: number, minutes: number) => databasePool.execute(
    `UPDATE preparation_print_outbox SET created_at = created_at - INTERVAL ? MINUTE, updated_at = updated_at - INTERVAL ? MINUTE
     WHERE id = ?`, [minutes, minutes, id])
  const expireLease = (id: number) =>
    databasePool.execute('UPDATE preparation_print_outbox SET lease_until = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE id = ?', [id])
  const dueNow = () => databasePool.execute(
    "UPDATE preparation_print_outbox SET available_at = UTC_TIMESTAMP(3) WHERE status = 'PENDING'")
  const cancel = (order: Placed, lineNo: number, quantity: number, version = 1) => ok(post(f.lan,
    `/waiter/orders/${order.orderId}/lines/${lineNo}/cancellations`, {
      direct: true, returnKind: 'NOT_MADE', confirmMismatch: true, expectedLineVersion: version, quantity, reason: 'Khách đổi ý',
      idempotencyKey: key(),
    }))
  const queue = async (station = 'bar') => ok<{
    printing: { enabled: boolean; configured: boolean }
    tickets: { ticketId: number; printStatus: string }[]
  }>(get(f.owner, `/preparation/${station}/tickets`))
  const retry = (order: Placed, station = 'BAR') => {
    const { ticketId } = order.tickets.find((ticket) => ticket.station === station)!
    return post(f.owner, `/preparation/${station}/tickets/${ticketId}/print-retry`, { idempotencyKey: key() })
  }

  describe('chọn việc', () => {
    it('phiếu có trước lúc nối máy in không bao giờ tự in', async () => {
      await place([f.beer, f.fries])
      await install()
      expect(await claim(token)).toEqual([])
      await place([f.beer])
      expect(await claim(token)).toHaveLength(1)
    })

    it('tắt rồi bật lại máy in: phiếu tạo trong lúc tắt không in', async () => {
      await install(['BAR'])
      await savePrinters(f.owner, [printer('BAR', agentId, { isEnabled: false })])
      await place([f.beer])
      expect(await claim(token)).toEqual([])
      await savePrinters(f.owner, [printer('BAR', agentId)])
      expect(await claim(token)).toEqual([])
      // Đổi địa chỉ hay khổ giấy khi đang bật thì không mất phiếu đang chờ.
      await place([f.beer])
      await savePrinters(f.owner, [printer('BAR', agentId, { paperMm: 80, address: '192.0.2.11:9101' })])
      expect(await claim(token)).toMatchObject([{ paperMm: 80, printer: { kind: 'NETWORK', address: '192.0.2.11:9101' } }])
    })

    it('mất mạng 20 phút vẫn in đủ, cũ nhất trước; quá 2 giờ thì không tự in', async () => {
      await install()
      await databasePool.execute('UPDATE station_printers SET enabled_at = enabled_at - INTERVAL 1 DAY')
      const orders: Placed[] = []
      for (let index = 0; index < 7; index += 1) orders.push(await place([{ ...f.beer, quantity: index + 1 }]))
      const waiting = await outbox()
      await age(waiting[0]!.id, 121)
      for (const row of waiting.slice(1)) await age(row.id, 20)
      const first = await claim(token)
      expect(first.map((job) => job.lines[0]!.quantity)).toEqual([2, 3, 4, 5, 6])
      expect((await claim(token)).map((job) => job.lines[0]!.quantity)).toEqual([7])
      const [sent] = await rows<{ at: string }>(
        "SELECT DATE_FORMAT(submitted_at, '%Y-%m-%dT%H:%i:%s') AS at FROM sales_orders WHERE id = ?", [orders[1]!.orderId])
      expect(first[0]!.sentAt.startsWith(sent!.at)).toBe(true)
      // Phiếu quá hạn hiện đỏ, người bấm In lại thì in, không có chữ IN LẠI vì chưa từng ra giấy.
      expect((await queue()).tickets.find((ticket) => ticket.ticketId === orders[0]!.tickets[0]!.ticketId)?.printStatus).toBe('FAILED')
      expect((await retry(orders[0]!)).status).toBe(200)
      expect(await claim(token)).toMatchObject([{ reprint: false, lines: [{ quantity: 1 }] }])
    })

    it('chỉ lấy trạm mà chương trình in này giữ, và lọc được theo trạm', async () => {
      await install(['KITCHEN'])
      await place([f.beer, f.fries])
      expect((await claim(token)).map((job) => job.station)).toEqual(['KITCHEN'])
      await savePrinters(f.owner, [printer('BAR', agentId)])
      await place([f.beer, f.fries])
      expect((await claim(token, { stations: ['BAR'] })).map((job) => job.station)).toEqual(['BAR'])
      expect((await agentPost(token, '/claim', { stations: ['TOILET'] })).status).toBe(400)
    })

    it('chương trình in xin được ít hơn 5 phiếu một lần, không xin được nhiều hơn', async () => {
      await install(['BAR'])
      for (let index = 0; index < 6; index += 1) await place([f.beer])
      expect(await claim(token, { limit: 1 })).toHaveLength(1)
      for (const limit of [0, 6, 'x']) expect((await agentPost(token, '/claim', { limit })).status).toBe(400)
    })

    it('nhiều lần hỏi cùng lúc không nhận chung một phiếu', async () => {
      await install()
      for (let index = 0; index < 6; index += 1) await place([f.beer])
      const batches = await Promise.all([1, 2, 3, 4].map(() => claim(token)))
      const ids = batches.flat().map((job) => job.id)
      expect(new Set(ids).size).toBe(ids.length)
      for (;;) {
        const more = await claim(token)
        if (!more.length) break
        ids.push(...more.map((job) => job.id))
      }
      expect(ids.sort((a, b) => a - b)).toEqual((await outbox()).map((row) => Number(row.id)))
    })
  })

  describe('giữ việc và báo kết quả', () => {
    let job: Job
    beforeEach(async () => {
      await install(['BAR'])
      await place([f.beer])
      job = (await claim(token))[0]!
    })

    it('in xong thì thôi; báo lần hai bị bỏ qua', async () => {
      expect(job).toMatchObject({ reprint: false, kind: 'TICKET' })
      expect(await report(token, job)).toEqual({ accepted: true })
      expect(await report(token, job, false, 'PRINTER_UNREACHABLE')).toEqual({ accepted: false })
      expect(await outbox()).toMatchObject([{ status: 'DELIVERED', prints: 1 }])
      expect(await claim(token)).toEqual([])
      expect((await queue()).tickets).toMatchObject([{ printStatus: 'PRINTED' }])
    })

    it('quá 60 giây không báo: cấp lại với reprint, leaseId cũ bị bỏ qua', async () => {
      const [lease] = await rows<{ seconds: number }>(
        'SELECT TIMESTAMPDIFF(SECOND, claimed_at, lease_until) AS seconds FROM preparation_print_outbox')
      expect(Number(lease!.seconds)).toBe(60)
      await expireLease(job.id)
      const again = (await claim(token))[0]!
      expect(again).toMatchObject({ id: job.id, reprint: true })
      expect(again.leaseId).not.toBe(job.leaseId)
      expect(await report(token, job)).toEqual({ accepted: false })
      expect(await outbox()).toMatchObject([{ status: 'PROCESSING' }])
      expect(await report(token, again)).toEqual({ accepted: true })
    })

    it('báo muộn nhưng chưa ai nhận lại thì vẫn tính', async () => {
      await expireLease(job.id)
      expect(await report(token, job)).toEqual({ accepted: true })
      expect(await claim(token)).toEqual([])
    })

    it('hỏng thì thử lại sau 5, 15, 60 giây rồi FAILED; máy in chưa nhận gì thì không ghi IN LẠI', async () => {
      for (const seconds of [5, 15, 60]) {
        await report(token, job, false, 'PRINTER_UNREACHABLE')
        const [row] = await outbox()
        expect(row).toMatchObject({ status: 'PENDING', error: 'PRINTER_UNREACHABLE', prints: 0 })
        expect(Math.abs(Number(row!.wait) - seconds)).toBeLessThanOrEqual(1)
        expect(await claim(token)).toEqual([])
        await dueNow()
        job = (await claim(token))[0]!
        expect(job.reprint).toBe(false)
      }
      expect((await queue()).tickets).toMatchObject([{ printStatus: 'NOT_PRINTED' }])
      const [before] = await rows<{ seq: number }>('SELECT change_seq AS seq FROM venues WHERE id = ?', [actor.venueId])
      await report(token, job, false, 'PRINTER_UNREACHABLE')
      expect(await outbox()).toMatchObject([{ status: 'FAILED' }])
      // Con trỏ tăng để màn Bar tải lại và hiện dải đỏ ngay.
      const [after] = await rows<{ seq: number }>('SELECT change_seq AS seq FROM venues WHERE id = ?', [actor.venueId])
      expect(Number(after!.seq)).toBe(Number(before!.seq) + 1)
      expect((await queue()).tickets).toMatchObject([{ printStatus: 'FAILED' }])
      expect((await readPrinters(f.owner)).printers).toMatchObject([{ station: 'BAR', lastError: 'PRINTER_UNREACHABLE' }])
    })

    it('hỏng giữa chừng thì giấy có thể đã ra: lần sau ghi IN LẠI', async () => {
      await report(token, job, false, 'PRINTER_TIMEOUT')
      await dueNow()
      expect(await claim(token)).toMatchObject([{ reprint: true }])
    })

    it('hết giấy từ trước thì chưa có tờ nào ra; hết giấy giữa chừng thì lần sau ghi IN LẠI', async () => {
      await report(token, job, false, 'PRINTER_OUT_OF_PAPER')
      await dueNow()
      const second = (await claim(token))[0]!
      expect(second.reprint).toBe(false)
      await report(token, second, false, 'PRINTER_PAPER_ENDED')
      expect(await outbox()).toMatchObject([{ error: 'PRINTER_PAPER_ENDED' }])
      await dueNow()
      expect(await claim(token)).toMatchObject([{ reprint: true }])
    })

    it('phiếu chờ in mà quầy đã làm xong theo màn hình thì không in nữa; bấm In lại thì vẫn in', async () => {
      await report(token, job, false, 'PRINTER_UNREACHABLE')
      const [order] = await rows<{ orderId: number; ticketId: number }>(
        'SELECT order_id AS orderId, id AS ticketId FROM preparation_tickets')
      await ok(post(f.bartender, `/preparation/BAR/tickets/${order!.ticketId}/complete`, { expectedVersion: 1, idempotencyKey: key() }))
      await dueNow()
      expect(await claim(token)).toEqual([])
      expect(await outbox()).toMatchObject([{ status: 'SKIPPED', prints: 0 }])
      expect((await retry({ orderId: order!.orderId, tickets: [{ ticketId: order!.ticketId, station: 'BAR' }] })).status).toBe(200)
      expect(await claim(token)).toMatchObject([{ id: job.id, reprint: false }])
    })

    it('mã lỗi lạ được lưu thành UNKNOWN, không lưu nguyên văn', async () => {
      await report(token, job, false, 'lỗi: ghi chú của khách')
      expect(await outbox()).toMatchObject([{ error: 'UNKNOWN' }])
    })

    it('chương trình in cứ nhận rồi tắt thì dừng ở FAILED, không in mãi một phiếu', async () => {
      for (let index = 0; index < 3; index += 1) {
        await expireLease(job.id)
        expect(await claim(token)).toHaveLength(1)
      }
      await expireLease(job.id)
      expect(await claim(token)).toEqual([])
      expect(await outbox()).toMatchObject([{ status: 'FAILED' }])
    })

    it('bấm In lại phiếu đã in: in lần nữa có chữ IN LẠI và đếm lại số lần thử', async () => {
      await report(token, job)
      const [order] = await rows<{ orderId: number; ticketId: number }>(
        'SELECT order_id AS orderId, id AS ticketId FROM preparation_tickets')
      expect((await retry({ orderId: order!.orderId, tickets: [{ ticketId: order!.ticketId, station: 'BAR' }] })).status).toBe(200)
      expect(await claim(token)).toMatchObject([{ id: job.id, reprint: true }])
      expect(await outbox()).toMatchObject([{ attempts: 1 }])
    })
  })

  describe('nội dung phiếu', () => {
    it('đơn chờ leader chưa có việc in; duyệt xong mỗi trạm đúng một việc', async () => {
      await install()
      const pending = await pend(f.hoa, await visitAt(), [
        { ...f.beer, quantity: 3, note: 'ít đá, gọi 0912 345 678' }, f.wine, { ...f.fries, quantity: 2 },
      ])
      expect(await claim(token)).toEqual([])
      expect(await outbox()).toEqual([])
      await ok(approve(f.lan, pending, approval(pending, { 1: { quantity: 2, reason: 'Hết ly' } })))
      const jobs = await claim(token)
      expect(jobs).toMatchObject([
        {
          station: 'BAR', kind: 'TICKET', reprint: false, paperMm: 58, tableLabel: 'A1', orderedBy: 'dot4_hoa',
          printer: { kind: 'NETWORK', address: '192.0.2.10' },
          lines: [
            { quantity: 2, name: 'BIA (Ly)', note: 'ít đá, gọi •••• ••• 678' },
            { quantity: 1, name: 'VANG (Chai)', note: null },
          ],
        },
        { station: 'KITCHEN', kind: 'TICKET', lines: [{ quantity: 2, name: 'KHOAI', note: null }] },
      ])
      // Không có giá tiền, mã khách hay trường nào khác lọt ra.
      expect(Object.keys(jobs[0]!).sort()).toEqual([
        'id', 'kind', 'leaseId', 'lines', 'orderedBy', 'paperMm', 'printer', 'reprint', 'revised', 'sentAt', 'station', 'tableLabel'])
      expect(await claim(token)).toEqual([])
    })

    it('món bị bỏ trước khi in: chỉ in phần còn lại, không có phiếu HUỶ', async () => {
      await install()
      const order = await place([{ ...f.beer, quantity: 3 }, f.wine])
      await cancel(order, 1, 1)
      await cancel(order, 2, 1)
      expect(await outbox('PRINT_CANCEL')).toEqual([])
      expect((await claim(token)).map((job) => job.lines)).toEqual([[{ quantity: 2, name: 'BIA (Ly)', note: null }]])
    })

    it('bỏ hết trước khi in: không in gì', async () => {
      await install()
      const order = await place([{ ...f.beer, quantity: 2 }])
      await cancel(order, 1, 2)
      expect(await claim(token)).toEqual([])
      expect(await outbox()).toMatchObject([{ status: 'SKIPPED' }])
      expect(await outbox('PRINT_CANCEL')).toEqual([])
    })

    it('bỏ món đã in: một phiếu HUỶ đúng số, đúng món, có số còn lại', async () => {
      await install()
      const order = await place([{ ...f.beer, quantity: 3, note: 'ít đá' }, f.fries])
      for (const job of await claim(token)) await report(token, job)
      await cancel(order, 1, 1)
      const [slip, ...rest] = await claim(token)
      expect(rest).toEqual([])
      expect(slip).toMatchObject({
        kind: 'CANCEL', station: 'BAR', reprint: false, tableLabel: 'A1',
        lines: [{ quantity: 1, name: 'BIA (Ly)', note: 'ít đá · Còn lại 2' }],
      })
      await report(token, slip!)
      await cancel(order, 1, 2, 2)
      expect(await claim(token)).toMatchObject([{ kind: 'CANCEL', lines: [{ quantity: 2, note: 'ít đá · Còn lại 0' }] }])
    })

    it('huỷ lúc phiếu đang gửi máy in: đợi kết quả; in được thì mới có phiếu HUỶ', async () => {
      await install(['BAR'])
      const printed = await place([{ ...f.beer, quantity: 2 }])
      const job = (await claim(token))[0]!
      await cancel(printed, 1, 1)
      expect(await claim(token)).toEqual([])
      await report(token, job)
      expect(await claim(token)).toMatchObject([{ kind: 'CANCEL', lines: [{ quantity: 1 }] }])
    })

    it('huỷ lúc đang gửi mà máy in không nhận: in phiếu với số còn lại, bỏ phiếu HUỶ', async () => {
      await install(['BAR'])
      const order = await place([{ ...f.beer, quantity: 2 }])
      const job = (await claim(token))[0]!
      await cancel(order, 1, 1)
      await report(token, job, false, 'PRINTER_UNREACHABLE')
      await dueNow()
      expect(await claim(token)).toMatchObject([{ kind: 'TICKET', reprint: false, lines: [{ quantity: 1 }] }])
      expect(await outbox('PRINT_CANCEL')).toMatchObject([{ status: 'SKIPPED' }])
    })

    it('quản lý hoàn tiền món chưa pha trên bill đã thu: Bar nhận một phiếu HUỶ đúng số', async () => {
      await enable('voidPaid', 'splitMerge')
      await install(['BAR'])
      const order = await place([{ ...f.beer, quantity: 3 }])
      for (const job of await claim(token)) await report(token, job)
      const bill = await issue(f.cashier, visit!)
      await ok(pay(f.cashier, bill.id))
      const [line] = await rows<{ id: number }>('SELECT id FROM sales_order_lines WHERE order_id = ?', [order.orderId])
      const items = [{ orderLineId: Number(line!.id), quantity: 1, returnKind: 'NOT_MADE', confirmMismatch: true }]
      const { preview } = await ok<{ preview: { amountVnd: number } }>(post(f.owner, `/bills/${bill.id}/refunds/preview`, { items }))
      await ok(post(f.owner, `/bills/${bill.id}/refunds`, {
        items, method: 'CASH', reason: 'Khách không đợi nữa', expectedAmountVnd: preview.amountVnd, idempotencyKey: key(),
      }))
      expect(await claim(token)).toMatchObject([{ kind: 'CANCEL', station: 'BAR', lines: [{ quantity: 1, note: 'Còn lại 2' }] }])
    })

    it('từ chối trả đồ thì không có phiếu HUỶ', async () => {
      await install(['BAR'])
      const order = await place([f.beer])
      await report(token, (await claim(token))[0]!)
      await ok(post(f.lan, `/waiter/orders/${order.orderId}/lines/1/cancellations`, {
        direct: true, returnKind: 'MADE', expectedLineVersion: 1, quantity: 1, reason: 'Khách đổi ý', idempotencyKey: key(),
      }))
      expect(await claim(token)).toEqual([])
    })

    it('quán tắt leader: đơn in thẳng, huỷ cả đơn đã in ra phiếu HUỶ cho từng trạm', async () => {
      await install()
      await ok(put(f.owner, '/settings/leader-orders', { enabled: false }))
      const { order } = await ok<{ order: Placed }>(submit(f.hoa, await visitAt(), [f.beer, f.fries], {}))
      for (const job of await claim(token)) await report(token, job)
      await ok(post(f.hoa, `/waiter/orders/${order.orderId}/cancellations`, { direct: true, reason: 'Khách về', idempotencyKey: key() }))
      expect((await claim(token)).map((job) => [job.kind, job.station, job.lines[0]!.quantity])).toEqual([
        ['CANCEL', 'BAR', 1], ['CANCEL', 'KITCHEN', 1]])
    })

    it('quán tắt leader: sửa số lượng món đã in thì in lại phiếu với số mới', async () => {
      await install(['BAR'])
      await ok(put(f.owner, '/settings/leader-orders', { enabled: false }))
      const { order } = await ok<{ order: Placed }>(submit(f.hoa, await visitAt(), [f.beer], {}))
      const adjust = async (quantity: number, expectedLineVersion: number) => {
        const response = await f.hoa.agent.patch(`/api/v1/waiter/orders/${order.orderId}/lines/1`)
          .set('Origin', process.env.WEB_ORIGIN ?? 'http://localhost:5173').set('X-CSRF-Token', f.hoa.csrfToken)
          .send({ quantity, expectedLineVersion, idempotencyKey: key() })
        expect(response.status, JSON.stringify(response.body)).toBe(200)
      }
      // Chưa in thì chỉ đổi số trên phiếu sắp in.
      await adjust(2, 1)
      const [job, ...rest] = await claim(token)
      expect([job!.reprint, job!.revised, job!.lines[0]!.quantity, rest]).toEqual([false, false, 2, []])
      await report(token, job!)
      await adjust(4, 2)
      const [again] = await claim(token)
      // Tờ mới thay tờ cũ: giấy phải nói "đã sửa", nếu không quầy tưởng là tờ trùng rồi bỏ đi.
      expect(again).toMatchObject({ reprint: true, revised: true, lines: [{ quantity: 4 }] })
      await report(token, again!)
      // Bấm lưu mà số không đổi thì không in.
      await adjust(4, 3)
      expect(await claim(token)).toEqual([])
      // In lại sau đó vẫn là tờ thay cho tờ số cũ.
      expect((await retry(order)).status).toBe(200)
      expect(await claim(token)).toMatchObject([{ reprint: true, revised: true }])
    })

    it('bàn đã trả trước khi in vẫn có tên bàn cuối; khách đứng chỉ có số thứ tự, không có tên', async () => {
      await install(['BAR'])
      const visitId = await visitAt()
      await place([f.beer], visitId)
      await databasePool.execute(
        `UPDATE table_allocations SET released_at = UTC_TIMESTAMP(3), released_by_user_id = ?, release_reason = 'GUEST_LEFT'
         WHERE visit_id = ?`, [actor.userId, visitId])
      expect((await claim(token))[0]!.tableLabel).toBe('A1')
      const standing = await visitAt()
      await place([f.beer], standing)
      await databasePool.execute('DELETE FROM table_allocations WHERE visit_id = ?', [standing])
      await databasePool.execute("UPDATE visits SET social_no = 3, contact_name = 'Anh Khách' WHERE id = ?", [standing])
      expect((await claim(token))[0]!.tableLabel).toBe('Khách đứng #3')
    })
  })

  describe('nút Xong của màn dùng kèm phiếu giấy', () => {
    const complete = (order: Placed, expectedVersion = 1, station = 'BAR') => {
      const { ticketId } = order.tickets.find((ticket) => ticket.station === station)!
      return post(f.bartender, `/preparation/${station}/tickets/${ticketId}/complete`, { expectedVersion, idempotencyKey: key() })
    }
    const events = () => rows<{ from: string; to: string; user: number }>(
      'SELECT from_status AS `from`, to_status AS `to`, actor_user_id AS user FROM preparation_ticket_events WHERE from_status IS NOT NULL ORDER BY id')

    it('một lần chạm chuyển thẳng sang READY, ghi đủ các mốc và báo món xong đúng một lần', async () => {
      const order = await place([f.beer])
      const done = await ok<{ status: string; version: number; changeCursor: string }>(complete(order))
      expect(done).toMatchObject({ status: 'READY', version: 4 })
      expect((await events()).map((row) => [row.from, row.to])).toEqual([
        ['SUBMITTED', 'ACCEPTED'], ['ACCEPTED', 'PREPARING'], ['PREPARING', 'READY']])
      const [ticket] = await rows<{ missing: number }>(
        `SELECT accepted_at IS NULL OR started_at IS NULL OR ready_at IS NULL OR accepted_by_user_id IS NULL
            OR started_by_user_id IS NULL OR ready_by_user_id IS NULL AS missing FROM preparation_tickets`)
      expect(Number(ticket!.missing)).toBe(0)
      const notices = await ok<{ notifications: { ticketId: number }[] }>(get(f.lan, '/preparation/ready-notifications'))
      expect(notices.notifications.map((item) => item.ticketId)).toEqual([order.tickets[0]!.ticketId])
    })

    it('bấm hai lần, hai máy cùng bấm: lần sau vẫn báo xong nhưng không ghi thêm gì', async () => {
      const order = await place([f.beer])
      const answers = await Promise.all([complete(order), complete(order), complete(order)])
      expect(answers.map((response) => response.status)).toEqual([200, 200, 200])
      expect(await events()).toHaveLength(3)
      const { ticketId } = order.tickets[0]!
      await ok(post(f.bartender, `/preparation/BAR/tickets/${ticketId}/transition`, {
        toStatus: 'COLLECTED', expectedVersion: 4, idempotencyKey: key() }))
      expect(await ok(complete(order))).toMatchObject({ status: 'COLLECTED' })
      expect(await events()).toHaveLength(4)
    })

    it('phiếu đang làm dở thì chỉ ghi các mốc còn thiếu', async () => {
      const order = await place([f.beer])
      await ok(post(f.bartender, `/preparation/BAR/tickets/${order.tickets[0]!.ticketId}/transition`, {
        toStatus: 'ACCEPTED', expectedVersion: 1, idempotencyKey: key() }))
      await ok(complete(order, 2))
      expect((await events()).map((row) => row.to)).toEqual(['ACCEPTED', 'PREPARING', 'READY'])
    })

    it('phiếu vừa đổi (bỏ món) thì không báo xong thay người đang xem số cũ', async () => {
      const order = await place([{ ...f.beer, quantity: 2 }])
      await cancel(order, 1, 1)
      const stale = await complete(order)
      expect([stale.status, errorCode(stale)]).toEqual([409, 'PREPARATION_VERSION_CONFLICT'])
      expect(await events()).toEqual([])
      expect((await queue()).tickets).toMatchObject([{ status: 'SUBMITTED' }])
    })

    it('sai quầy, sai quyền thì không làm được', async () => {
      const order = await place([f.beer])
      const { ticketId } = order.tickets[0]!
      expect((await post(f.owner, `/preparation/KITCHEN/tickets/${ticketId}/complete`, { expectedVersion: 1, idempotencyKey: key() })).status).toBe(404)
      expect((await post(f.hoa, `/preparation/BAR/tickets/${ticketId}/complete`, { expectedVersion: 1, idempotencyKey: key() })).status).toBe(403)
    })
  })

  describe('mã của chương trình in', () => {
    it('chỉ hiện một lần, database chỉ có bản băm, nhật ký không có mã', async () => {
      await install()
      expect(token.length).toBeGreaterThanOrEqual(40)
      const [saved] = await rows<{ hash: string }>('SELECT token_sha256 AS hash FROM print_agents')
      expect(saved!.hash).toMatch(/^[0-9a-f]{64}$/)
      const settings = JSON.stringify((await get(f.owner, '/settings/printers')).body)
      expect(settings).not.toContain(token)
      expect(settings).not.toContain(saved!.hash)
      const logs = JSON.stringify(await rows('SELECT changes FROM operation_log'))
      expect(logs).toContain('Máy Thu ngân')
      expect(logs).not.toContain(token)
      const stored = JSON.stringify(await rows('SELECT response_body FROM idempotency_keys'))
      expect(stored).not.toContain(token)
    })

    it('thiếu mã, mã sai, mã đã thu hồi, phiên của nhân viên đều 401', async () => {
      await install()
      await place([f.beer])
      const job = (await claim(token))[0]!
      const paths: [string, object][] = [['/claim', {}], [`/jobs/${job.id}/result`, { leaseId: job.leaseId, ok: true }]]
      for (const [path, body] of paths) {
        expect((await agentPost(null, path, body)).status).toBe(401)
        expect((await agentPost('khong-phai-ma', path, body)).status).toBe(401)
        expect((await agentPost(`${token.slice(0, -3)}abc`, path, body)).status).toBe(401)
        expect((await post(f.owner, `/print-agent${path}`, body)).status).toBe(401)
      }
      const gone = await f.owner.agent.delete(`/api/v1/settings/print-agents/${agentId}`)
        .set('Origin', process.env.WEB_ORIGIN ?? 'http://localhost:5173').set('X-CSRF-Token', f.owner.csrfToken)
      expect(gone.status).toBe(200)
      for (const [path, body] of paths) expect((await agentPost(token, path, body)).status).toBe(401)
      expect((await readPrinters(f.owner))).toMatchObject({ agents: [], printers: [{ agentId: null, isEnabled: true }, { agentId: null }] })
      expect((await queue()).printing).toEqual({ enabled: false, configured: true })
    })

    it('mã của quán này không lấy và không báo được phiếu của quán kia', async () => {
      await install()
      await place([f.beer])
      const job = (await claim(token))[0]!
      const other = await createAgent(f.owner, 'Máy quán khác')
      await databasePool.execute('UPDATE print_agents SET venue_id = ? WHERE id = ?', [otherVenueId, other.agent.id])
      await databasePool.execute(
        `INSERT INTO station_printers (organization_id, venue_id, station, agent_id, is_enabled, enabled_at, address_kind, address)
         VALUES (?, ?, 'BAR', ?, 1, UTC_TIMESTAMP(3) - INTERVAL 1 HOUR, 'NETWORK', '192.0.2.20')`,
        [actor.organizationId, otherVenueId, other.agent.id])
      await place([f.beer])
      expect(await claim(other.token)).toEqual([])
      expect(await report(other.token, job)).toEqual({ accepted: false })
    })

    it('thử sai quá nhiều lần thì bị chặn, nhưng mã đúng vẫn chạy', async () => {
      await install()
      const wrong = `${token.slice(0, -3)}abc`
      for (let index = 0; index < 5; index += 1) expect((await agentPost(wrong, '/claim')).status).toBe(401)
      const blocked = await agentPost(wrong, '/claim')
      expect([blocked.status, errorCode(blocked)]).toEqual([429, 'PRINT_AGENT_RATE_LIMITED'])
      expect(await claim(token)).toEqual([])
      // Dò nhiều mã khác nhau từ cùng một địa chỉ: chặn cả địa chỉ, trừ mã đang chạy tốt.
      let status = 401
      for (let index = 0; index < 30 && status === 401; index += 1) {
        status = (await agentPost(`${token.slice(0, -3)}${String(100 + index)}`, '/claim')).status
      }
      expect(status).toBe(429)
      expect(await claim(token)).toEqual([])
    })
  })

  describe('cấu hình và trạng thái', () => {
    it('quán chưa khai máy in: màn Bar không báo gì, việc in nằm yên', async () => {
      await place([f.beer])
      const view = await queue()
      expect(view.printing).toEqual({ enabled: false, configured: false })
      expect(view.tickets).toMatchObject([{ printStatus: 'NOT_PRINTED' }])
    })

    it('hỏi việc là tín hiệu sống; im quá 2 phút là mất kết nối; tắt máy in thì hết báo', async () => {
      await install(['BAR'])
      expect((await queue()).printing).toEqual({ enabled: false, configured: true })
      await claim(token)
      expect((await queue()).printing).toEqual({ enabled: true, configured: true })
      expect((await queue('kitchen')).printing).toEqual({ enabled: false, configured: false })
      expect((await readPrinters(f.owner)).agents).toMatchObject([{ id: agentId, name: 'Máy Thu ngân', isOnline: true }])
      await databasePool.execute('UPDATE preparation_print_capabilities SET worker_heartbeat_at = worker_heartbeat_at - INTERVAL 3 MINUTE')
      expect((await queue()).printing).toEqual({ enabled: false, configured: true })
      await savePrinters(f.owner, [printer('BAR', agentId, { isEnabled: false })])
      expect((await queue()).printing).toEqual({ enabled: false, configured: false })
    })

    it('chỉ người quản lý cấu hình mới xem và sửa được', async () => {
      for (const by of [f.hoa, f.bartender, f.cashier]) {
        expect((await get(by, '/settings/printers')).status).toBe(403)
        expect((await put(by, '/settings/printers', { printers: [] })).status).toBe(403)
        expect((await post(by, '/settings/print-agents', { name: 'x' })).status).toBe(403)
        expect((await post(by, '/settings/printers/BAR/test', {})).status).toBe(403)
      }
    })

    it('từ chối địa chỉ, khổ giấy, trạm và chương trình in không hợp lệ', async () => {
      await install()
      const bad: [Record<string, unknown>, string][] = [
        [{ address: 'printer; rm -rf' }, 'INVALID_PRINTER_ADDRESS'], [{ address: '300.1.1.1' }, 'INVALID_PRINTER_ADDRESS'],
        [{ address: '192.0.2.1:99999' }, 'INVALID_PRINTER_ADDRESS'],
        [{ addressKind: 'WINDOWS_SHARE', address: '\\\\may\\in & calc' }, 'INVALID_PRINTER_ADDRESS'],
        [{ addressKind: 'WINDOWS_SHARE', address: '\\\\may\\..\\c$' }, 'INVALID_PRINTER_ADDRESS'],
        [{ addressKind: 'USB' }, 'INVALID_PRINTER_SETTINGS'], [{ paperMm: 76 }, 'INVALID_PRINTER_SETTINGS'],
        [{ station: 'TOILET' }, 'INVALID_PRINTER_SETTINGS'], [{ agentId: null }, 'PRINT_AGENT_REQUIRED'], [{ agentId: 999_999 }, 'PRINT_AGENT_NOT_FOUND'],
      ]
      for (const [extra, code] of bad) {
        const response = await put(f.owner, '/settings/printers', { printers: [{ ...printer('BAR', agentId), ...extra }] })
        expect([extra, errorCode(response)]).toEqual([extra, code])
      }
      await savePrinters(f.owner, [printer('BAR', agentId, { addressKind: 'WINDOWS_SHARE', address: '\\\\THUNGAN\\May in Bar' })])
    })

    it('in thử: ra đúng một phiếu thử, hỏng thì báo ngay', async () => {
      await install(['BAR'])
      const offline = await post(f.owner, '/settings/printers/BAR/test', {})
      expect([offline.status, errorCode(offline)]).toEqual([409, 'PRINT_AGENT_OFFLINE'])
      await claim(token)
      await ok(post(f.owner, '/settings/printers/BAR/test', {}))
      const [job, ...rest] = await claim(token)
      expect(rest).toEqual([])
      expect(job).toMatchObject({ kind: 'TICKET', station: 'BAR', tableLabel: 'IN THỬ', reprint: false })
      expect((await readPrinters(f.owner)).printers).toMatchObject([{ lastTest: { status: 'PROCESSING' } }])
      await report(token, job!, false, 'PRINTER_UNREACHABLE')
      expect((await readPrinters(f.owner)).printers).toMatchObject([
        { lastError: 'PRINTER_UNREACHABLE', lastTest: { status: 'FAILED', errorCode: 'PRINTER_UNREACHABLE' } }])
      await ok(post(f.owner, '/settings/printers/BAR/test', {}))
      await report(token, (await claim(token))[0]!)
      expect((await readPrinters(f.owner)).printers).toMatchObject([{ lastError: null, lastTest: { status: 'DELIVERED' } }])
      const none = await post(f.owner, '/settings/printers/KITCHEN/test', {})
      expect([none.status, errorCode(none)]).toEqual([409, 'PRINTER_NOT_CONFIGURED'])
    })
  })
})

