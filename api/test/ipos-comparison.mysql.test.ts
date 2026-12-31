/** Mã 406 — đối chiếu theo đêm giữa bill iPOS đã nhập và bill thật trong app. */
import type { ResultSetHeader } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { accountingRevenue } from '../src/modules/accounting/accounting.repository.js'
import { createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { compareNights } from '../src/modules/ipos/comparison.repository.js'
import { importD07, previewImport, undoLatestImport } from '../src/modules/ipos/ipos-import.repository.js'
import { businessReport, dailyReconciliation } from '../src/modules/reports/report.repository.js'
import {
  actor, businessDate, clearFixture, initializeFixture, otherVenueId, resetFixture, seedFixtureAccount, signInAtPortal, tableId,
} from './support/integration-fixture.js'
import { buildD07, type FakeBill } from './support/ipos-file.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '') ? describe : describe.skip

const NIGHT = '2026-10-24'
const range = { from: '2026-10-23', to: '2026-10-25' }
const accountant = { ...actor, userId: 9860, membershipId: 9860 }
const owner = { ...actor, userId: 9802, membershipId: 9802, portal: 'admin' as const }
const ipos = (code: string, gross: number, over: Partial<FakeBill> = {}): FakeBill => ({
  code, number: code, out: `${NIGHT}T23:15:00`, table: 'A01 - KHU A', method: 'Tiền mặt', gross, fee: gross / 10, ...over,
})

interface Money { bills: number; goodsVnd: number; discountVnd: number; feeVnd: number; vatVnd: number; totalVnd: number; methods: Record<string, number> }
interface Night {
  night: string; status: string; ipos: Money | null; app: Money | null; differenceVnd: number | null; unpaidAppBills: number; zeroIposBills: number
}
interface Bill { code: string; table: string; goodsVnd: number; method: string | null; ambiguous: boolean }
interface Detail extends Night {
  iposOnly: Bill[]; appOnly: Bill[]; amountDiff: { ipos: Bill; app: Bill }[]
  matched: { ipos: Bill; app: Bill; otherTable: boolean; methodDiffers: boolean }[]; zero: { ipos: Bill[]; app: Bill[] }
}

mysqlDescribe('đối chiếu iPOS theo đêm (MySQL)', () => {
  let session: Awaited<ReturnType<typeof signInAtPortal>>
  let visitId: number
  let sequence = 0

  const get = async <T>(path: string): Promise<T> => {
    const response = await session.agent.get(`/api/v1/accounting/ipos${path}`)
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    return response.body as T
  }
  const nights = async () => (await get<{ nights: Night[] }>(`/nights?from=${range.from}&to=${range.to}`)).nights
  const detail = () => get<Detail>(`/nights/${NIGHT}`)

  async function load(bills: FakeBill[], period = range) {
    const bytes = buildD07('SHORT', [{ id: '900001', name: 'NHÀ', bills }, { id: '900002', name: 'KIA', bills: [ipos('KIA1', 999_000)] }], period)
    const { sha256 } = await previewImport(accountant, bytes, 'x.xlsx')
    return importD07(accountant, bytes, 'x.xlsx', period, sha256)
  }

  /** `paidAt` là giờ UTC. */
  async function appBill(status: 'PAID' | 'AWAITING_PAYMENT' | 'VOIDED', subtotal: number, over: { method?: string; date?: string; paidAt?: string; refund?: number } = {}) {
    sequence += 1
    const { method = 'CASH', date = NIGHT, paidAt = `${NIGHT}T16:20:00Z`, refund = 0 } = over
    const vat = subtotal / 10
    const paid = status === 'PAID'
    const [bill] = await databasePool.query<ResultSetHeader>(
      `INSERT INTO bills (organization_id, venue_id, visit_id, business_date, bill_code, daily_seq, revision, status,
         vat_rate_basis_points, subtotal_vnd, vat_vnd, pre_round_total_vnd, rounding_adjustment_vnd, total_vnd,
         line_count, item_count, pricing_policy_snapshot, closed_by_user_id, paid_by_user_id, paid_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1000, ?, ?, ?, 0, ?, 1, 1, CAST('{}' AS JSON), 9802, ?, ?)`,
      [actor.organizationId, actor.venueId, visitId, date, `DC-${sequence}`, sequence, sequence, status, subtotal, vat, subtotal + vat,
        subtotal + vat, paid ? 9802 : null, paid ? new Date(paidAt) : null])
    if (!paid) return
    const cash = method === 'CASH'
    const [payment] = await databasePool.query<ResultSetHeader>(
      `INSERT INTO bill_payments (organization_id, venue_id, bill_id, business_date, method, status, amount_vnd,
         tendered_amount_vnd, qr_payload, qr_payload_sha256, collected_by_user_id, confirmed_by_user_id, confirmed_at)
       VALUES (?, ?, ?, ?, ?, 'CAPTURED', ?, ?, ?, ?, 9802, 9802, UTC_TIMESTAMP(3))`,
      [actor.organizationId, actor.venueId, bill.insertId, date, method, subtotal + vat, cash ? subtotal + vat : null,
        cash ? null : 'TEST-QR', cash ? null : 'a'.repeat(64)])
    if (refund) {
      await databasePool.query(
        `INSERT INTO bill_refunds (organization_id, venue_id, bill_id, payment_id, business_date, method, amount_vnd, subtotal_vnd, vat_vnd,
           rounding_vnd, reason, refunded_by_user_id, idempotency_key) VALUES (?, ?, ?, ?, ?, 'CASH', ?, ?, ?, 0, 'Hoàn thử', 9802, ?)`,
        [actor.organizationId, actor.venueId, bill.insertId, payment.insertId, date, refund * 1.1, refund, refund / 10, `hoan-${sequence}`])
    }
  }

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    sequence = 0
    await seedFixtureAccount(9860, 'integration_accountant', 'ACCOUNTANT')
    for (const [venueId, storeId] of [[actor.venueId, '900001'], [otherVenueId, '900002']] as const) {
      await databasePool.query("INSERT INTO venue_settings (organization_id, venue_id, `key`, `value`) VALUES (?, ?, 'ipos', ?)",
        [actor.organizationId, venueId, JSON.stringify({ storeId, prefixes: {}, codes: {} })])
    }
    session = await signInAtPortal('integration_accountant', 'accountant')
    visitId = (await createWalkIn(actor, { tableIds: [tableId], partySize: 2, businessDate, guestName: 'Tên Khách Thật' })).visitId
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  it('đêm khớp: số bill, tiền món, phí, VAT và hình thức trả của hai bên', async () => {
    await load([ipos('I1', 200_000), ipos('I2', 100_000, { method: 'VISA', out: '2026-10-25T01:00:00' })])
    await appBill('PAID', 200_000)
    await appBill('PAID', 100_000, { method: 'BANK_TRANSFER', paidAt: '2026-10-24T18:05:00Z' })
    expect(await nights()).toEqual([{
      night: NIGHT, status: 'MATCHED', differenceVnd: 0, unpaidAppBills: 0, zeroIposBills: 0, billsWithoutItems: 2,
      ipos: { bills: 2, goodsVnd: 300_000, discountVnd: 0, feeVnd: 30_000, vatVnd: 0, roundingVnd: 0, totalVnd: 330_000, methods: { CASH: 220_000, CARD: 110_000 } },
      app: { bills: 2, goodsVnd: 300_000, discountVnd: 0, feeVnd: 0, vatVnd: 30_000, roundingVnd: 0, totalVnd: 330_000, methods: { CASH: 220_000, BANK_TRANSFER: 110_000 } },
    }])
    expect(await get(`/differences?from=${range.from}&to=${range.to}`)).toEqual({ nights: [] })
    const { matched, iposOnly, appOnly, amountDiff } = await detail()
    expect(matched.map((pair) => [pair.ipos.code, pair.app.code, pair.otherTable, pair.methodDiffers])).toEqual([['I1', 'DC-1', false, false], ['I2', 'DC-2', false, true]])
    expect([iposOnly, appOnly, amountDiff]).toEqual([[], [], []])
  })

  it('đêm lệch: bill chỉ có một bên và bill lệch tiền; bill 0 đồng đứng riêng', async () => {
    await load([ipos('I1', 200_000), ipos('I2', 50_000, { table: 'Quán mời', out: '2026-10-25T02:00:00' }), ipos('I0', 80_000, { discount: 80_000, fee: 0 })])
    await appBill('PAID', 190_000)
    await appBill('PAID', 70_000, { paidAt: '2026-10-24T13:00:00Z' })
    await appBill('AWAITING_PAYMENT', 500_000)
    await appBill('VOIDED', 600_000)
    const night = await detail()
    expect(night).toMatchObject({ status: 'DIFFERENT', ipos: { bills: 2, goodsVnd: 250_000 }, app: { bills: 2, goodsVnd: 260_000 }, differenceVnd: 10_000, unpaidAppBills: 1, zeroIposBills: 1 })
    expect(night.iposOnly).toEqual([expect.objectContaining({ code: 'I2', table: 'Bàn khác', ambiguous: false })])
    expect(night.appOnly).toEqual([expect.objectContaining({ code: 'DC-2', table: 'A1' })])
    expect(night.amountDiff.map((pair) => [pair.ipos.code, pair.app.code])).toEqual([['I1', 'DC-1']])
    expect(night.zero.ipos.map((bill) => bill.code)).toEqual(['I0'])
    const { nights: different } = await get<{ nights: Detail[] }>(`/differences?from=${range.from}&to=${range.to}`)
    expect(different).toEqual([Object.fromEntries(Object.entries(night).filter(([key]) => key !== 'matched'))])
    expect((await nights())[0]).toEqual(Object.fromEntries(Object.entries(night)
      .filter(([key]) => !['iposOnly', 'appOnly', 'amountDiff', 'matched', 'zero'].includes(key))))
  })

  it('đêm chưa có file, đêm app chưa có bill, và đêm iPOS không bán', async () => {
    await load([ipos('I1', 200_000)], { from: NIGHT, to: '2026-10-25' })
    await appBill('PAID', 100_000, { date: '2026-10-23' })
    await appBill('PAID', 100_000, { date: '2026-10-25' })
    const list = await nights()
    expect(list.map((night) => [night.night, night.status, night.ipos?.bills ?? null, night.app?.bills ?? null, night.differenceVnd])).toEqual([
      ['2026-10-25', 'DIFFERENT', 0, 1, 100_000], [NIGHT, 'NO_APP_BILLS', 1, null, null], ['2026-10-23', 'NO_IPOS_FILE', null, 1, null],
    ])
  })

  it('gỡ lần nhập thì đêm trở lại chưa có file', async () => {
    const { importId } = await load([ipos('I1', 200_000)])
    await appBill('PAID', 200_000)
    await undoLatestImport(accountant, importId!)
    expect((await nights()).map((night) => night.status)).toEqual(['NO_IPOS_FILE'])
  })

  it('bill không còn trên iPOS thì không tính nữa', async () => {
    await load([ipos('I1', 200_000), ipos('I2', 100_000)])
    await load([ipos('I1', 200_000)])
    expect((await nights())[0]?.ipos).toMatchObject({ bills: 1, totalVnd: 220_000 })
  })

  it('bill hoàn một phần so theo số sau hoàn; hoàn hết thì đứng riêng', async () => {
    await load([ipos('I1', 150_000)])
    await appBill('PAID', 200_000, { refund: 50_000 })
    await appBill('PAID', 90_000, { refund: 90_000 })
    const night = await detail()
    expect(night).toMatchObject({ status: 'MATCHED', app: { bills: 1, goodsVnd: 150_000 } })
    expect(night.zero.app.map((bill) => bill.code)).toEqual(['DC-2'])
  })

  it('trả tiền lúc 05:30 vẫn thuộc đêm của lượt khách ở cả hai bên', async () => {
    await load([ipos('I1', 200_000, { out: '2026-10-25T05:30:00' })])
    await appBill('PAID', 200_000, { paidAt: '2026-10-24T22:31:00Z' })
    expect((await nights()).map((night) => [night.night, night.status])).toEqual([[NIGHT, 'MATCHED']])
  })

  it('quán kia không thấy gì, và câu trả lời không có tên khách', async () => {
    await load([ipos('I1', 200_000)])
    await appBill('PAID', 200_000)
    expect(JSON.stringify([await nights(), await detail()])).not.toMatch(/Tên Khách Thật|KIA|999000/)
    expect(await compareNights({ ...accountant, venueId: otherVenueId }, range)).toEqual([])
  })

  it('nhập file: đối soát và số tiền thu trên app không đổi; báo cáo Admin đổi đúng bằng số iPOS của đêm', async () => {
    await appBill('PAID', 200_000)
    const appSide = async () => [await dailyReconciliation(owner, NIGHT), await accountingRevenue(actor, range)]
    const before = await appSide()
    expect((await businessReport(owner, range)).totals).toMatchObject({ revenueVnd: 0, ipos: { bills: 0, ignoredAppBills: 1 } })
    await load([ipos('I1', 700_000), ipos('I2', 800_000)])
    expect(await appSide()).toEqual(before)
    expect((await businessReport(owner, range)).totals).toMatchObject({ revenueVnd: 1_650_000, paidBills: 2, ipos: { revenueVnd: 1_650_000, ignoredAppBills: 1 } })
  })

  it('ngày sai bị từ chối', async () => {
    expect((await session.agent.get('/api/v1/accounting/ipos/nights/2026-13-01')).status).toBe(422)
    expect((await session.agent.get('/api/v1/accounting/ipos/nights?from=2026-10-25&to=2026-10-24')).status).toBe(422)
  })
})
