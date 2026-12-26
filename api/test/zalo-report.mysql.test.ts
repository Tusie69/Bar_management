/** Báo cáo Zalo trên MySQL thật: số bằng trang Đối soát, và mỗi ca chỉ gửi một tin. */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { dailyReconciliation } from '../src/modules/reports/report.repository.js'
import { sendReports } from '../src/modules/zalo-report/send.js'
import { loadShiftReport } from '../src/modules/zalo-report/shift-report.js'
import type { SendOutcome, ZaloBot } from '../src/modules/zalo-report/zalo-bot.js'
import { actor, businessDate, clearFixture, initializeFixture, otherVenueId, resetFixture } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && process.env.DB_NAME === 'gam21_platform_it_test' ? describe : describe.skip
const userId = 9802
const scope = { organizationId: actor.organizationId, venueId: actor.venueId }
const home = { ...scope, name: 'HOME' }
const other = { ...scope, venueId: otherVenueId, name: 'OTHER' }
const config = { chats: new Map([[home.venueId, 'nhom-home'], [other.venueId, 'nhom-other']]), sheetLink: null }
const SENT: SendOutcome = { kind: 'sent', code: 'OK' }
let sequence = 0

function fakeBot(...outcomes: SendOutcome[]) {
  const sent: { chatId: string; text: string }[] = []
  const bot: ZaloBot = {
    sendMessage: async (chatId, text) => {
      sent.push({ chatId, text })
      await new Promise((resolve) => setTimeout(resolve, 50))
      return outcomes.shift() ?? SENT
    },
    nextGroupMessages: () => Promise.resolve([]),
  }
  return { bot, sent }
}

async function visit(guests: number, mix: number[] | null, venueId = actor.venueId): Promise<number> {
  const [created] = await databasePool.execute<ResultSetHeader>(
    `INSERT INTO visits (organization_id, venue_id, origin, guest_count, started_at, business_date, created_by_user_id,
       guests_local, guests_russian, guests_european, guests_asian, guests_foreign_unknown)
     VALUES (?, ?, 'WALK_IN', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [actor.organizationId, venueId, guests, `${businessDate} 19:00:00`, businessDate, userId, ...(mix ?? [null, null, null, null, null])],
  )
  return created.insertId
}

async function bill(visitId: number, status: 'PAID' | 'AWAITING_PAYMENT', total: number, method = 'CASH', captured = total) {
  sequence += 1
  const paid = status === 'PAID'
  const [created] = await databasePool.execute<ResultSetHeader>(
    `INSERT INTO bills (organization_id, venue_id, visit_id, business_date, bill_code, daily_seq, revision,
       status, vat_rate_basis_points, subtotal_vnd, vat_vnd, pre_round_total_vnd, rounding_adjustment_vnd,
       total_vnd, line_count, item_count, pricing_policy_snapshot, closed_by_user_id, paid_by_user_id, paid_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, 0, ?, 1, 1, CAST('{}' AS JSON), ?, ?, ?)`,
    [actor.organizationId, actor.venueId, visitId, businessDate, `B-ZALO-${sequence}`, sequence, sequence, status,
      total, total, total, userId, paid ? userId : null, paid ? new Date() : null],
  )
  if (!paid) return
  await databasePool.execute(
    `INSERT INTO bill_payments (organization_id, venue_id, bill_id, business_date, method, status, amount_vnd,
       tendered_amount_vnd, collected_by_user_id, confirmed_by_user_id, confirmed_at, card_reference)
     VALUES (?, ?, ?, ?, ?, 'CAPTURED', ?, ?, ?, ?, ?, ?)`,
    [actor.organizationId, actor.venueId, created.insertId, businessDate, method, captured, method === 'CASH' ? captured : null,
      userId, userId, new Date(), method === 'CARD' ? '123456' : null],
  )
}

async function delivery() {
  const [rows] = await databasePool.execute<(RowDataPacket & { status: string; attempts: number; last_code: string })[]>(
    'SELECT status, attempts, last_code FROM zalo_report_deliveries WHERE venue_id = ? AND business_date = ?', [actor.venueId, businessDate])
  return rows[0] && [rows[0].status, Number(rows[0].attempts), rows[0].last_code]
}

mysqlDescribe('Báo cáo Zalo (gam21_platform_it_test only)', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => { await resetFixture(); sequence = 0 })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('số trong tin bằng trang Đối soát; chi đã bỏ không tính', async () => {
    const first = await visit(4, [2, 1, 0, 1, 0])
    await bill(first, 'PAID', 400_000)
    await bill(first, 'PAID', 300_000, 'CARD')
    await bill(first, 'PAID', 100_000, 'CASH', 90_000)
    await bill(await visit(3, null), 'AWAITING_PAYMENT', 250_000)
    const [shift] = await databasePool.execute<ResultSetHeader>(
      'INSERT INTO cash_shifts (organization_id, venue_id, business_date, opening_vnd, opened_by_user_id) VALUES (?, ?, ?, 0, ?)',
      [actor.organizationId, actor.venueId, businessDate, userId])
    for (const [amount, voided] of [[50_000, false], [20_000, false], [999_000, true]] as const) {
      await databasePool.execute(
        `INSERT INTO cash_drawer_expenses (organization_id, venue_id, cash_shift_id, business_date, category_code, amount_vnd,
           reason, recorded_by_user_id, voided_by_user_id, voided_at, void_reason) VALUES (?, ?, ?, ?, 'OTHER', ?, 'thử', ?, ?, ?, ?)`,
        [actor.organizationId, actor.venueId, shift.insertId, businessDate, amount, userId,
          voided ? userId : null, voided ? new Date() : null, voided ? 'ghi nhầm' : null])
    }
    const report = await loadShiftReport(scope, businessDate)
    expect(report).toMatchObject({
      revenueVnd: 800_000, bills: 3, drawerExpenseVnd: 70_000, guests: 7, localGuests: 2, foreignGuests: 2,
      methods: [{ method: 'CASH', amountVnd: 490_000 }, { method: 'CARD', amountVnd: 300_000 }],
      unpaid: { count: 1, amountVnd: 250_000 }, mismatchedBills: 1,
    })
    const money = await dailyReconciliation(scope, businessDate)
    expect([report?.revenueVnd, report?.bills, report?.unpaid.amountVnd]).toEqual([money.expectedVnd, money.paidBills, money.outstandingVnd])
  })

  it('quán nghỉ thì không gửi; mỗi quán vào đúng nhóm của mình; chạy lại không gửi thêm', async () => {
    const { bot, sent } = fakeBot()
    expect(await sendReports(bot, config, [home, other], businessDate)).toEqual([])
    await visit(2, null)
    await sendReports(bot, config, [home, other], businessDate)
    expect(sent.map((item) => item.chatId)).toEqual(['nhom-home'])
    await visit(5, null, otherVenueId)
    await sendReports(bot, config, [home, other], businessDate)
    expect(sent.map((item) => [item.chatId, item.text.split('\n')[0]!.slice(-5), item.text.includes('Khách: 5')]))
      .toEqual([['nhom-home', ' HOME', false], ['nhom-other', 'OTHER', true]])
  })

  it('quán chưa khai nhóm thì bỏ qua', async () => {
    const { bot, sent } = fakeBot()
    await visit(2, null)
    await sendReports(bot, { chats: new Map(), sheetLink: null }, [home], businessDate)
    expect(sent).toEqual([])
    expect(await delivery()).toBeUndefined()
  })

  it('sáu tiến trình cùng chạy chỉ gửi một tin', async () => {
    const { bot, sent } = fakeBot()
    await visit(2, null)
    const results = await Promise.all(Array.from({ length: 6 }, () => sendReports(bot, config, [home], businessDate)))
    expect(sent).toHaveLength(1)
    expect(results.flat().map((result) => result.ok)).toEqual([true])
  })

  it('Zalo bận thì thử lại, không mang nhãn gửi lại', async () => {
    const { bot, sent } = fakeBot({ kind: 'retry', code: 'ZALO_503' }, { kind: 'retry', code: 'ENOTFOUND' })
    await visit(2, null)
    for (let run = 0; run < 5; run += 1) await sendReports(bot, config, [home], businessDate)
    expect(sent).toHaveLength(3)
    expect(sent.some((item) => item.text.includes('Gửi lại'))).toBe(false)
    expect(await delivery()).toEqual(['SENT', 3, 'OK'])
  })

  it('không rõ kết quả thì chỉ gửi thêm đúng một lần, có nhãn', async () => {
    const unknown: SendOutcome = { kind: 'unknown', code: 'NO_REPLY' }
    const { bot, sent } = fakeBot(unknown, unknown, unknown)
    await visit(2, null)
    for (let run = 0; run < 5; run += 1) await sendReports(bot, config, [home], businessDate)
    expect(sent.map((item) => item.text.startsWith('(Gửi lại) '))).toEqual([false, true])
  })

  it('Zalo từ chối thì dừng; người gõ lệnh gửi lại thì gửi được', async () => {
    const { bot, sent } = fakeBot({ kind: 'rejected', code: 'ZALO_401' })
    await visit(2, null)
    const [first] = await sendReports(bot, config, [home], businessDate)
    expect(first).toMatchObject({ ok: false })
    expect(first?.text).toContain('ZALO_401')
    await sendReports(bot, config, [home], businessDate)
    expect(sent).toHaveLength(1)
    await sendReports(bot, config, [home], businessDate, { force: true })
    await sendReports(bot, config, [home], businessDate, { force: true })
    expect(sent.map((item) => item.text.startsWith('(Gửi lại) '))).toEqual([false, false, true])
  })

  it('tiến trình chết giữa chừng: lần chạy ngay sau không đụng, quá 5 phút thì gửi lại một lần', async () => {
    const { bot, sent } = fakeBot()
    await visit(2, null)
    const stuck = (minutes: number) => databasePool.execute(
      `REPLACE INTO zalo_report_deliveries (venue_id, business_date, organization_id, status, attempts, last_attempt_at)
       VALUES (?, ?, ?, 'SENDING', 1, UTC_TIMESTAMP(3) - INTERVAL ${minutes} MINUTE)`, [actor.venueId, businessDate, actor.organizationId])
    await stuck(1)
    await sendReports(bot, config, [home], businessDate)
    expect(await sendReports(bot, config, [home], businessDate, { force: true })).toMatchObject([{ ok: false }])
    expect(sent).toHaveLength(0)
    await stuck(6)
    await sendReports(bot, config, [home], businessDate)
    expect(sent.map((item) => item.text.startsWith('(Gửi lại) '))).toEqual([true])
  })
})
