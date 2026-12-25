/** Bối cảnh chung của các test đợt 3 về thu tiền: quán có Thu ngân, Phục vụ, một món 100.000đ và vài bàn. */
import { randomUUID } from 'node:crypto'

import type { RowDataPacket } from 'mysql2/promise'
import type { Response } from 'supertest'
import { describe, expect } from 'vitest'

import { env } from '../../src/config/env.js'
import { databasePool } from '../../src/database/pool.js'
import { closeBill } from '../../src/modules/bills/bill.repository.js'
import type { BillView } from '../../src/modules/bills/bill.model.js'
import { updatePaymentFeatures, type PaymentFeature } from '../../src/modules/bills/payment-features.js'
import { businessDateAt } from '../../src/modules/bookings/business-date.js'
import { createWalkIn } from '../../src/modules/bookings/booking.repository.js'
import { createWaiterOrder } from '../../src/modules/orders/order.repository.js'
import { applicationNow } from '../../src/time/application-clock.js'
import { actor, resetFixture, seedFixtureAccount, signInAtPortal, tableId } from './integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './menu-fixture.js'

export const mysqlDescribe: typeof describe.skip = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

export type Session = Awaited<ReturnType<typeof signInAtPortal>>

/** Mỗi ly 100.000đ, VAT 10%. */
export const DRINK_TOTAL_VND = 110_000

export const key = () => randomUUID()

export async function rows<T>(sql: string, values: (string | number | null)[] = []): Promise<(RowDataPacket & T)[]> {
  const [result] = await databasePool.execute<(RowDataPacket & T)[]>(sql, values)
  return result
}

export const errorCode = (response: { body: unknown }) => (response.body as { error?: { code: string } }).error?.code

export function post(session: Session, path: string, body: object): Promise<Response> {
  return session.agent.post(`/api/v1${path}`).set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).send(body)
}
export function put(session: Session, path: string, body: object): Promise<Response> {
  return session.agent.put(`/api/v1${path}`).set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).send(body)
}
export const get = (session: Session, path: string): Promise<Response> => session.agent.get(`/api/v1${path}`)

export async function ok<T>(pending: Promise<Response>): Promise<T> {
  const response = await pending
  expect([200, 201], JSON.stringify(response.body)).toContain(response.status)
  return response.body as T
}

let menu: { variantId: number; priceId: number }

export async function resetCashierFixture(): Promise<{ cashier: Session }> {
  await resetFixture()
  await seedFixtureAccount(9861, 'dot3_cashier', 'CASHIER')
  const categoryId = await insertMenuCategory(actor.venueId, 'WHISKY')
  const itemId = await insertMenuItem({
    venueId: actor.venueId, categoryId, code: 'GIN', name: 'GIN', station: 'BAR', verifiedByUserId: actor.userId,
  })
  const variantId = await insertMenuVariant({ venueId: actor.venueId, itemId, code: 'GLASS', unit: 'GLASS' })
  menu = { variantId, priceId: await insertMenuPrice(actor.venueId, variantId, 100_000) }
  // Số tài khoản trong test là số giả.
  for (const [settingKey, value] of [
    ['payment.vietqr.bank_bin', '970415'], ['payment.vietqr.account_number', '000011112222'],
    ['payment.vietqr.account_name', 'QUAN THU NGHIEM'], ['payment.vietqr.is_demo', false],
  ] as const) await setting(settingKey, value)
  return { cashier: await signInAtPortal('dot3_cashier', 'cashier') }
}

export async function setting(settingKey: string, value: unknown): Promise<void> {
  await databasePool.execute(
    'INSERT INTO venue_settings (organization_id, venue_id, `key`, `value`) VALUES (?, ?, ?, CAST(? AS JSON))',
    [actor.organizationId, actor.venueId, settingKey, JSON.stringify(value)],
  )
}

export const enable = (...features: PaymentFeature[]) =>
  updatePaymentFeatures(actor, Object.fromEntries(features.map((feature) => [feature, true])))

/** Thêm quyền riêng cho một tài khoản, như khi Chủ quán tích ở trang Tài khoản. */
export async function grant(userId: number, code: string): Promise<void> {
  await databasePool.execute(
    `INSERT INTO user_permission_overrides (organization_id, user_id, permission_id, is_enabled, updated_by_user_id)
     SELECT ?, ?, id, 1, ? FROM permissions WHERE code = ?`,
    [actor.organizationId, userId, actor.userId, code],
  )
}

export async function addTable(id: number, code: string): Promise<number> {
  await databasePool.execute(
    `INSERT INTO dining_tables (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
     VALUES (?, ?, ?, ?, ?, ?, 'TABLE', 4, 50, 60)`,
    [id, actor.organizationId, actor.venueId, tableId, code, code],
  )
  return id
}

export const today = () => businessDateAt(applicationNow())

export async function openVisit(table = tableId, businessDate = today()): Promise<number> {
  return (await createWalkIn(actor, { tableIds: [table], partySize: 2, businessDate })).visitId
}

export async function order(visitId: number, quantity = 1): Promise<void> {
  await createWaiterOrder(actor, {
    visitId, lines: [{ ...menu, priceVersion: 1, quantity }], idempotencyKey: key(),
  })
}

/** Bàn vừa gọi món và đã xuất bill, chưa thu. */
export async function issuedBill(table = tableId, quantity = 1): Promise<BillView> {
  const visitId = await openVisit(table)
  await order(visitId, quantity)
  return closeBill(actor, { visitId, idempotencyKey: key() })
}
