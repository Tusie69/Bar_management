/** Đợt 2 — cấu hình theo quán trên trang Admin: VAT (404). */
import { randomUUID } from 'node:crypto'

import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import type { BillView } from '../src/modules/bills/bill.model.js'
import { closeBill, previewBill, readBillView } from '../src/modules/bills/bill.repository.js'
import { createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { listAuditEntries } from '../src/modules/operations/audit.repository.js'
import { createWaiterOrder } from '../src/modules/orders/order.repository.js'
import {
  actor, businessDate, clearFixture, initializeFixture, login, otherVenueId, resetFixture, tableId,
} from './support/integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './support/menu-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

async function rows<T>(sql: string, values: (string | number)[] = []): Promise<(RowDataPacket & T)[]> {
  const [result] = await databasePool.execute<(RowDataPacket & T)[]>(sql, values)
  return result
}

async function put(path: string, body: object, username = 'integration_owner') {
  const session = await login(username)
  return session.agent.put(`/api/v1/settings${path}`)
    .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).send(body)
}

async function settings(username = 'integration_reception'): Promise<Record<string, unknown>> {
  return (await (await login(username)).agent.get('/api/v1/settings')).body as Record<string, unknown>
}

const codeOf = (response: { body: unknown }) => (response.body as { error?: { code: string } }).error?.code

const configLogs = () => rows<{ changes: unknown; actor_user_id: string; venue_id: string }>(
  "SELECT changes, actor_user_id, venue_id FROM operation_log WHERE action = 'VENUE_SETTINGS_UPDATED' ORDER BY id")

/** Bàn có đúng một món 100.000đ. */
async function visitWithOneDrink(): Promise<number> {
  const category = await insertMenuCategory(actor.venueId, 'WHISKY')
  const itemId = await insertMenuItem({
    venueId: actor.venueId, categoryId: category, code: 'GIN', name: 'GIN', station: 'BAR', verifiedByUserId: actor.userId,
  })
  const variantId = await insertMenuVariant({ venueId: actor.venueId, itemId, code: 'GLASS', unit: 'GLASS' })
  const priceId = await insertMenuPrice(actor.venueId, variantId, 100_000)
  const { visitId } = await createWalkIn(actor, { tableIds: [tableId], partySize: 2, businessDate })
  await createWaiterOrder(actor, {
    visitId, lines: [{ variantId, priceId, priceVersion: 1, quantity: 1 }], idempotencyKey: randomUUID(),
  })
  return visitId
}
const issue = (visitId: number): Promise<BillView> => closeBill(actor, { visitId, idempotencyKey: randomUUID() })

mysqlDescribe('Cấu hình theo quán (MySQL)', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  describe('404 — VAT', () => {
    it('đặt 8%: món 100.000đ ra VAT 8% 8.000đ, tổng 108.000đ', async () => {
      const visitId = await visitWithOneDrink()
      expect((await previewBill(actor, visitId)).totalVnd).toBe(110_000)

      const saved = await put('/vat', { vatRateBasisPoints: 800 })
      expect(saved.status, JSON.stringify(saved.body)).toBe(200)
      expect(saved.body).toMatchObject({ vatRateBasisPoints: 800 })

      const bill = await issue(visitId)
      expect(bill).toMatchObject({ subtotalVnd: 100_000, vatRateBasisPoints: 800, vatVnd: 8_000, totalVnd: 108_000 })
      expect(bill.charges.map((charge) => charge.explanation)).toContain('VAT 8%')
    })

    it('bill đã xuất giữ nguyên mức và số tiền sau khi đổi VAT', async () => {
      const issued = await issue(await visitWithOneDrink())
      expect(issued).toMatchObject({ vatRateBasisPoints: 1000, totalVnd: 110_000 })
      expect((await put('/vat', { vatRateBasisPoints: 800 })).status).toBe(200)
      expect(await readBillView(databasePool, actor, issued.id))
        .toMatchObject({ vatRateBasisPoints: 1000, vatVnd: 10_000, totalVnd: 110_000 })
    })

    it('chỉ người có venue.configure đổi được, và chỉ đổi quán của mình', async () => {
      expect((await put('/vat', { vatRateBasisPoints: 800 }, 'integration_reception')).status).toBe(403)
      expect((await put('/vat', { vatRateBasisPoints: 800 })).status).toBe(200)
      expect((await rows<{ vat_rate_basis_points: number }>(
        'SELECT vat_rate_basis_points FROM venues WHERE id = ?', [otherVenueId]))[0]!.vat_rate_basis_points).toBe(1000)
      expect(await settings()).toMatchObject({ vatRateBasisPoints: 800 })
    })

    it('nhật ký ghi ai đổi, từ mức nào sang mức nào; lưu lại mức cũ thì không ghi', async () => {
      await put('/vat', { vatRateBasisPoints: 800 })
      await put('/vat', { vatRateBasisPoints: 800 })
      const logs = await configLogs()
      expect(logs).toHaveLength(1)
      expect(logs[0]).toMatchObject({
        actor_user_id: '9802', venue_id: String(actor.venueId),
        changes: [{ type: 'vat_rate_basis_points', before: 1000, value: 800, setting: 'VAT: 10% → 8%' }],
      })
      const audit = await listAuditEntries(actor, { limit: 50 })
      expect(JSON.stringify(audit)).toContain('VAT: 10% → 8%')
    })

    it('từ chối mức sai', async () => {
      for (const body of [
        {}, { vatRateBasisPoints: '800' }, { vatRateBasisPoints: 8.5 }, { vatRateBasisPoints: -1 },
        { vatRateBasisPoints: 2001 }, { vatRateBasisPoints: 800, venueId: otherVenueId },
      ]) {
        const response = await put('/vat', body)
        expect([response.status, codeOf(response)], JSON.stringify(body)).toEqual([400, 'INVALID_VAT_RATE'])
      }
    })
  })
})
