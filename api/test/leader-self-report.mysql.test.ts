/** Đợt 4 · Phiên B: mục "Leader tự duyệt" của trang Đối soát. Cần migration 0107. */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import type { ReconciliationSelfApproved } from '../src/modules/reports/report.repository.js'
import { get, key, mysqlDescribe, ok, post, put, today } from './support/cashier-fixture.js'
import { clearFixture, initializeFixture } from './support/integration-fixture.js'
import {
  approve, pend, resetLeaderFixture, submit, TABLE_B, visitAt, type LeaderFixture,
} from './support/leader-fixture.js'

mysqlDescribe('Đối soát: đơn leader tự duyệt', () => {
  let f: LeaderFixture
  beforeAll(initializeFixture)
  beforeEach(async () => { f = await resetLeaderFixture() })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  const report = (date = today()) =>
    ok<{ selfApproved?: ReconciliationSelfApproved[] }>(get(f.owner, `/reports/reconciliation?date=${date}`))

  it('liệt kê ai, bàn, giờ, món, tiền; không lẫn đơn leader duyệt cho người khác', async () => {
    const visitA = await visitAt()
    await ok(submit(f.lan, visitA, [{ ...f.beer, quantity: 2 }, f.fries]))
    await ok(approve(f.lan, await pend(f.hoa, visitA, [f.wine])))
    await ok(submit(f.minh, await visitAt(TABLE_B), [f.wine]))

    const { selfApproved } = await report()
    expect(selfApproved).toMatchObject([
      {
        approvedBy: 'dot4_lan', tableCodes: ['A1'], amountVnd: 180_000,
        lines: [
          { itemName: 'BIA', quantity: 2, cancelledQuantity: 0 },
          { itemName: 'KHOAI', quantity: 1, cancelledQuantity: 0 },
        ],
      },
      { approvedBy: 'dot4_minh', tableCodes: ['B1'], amountVnd: 900_000, lines: [{ itemName: 'VANG', quantity: 1 }] },
    ])
    expect(Date.parse(selfApproved![0]!.submittedAt)).not.toBeNaN()
    expect((await report('2020-01-01')).selfApproved).toEqual([])
  })

  it('món đã bỏ khỏi bill vẫn hiện số đã trả, tiền chỉ tính phần còn lại', async () => {
    const visitId = await visitAt()
    const { order } = await ok<{ order: { orderId: number; lines: { lineNo: number; lineVersion: number }[] } }>(
      submit(f.lan, visitId, [{ ...f.beer, quantity: 2 }]))
    const line = order.lines[0]!
    await ok(post(f.lan, `/waiter/orders/${order.orderId}/lines/${line.lineNo}/cancellations`, {
      expectedLineVersion: line.lineVersion, quantity: 1, reason: 'Khách đổi ý', direct: true, returnKind: 'NOT_MADE',
      idempotencyKey: key(),
    }))
    expect((await report()).selfApproved).toMatchObject([
      { amountVnd: 50_000, lines: [{ quantity: 2, cancelledQuantity: 1 }] },
    ])
  })

  it('tắt công tắc: ngày không có đơn nào thì không có mục này, ngày đã có thì vẫn xem lại được', async () => {
    await ok(put(f.owner, '/settings/leader-orders', { enabled: false }))
    expect(await report()).not.toHaveProperty('selfApproved')
    await ok(put(f.owner, '/settings/leader-orders', { enabled: true }))
    await ok(submit(f.lan, await visitAt(), [f.beer]))
    await ok(put(f.owner, '/settings/leader-orders', { enabled: false }))
    expect((await report()).selfApproved).toHaveLength(1)
  })
})
