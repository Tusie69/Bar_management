/**
 * Dữ liệu cho `web/e2e/item-refund.mjs`: quán 21GAM bật Leader duyệt đơn, KHÔNG bật Huỷ bill đã thu, hai món thử.
 *
 * XOÁ SẠCH database nó trỏ tới, nên người chạy phải ghi lại đúng tên database vào `E2E_WIPE_DB`.
 * Chạy: tsx test/support/refund-e2e-fixture.ts setup|state|cleanup
 */
import type { RowDataPacket } from 'mysql2/promise'

import { hashPassword } from '../../src/auth/password.js'
import { env } from '../../src/config/env.js'
import { databasePool } from '../../src/database/pool.js'
import { clearFixture, initializeFixture, resetFixture } from './integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './menu-fixture.js'
import { seed21Gam } from './seed-21gam.js'

const VENUE_ID = 1
const ACCOUNTS = [
  ['quanly', 'Quản Lý Thử', 'OWNER'], ['letan', 'Lễ Tân Thử', 'RECEPTIONIST'], ['thungan', 'Thu Ngân Thử', 'CASHIER'],
] as const

if (env.database.host !== '127.0.0.1' || !env.database.name.endsWith('_test') || process.env.E2E_WIPE_DB !== env.database.name) {
  throw new Error('Refusing E2E fixture: E2E_WIPE_DB must repeat the name of a local *_test database')
}

async function setting(key: string, value: object): Promise<void> {
  await databasePool.execute(
    'INSERT INTO venue_settings (organization_id, venue_id, `key`, `value`) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`)',
    [VENUE_ID, VENUE_ID, key, JSON.stringify(value)])
}

async function setup(): Promise<void> {
  const password = process.env.E2E_PASSWORD
  if (!password) throw new Error('E2E_PASSWORD is required')
  await initializeFixture()
  await resetFixture()
  await seed21Gam()
  await setting('payment_features', { quickCollect: true, cashDrawer: true, splitMerge: true })
  await setting('leader_orders', { enabled: true })
  const passwordHash = await hashPassword(password)
  for (const [index, [name, displayName, role]] of ACCOUNTS.entries()) {
    const id = 21_400 + index
    await databasePool.execute('INSERT INTO users (id, username, display_name, password_hash) VALUES (?, ?, ?, ?)',
      [id, `refund_${name}`, displayName, passwordHash])
    await databasePool.execute('INSERT INTO memberships (id, organization_id, user_id) VALUES (?, ?, ?)', [id, VENUE_ID, id])
    await databasePool.execute(
      'INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id) SELECT ?, ?, id, ? FROM roles WHERE code = ?',
      [VENUE_ID, id, VENUE_ID, role])
  }
  const categoryId = await insertMenuCategory(VENUE_ID, 'E2E')
  const menu: Record<string, { variantId: number; priceId: number }> = {}
  for (const [code, name, unit, price] of [['beer', 'Bia thử', 'BOTTLE', 45_500], ['cocktail', 'Cocktail thử', 'GLASS', 120_300]] as const) {
    const itemId = await insertMenuItem({
      venueId: VENUE_ID, categoryId, code: code.toUpperCase(), name, station: 'BAR', verifiedByUserId: 21_400,
    })
    const variantId = await insertMenuVariant({ venueId: VENUE_ID, itemId, code: unit, unit })
    menu[code] = { variantId, priceId: await insertMenuPrice(VENUE_ID, variantId, price) }
  }
  console.log(`menu=${JSON.stringify(menu)}`)
}

/** Bill, tiền hoàn và số món còn hiệu lực trong database: nguồn đối chiếu độc lập với màn hình. */
async function state(): Promise<void> {
  const [bills] = await databasePool.query<RowDataPacket[]>(
    `SELECT b.id, b.visit_id AS visitId, b.status, b.total_vnd AS totalVnd,
       (SELECT IFNULL(SUM(r.amount_vnd), 0) FROM bill_refunds r WHERE r.bill_id = b.id) AS refundedVnd
     FROM bills b ORDER BY b.id`)
  const [returns] = await databasePool.query<RowDataPacket[]>(
    `SELECT l.item_name AS item, c.quantity, c.return_kind AS kind, c.status
     FROM bill_refund_lines rl JOIN sales_order_cancellations c ON c.id = rl.cancellation_id
     JOIN sales_order_lines l ON l.id = rl.order_line_id ORDER BY rl.id`)
  console.log(`state=${JSON.stringify({
    bills: bills.map((row) => ({
      id: Number(row.id), visitId: Number(row.visitId), status: String(row.status),
      totalVnd: Number(row.totalVnd), refundedVnd: Number(row.refundedVnd),
    })),
    returns: returns.map((row) => `${row.quantity} ${row.item} ${row.kind} ${row.status}`),
  })}`)
}

const commands: Record<string, () => Promise<void>> = { setup, state, cleanup: clearFixture }
const command = commands[process.argv[2] ?? '']
if (!command) throw new Error('Expected setup, state or cleanup')
try { await command() } finally { await databasePool.end() }
