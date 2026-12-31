/** Q47, Q48 — vai Kế toán: chỉ xem và chỉ quán mình, qua HTTP thật và MySQL thật. */
import { randomUUID } from 'node:crypto'

import type { Router } from 'express'
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { accountRouter } from '../src/modules/accounts/account.route.js'
import { accountingBills, accountingReceipts, accountingRevenue } from '../src/modules/accounting/accounting.repository.js'
import { billRouter } from '../src/modules/bills/bill.route.js'
import { createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { bookingRouter } from '../src/modules/bookings/booking.route.js'
import { inventoryRouter } from '../src/modules/inventory/inventory.route.js'
import { operationRouter } from '../src/modules/operations/operation.route.js'
import { orderCancellationRouter } from '../src/modules/orders/order-cancellation.route.js'
import { waiterOrderRouter } from '../src/modules/orders/order.route.js'
import { preparationRouter } from '../src/modules/preparation/preparation.route.js'
import { receptionRouter } from '../src/modules/reception/guest-count.route.js'
import { referrerRouter } from '../src/modules/referrers/referrer.route.js'
import { reportRouter } from '../src/modules/reports/report.route.js'
import { businessReport, dailyReconciliation } from '../src/modules/reports/report.repository.js'
import { socialRouter } from '../src/modules/social/social.route.js'
import { tableRouter } from '../src/modules/tables/table.route.js'
import { settingsRouter, venueSettingsRouter } from '../src/modules/venues/venue-settings.route.js'
import { customerHistoryRouter } from '../src/modules/visits/customer-history.route.js'
import { receptionistCustomerLookupRouter } from '../src/modules/visits/receptionist-customer-lookup.route.js'
import { visitRouter } from '../src/modules/visits/visit.route.js'
import { waitlistRouter } from '../src/modules/waitlist/waitlist.route.js'
import {
  actor, businessDate, clearFixture, initializeFixture, loginAtPortal, otherVenueId, resetFixture, seedFixtureAccount,
  signInAtPortal, tableId,
} from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

type Session = Awaited<ReturnType<typeof signInAtPortal>>
const owner = { ...actor, userId: 9802, membershipId: 9802, portal: 'admin' as const }
const nextDate = '2030-10-25'
const ROUTERS: [string, Router][] = [
  ['/bills', billRouter], ['/bookings', bookingRouter], ['/accounts', accountRouter], ['/operations', operationRouter],
  ['/tables', tableRouter], ['/visits', visitRouter], ['/social', socialRouter], ['/waitlist', waitlistRouter],
  ['/referrers', referrerRouter], ['/settings', settingsRouter], ['/venues', venueSettingsRouter], ['/reception', receptionRouter],
  ['/le-tan', receptionistCustomerLookupRouter], ['/waiter', waiterOrderRouter], ['/orders', orderCancellationRouter],
  ['/preparation', preparationRouter], ['/reports', reportRouter], ['/inventory', inventoryRouter], ['', customerHistoryRouter],
]
const codeOf = (response: { body: unknown }) => (response.body as { error?: { code: string } }).error?.code

mysqlDescribe('Kế toán (MySQL)', () => {
  let accountant: Session
  let visitId: number
  let sequence = 0

  const raw = (path: string, session = accountant) => session.agent.get(`/api/v1${path}`)
  const get = async <T>(path: string, session = accountant): Promise<T> => {
    const response = await raw(`/accounting${path}`, session)
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    expect(response.headers['cache-control']).toContain('no-store')
    return response.body as T
  }
  const range = `from=${businessDate}&to=${nextDate}`

  async function bill(status: 'AWAITING_PAYMENT' | 'PAID' | 'VOIDED', subtotal: number, method = 'CASH', date = businessDate) {
    sequence += 1
    const vat = subtotal / 10
    const paid = status === 'PAID'
    const [result] = await databasePool.execute<ResultSetHeader>(
      `INSERT INTO bills (organization_id, venue_id, visit_id, business_date, bill_code, daily_seq, revision, status,
         vat_rate_basis_points, subtotal_vnd, vat_vnd, pre_round_total_vnd, rounding_adjustment_vnd, total_vnd,
         line_count, item_count, pricing_policy_snapshot, closed_by_user_id, paid_by_user_id, paid_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1000, ?, ?, ?, 0, ?, 1, 1, CAST('{}' AS JSON), 9802, ?, ?)`,
      [actor.organizationId, actor.venueId, visitId, date, `KT-${sequence}`, sequence, sequence, status, subtotal, vat, subtotal + vat,
        subtotal + vat, paid ? 9802 : null, paid ? new Date() : null])
    if (paid) {
      await databasePool.execute(
        `INSERT INTO bill_payments (organization_id, venue_id, bill_id, business_date, method, status, amount_vnd,
           tendered_amount_vnd, qr_payload, qr_payload_sha256, collected_by_user_id, confirmed_by_user_id, confirmed_at)
         VALUES (?, ?, ?, ?, ?, 'CAPTURED', ?, ?, ?, ?, 9802, 9802, UTC_TIMESTAMP(3))`,
        [actor.organizationId, actor.venueId, result.insertId, date, method, subtotal + vat, method === 'CASH' ? subtotal + vat : null,
          method === 'CASH' ? null : 'TEST-QR', method === 'CASH' ? null : 'a'.repeat(64)])
    }
    return result.insertId
  }

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    sequence = 0
    await seedFixtureAccount(9860, 'integration_accountant', 'ACCOUNTANT')
    accountant = await signInAtPortal('integration_accountant', 'accountant')
    visitId = (await createWalkIn(actor, { tableIds: [tableId], partySize: 2, businessDate })).visitId
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  it('mặc định chỉ xem, trừ số tiền của đề xuất chi; đăng nhập đúng cổng của mình', async () => {
    const me = await raw('/auth/me')
    expect((me.body as { permissions: string[] }).permissions.sort()).toEqual(['accounting.read', 'ipos.import', 'spending.amount.edit', 'spending.read', 'stock.read'])
    for (const portal of ['admin', 'cashier', 'warehouse'] as const) {
      expect((await loginAtPortal('integration_accountant', portal)).status).not.toBe(200)
    }
    expect((await loginAtPortal('integration_owner', 'accountant')).status).not.toBe(200)
  })

  it('doanh thu theo ngày và theo hình thức khớp với báo cáo và đối soát của Admin', async () => {
    await bill('PAID', 100_000)
    await bill('PAID', 200_000, 'BANK_TRANSFER')
    await bill('PAID', 50_000, 'CASH', nextDate)
    await bill('AWAITING_PAYMENT', 900_000)
    await bill('VOIDED', 700_000)
    const revenue = await get<{ methods: string[]; days: { totalVnd: number }[] }>(`/revenue?${range}`)
    expect(revenue.methods).toEqual(['BANK_TRANSFER', 'CASH'])
    expect(revenue.days).toEqual([
      { businessDate, paidBills: 2, subtotalVnd: 300_000, vatVnd: 30_000, roundingVnd: 0, totalVnd: 330_000,
        source: 'APP', discountVnd: 0, feeVnd: 0, methods: { CASH: 110_000, BANK_TRANSFER: 220_000 } },
      { businessDate: nextDate, paidBills: 1, subtotalVnd: 50_000, vatVnd: 5_000, roundingVnd: 0, totalVnd: 55_000,
        source: 'APP', discountVnd: 0, feeVnd: 0, methods: { CASH: 55_000 } },
    ])
    const report = await businessReport(owner, { from: businessDate, to: nextDate })
    expect(revenue.days.reduce((sum, day) => sum + day.totalVnd, 0)).toBe(report.totals.revenueVnd)
    expect(await get(`/reconciliation?date=${businessDate}`)).toEqual(await dailyReconciliation(owner, businessDate))
  })

  it('danh sách bill có đủ mọi trạng thái, không có thông tin khách', async () => {
    const paid = await bill('PAID', 100_000)
    await bill('AWAITING_PAYMENT', 50_000)
    await bill('VOIDED', 70_000)
    const { bills } = await get<{ bills: object[] }>(`/bills?${range}`)
    expect(bills).toMatchObject([
      { billId: paid, billCode: 'KT-1', status: 'PAID', tables: 'A1', vatRateBasisPoints: 1000, totalVnd: 110_000, method: 'CASH' },
      { billCode: 'KT-2', status: 'AWAITING_PAYMENT', paidAt: null, method: null },
      { billCode: 'KT-3', status: 'VOIDED' },
    ])
    expect(JSON.stringify(bills)).not.toMatch(/phone|customer|guest/i)
    expect(await get(`/bills/${paid}`)).toEqual({ billId: paid, lines: [] })
  })

  it('phiếu nhập kho: đủ dòng, phiếu đã hủy vẫn hiện và được đánh dấu; hao hụt không nằm ở đây', async () => {
    const admin = await signInAtPortal('integration_owner', 'admin')
    const post = (path: string, body: object) => admin.agent.post(`/api/v1/inventory${path}`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', admin.csrfToken).set('Idempotency-Key', randomUUID()).send(body)
    const item = (await post('/items', {
      name: 'Gin 700ml', category: 'Gin', baseUnit: 'ML', unitName: 'Chai', unitContent: 700, countsTenths: true, countCycle: 'SHIFT', minQuantity: null,
    })).body as { id: number }
    const lines = [{ itemId: item.id, quantity: 2.5, amountVnd: 1_250_000 }]
    await post('/documents', { kind: 'RECEIPT', supplierName: 'NCC A', lines })
    const wrong = (await post('/documents', { kind: 'RECEIPT', supplierName: 'NCC B', lines })).body as { id: number }
    await post(`/documents/${wrong.id}/void`, { version: 1, reason: 'Nhập nhầm' })
    await post('/documents', { kind: 'WASTE', reason: 'Vỡ', lines: [{ itemId: item.id, quantity: 1 }] })

    const { businessDate: today } = await get<{ businessDate: string }>('/today')
    const receipts = await get<{ lines: object[] }>(`/receipts?from=${today}&to=${today}`)
    expect(receipts.lines).toMatchObject([
      { supplierName: 'NCC A', itemName: 'Gin 700ml', unitName: 'Chai', quantity: 2.5, amountVnd: 1_250_000, isVoided: false },
      { supplierName: 'NCC B', isVoided: true, voidReason: 'Nhập nhầm' },
    ])
  })

  it('không ghi được gì: bill, thu tiền, giá, VAT, tài khoản nhận tiền, kho và tài khoản nhân viên', async () => {
    await bill('AWAITING_PAYMENT', 100_000)
    const snapshot = async () => {
      const tables = ['bills', 'bill_payments', 'venues', 'venue_settings', 'stock_items', 'stock_documents', 'menu_variant_vat', 'menu_variant_prices', 'users']
      return Promise.all(tables.map(async (table) => (await databasePool.query<RowDataPacket[]>(`SELECT * FROM ${table}`))[0]))
    }
    const before = await snapshot()
    // Quét mọi đường ghi mà các router đang khai, nên endpoint ghi thêm sau này mà quên chặn thì test đỏ.
    const open: string[] = []
    let checked = 0
    for (const [prefix, router] of ROUTERS) {
      for (const layer of router.stack) {
        if (!layer.route) continue
        const { path, methods } = layer.route as unknown as { path: string; methods: Record<string, boolean> }
        for (const method of ['post', 'put', 'patch', 'delete'] as const) {
          if (!methods[method]) continue
          checked += 1
          const url = `/api/v1${prefix}${path.replace(':station', 'bar').replace(/:\w+/g, '1')}`
          const response = await accountant.agent[method](url)
            .set('Origin', env.webOrigin).set('X-CSRF-Token', accountant.csrfToken).set('Idempotency-Key', randomUUID()).send({})
          if (response.status !== 403) open.push(`${method} ${prefix}${path} ${response.status}`)
        }
      }
    }
    expect(checked).toBeGreaterThan(60)
    // Đổi mật khẩu của chính mình và nhật ký sự cố của máy đang dùng: mọi tài khoản đều có, không đụng số liệu.
    expect(open).toEqual(['post /accounts/me/password 400', 'post /operations/incidents 400'])
    expect(await snapshot()).toEqual(before)
  })

  it('không đọc được khu vực khác: báo cáo Admin, nhật ký, khách, tài khoản, số lệch kho', async () => {
    for (const path of ['/reports/business?from=2030-10-24&to=2030-10-24', '/operations/audit', '/customers/duplicates', '/accounts', '/inventory/overview?scope=all']) {
      expect((await raw(path)).status, path).not.toBe(200)
    }
  })

  it('chỉ thấy quán của mình, và vai khác không vào được khi chưa được tích', async () => {
    const billId = await bill('PAID', 100_000)
    // Một API chỉ phục vụ một quán, nên phía quán khác được hỏi thẳng ở tầng đọc dữ liệu.
    const other = { ...actor, venueId: otherVenueId }
    const span = { from: businessDate, to: nextDate }
    expect((await accountingBills(other, span)).bills).toEqual([])
    expect((await accountingRevenue(other, span)).days).toEqual([])
    expect((await accountingReceipts(other, span)).lines).toEqual([])
    expect(codeOf(await raw(`/accounting/bills/${billId + 1}`))).toBe('BILL_NOT_FOUND')
    await seedFixtureAccount(9861, 'other_accountant', 'ACCOUNTANT', otherVenueId)
    expect((await loginAtPortal('other_accountant', 'accountant')).status).toBe(403)
    await seedFixtureAccount(9862, 'integration_waiter', 'WAITER')
    const waiter = await signInAtPortal('integration_waiter', 'waiter')
    expect((await raw(`/accounting/bills?${range}`, waiter)).status).toBe(403)
  })

  it('từ chối ngày sai và khoảng quá dài', async () => {
    for (const query of ['from=2030-02-30&to=2030-03-01', 'from=2030-03-02&to=2030-03-01', 'from=2030-01-01&to=2030-04-03', '']) {
      expect((await raw(`/accounting/bills?${query}`)).status, query).toBe(422)
    }
    expect((await raw('/accounting/bills?from=2030-01-01&to=2030-04-02')).status).toBe(200)
  })
})
