/** Dựng bill hai bên của quán thử: bill iPOS qua đúng đường nhập file, bill app ghi thẳng vào database. */
import type { ResultSetHeader } from 'mysql2/promise'

import { databasePool } from '../../src/database/pool.js'
import { importD07, previewImport } from '../../src/modules/ipos/ipos-import.repository.js'
import { actor, otherVenueId, seedFixtureAccount } from './integration-fixture.js'
import { buildD07, type FakeBill } from './ipos-file.js'

export const IPOS_NIGHT = '2026-10-24'
export const iposRange = { from: '2026-10-23', to: '2026-10-25' }
export const owner = { ...actor, userId: 9802, membershipId: 9802, portal: 'admin' as const }
const accountant = { ...actor, userId: 9860, membershipId: 9860 }

export const iposBill = (code: string, gross: number, over: Partial<FakeBill> = {}): FakeBill => ({
  code, number: code, out: `${IPOS_NIGHT}T23:15:00`, table: 'A01 - KHU A', method: 'Tiền mặt', gross, fee: gross / 10, ...over,
})

/** Gọi sau `resetFixture`: khai cửa hàng iPOS cho hai quán thử và tạo tài khoản Kế toán. */
export async function configureIpos(over: Record<string, unknown> = {}): Promise<void> {
  await seedFixtureAccount(9860, 'integration_accountant', 'ACCOUNTANT')
  for (const [venueId, storeId] of [[actor.venueId, '900001'], [otherVenueId, '900002']] as const) {
    await databasePool.query("INSERT INTO venue_settings (organization_id, venue_id, `key`, `value`) VALUES (?, ?, 'ipos', ?)",
      [actor.organizationId, venueId, JSON.stringify({ storeId, prefixes: {}, codes: {}, ...(venueId === actor.venueId ? over : {}) })])
  }
}

export async function setStoredAppFrom(appFrom: string | null): Promise<void> {
  await databasePool.query("UPDATE venue_settings SET `value` = ? WHERE venue_id = ? AND `key` = 'ipos'",
    [JSON.stringify({ storeId: '900001', prefixes: {}, codes: {}, ...(appFrom ? { appFrom } : {}) }), actor.venueId])
}

export async function loadIpos(bills: FakeBill[], period = iposRange): Promise<number> {
  const bytes = buildD07('SHORT', [{ id: '900001', name: 'NHÀ', bills }], period)
  const { sha256 } = await previewImport(accountant, bytes, 'x.xlsx')
  return (await importD07(accountant, bytes, 'x.xlsx', period, sha256)).importId!
}

let sequence = 0
/** Bill app đã thu tiền mặt, VAT 10%: `subtotal` 100.000 thì tổng là 110.000. */
export async function appBill(
  visitId: number, subtotal: number, over: { date?: string; status?: 'PAID' | 'AWAITING_PAYMENT' | 'VOIDED' } = {},
): Promise<number> {
  sequence += 1
  const { date = IPOS_NIGHT, status = 'PAID' } = over
  const vat = subtotal / 10
  const paid = status === 'PAID'
  const [bill] = await databasePool.query<ResultSetHeader>(
    `INSERT INTO bills (organization_id, venue_id, visit_id, business_date, bill_code, daily_seq, revision, status,
       vat_rate_basis_points, subtotal_vnd, vat_vnd, pre_round_total_vnd, rounding_adjustment_vnd, total_vnd,
       line_count, item_count, pricing_policy_snapshot, closed_by_user_id, paid_by_user_id, paid_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1000, ?, ?, ?, 0, ?, 1, 1, CAST('{}' AS JSON), 9802, ?, ?)`,
    [actor.organizationId, actor.venueId, visitId, date, `HN-${sequence}`, sequence, sequence, status, subtotal, vat, subtotal + vat,
      subtotal + vat, paid ? 9802 : null, paid ? new Date(`${date}T16:20:00Z`) : null])
  if (paid) {
    await databasePool.query(
      `INSERT INTO bill_payments (organization_id, venue_id, bill_id, business_date, method, status, amount_vnd,
         tendered_amount_vnd, collected_by_user_id, confirmed_by_user_id, confirmed_at)
       VALUES (?, ?, ?, ?, 'CASH', 'CAPTURED', ?, ?, 9802, 9802, UTC_TIMESTAMP(3))`,
      [actor.organizationId, actor.venueId, bill.insertId, date, subtotal + vat, subtotal + vat])
  }
  return bill.insertId
}

/** Một lượt khách không cần bàn, để có số khách ở một đêm cũ. */
export async function guestVisit(guests: number, date = IPOS_NIGHT): Promise<number> {
  const [created] = await databasePool.query<ResultSetHeader>(
    `INSERT INTO visits (organization_id, venue_id, origin, guest_count, started_at, business_date, created_by_user_id)
     VALUES (?, ?, 'WALK_IN', ?, ?, ?, 9801)`,
    [actor.organizationId, actor.venueId, guests, `${date} 13:00:00`, date])
  return created.insertId
}
