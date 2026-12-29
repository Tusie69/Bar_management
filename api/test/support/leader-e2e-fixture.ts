/**
 * Dữ liệu cho `web/e2e/leader-orders.mjs`: quán 21GAM với sơ đồ thật, hai món thử và một tài khoản mỗi vai cần có.
 *
 * XOÁ SẠCH database nó trỏ tới, nên người chạy phải ghi lại đúng tên database vào `E2E_WIPE_DB`.
 * Chạy: tsx test/support/leader-e2e-fixture.ts setup|state|cleanup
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
  ['bar', 'Bar Thử', 'BAR'], ['hoa', 'Hoa', 'WAITER'], ['lan', 'Lan', 'WAITER'], ['minh', 'Minh', 'WAITER'],
  ['chi', 'Chi', 'WAITER'], ['dung', 'Dũng', 'WAITER'],
] as const

if (env.database.host !== '127.0.0.1' || !env.database.name.endsWith('_test') || process.env.E2E_WIPE_DB !== env.database.name) {
  throw new Error('Refusing E2E fixture: E2E_WIPE_DB must repeat the name of a local *_test database')
}

async function setup(): Promise<void> {
  const password = process.env.E2E_PASSWORD
  if (!password) throw new Error('E2E_PASSWORD is required')
  await initializeFixture()
  await resetFixture()
  await seed21Gam()
  await databasePool.execute(
    "INSERT INTO venue_settings (organization_id, venue_id, `key`, `value`) VALUES (?, ?, 'payment_features', '{\"quickCollect\":true}')",
    [VENUE_ID, VENUE_ID])
  const passwordHash = await hashPassword(password)
  for (const [index, [name, displayName, role]] of ACCOUNTS.entries()) {
    const id = 21_200 + index
    await databasePool.execute('INSERT INTO users (id, username, display_name, password_hash) VALUES (?, ?, ?, ?)',
      [id, `leader_${name}`, displayName, passwordHash])
    await databasePool.execute('INSERT INTO memberships (id, organization_id, user_id) VALUES (?, ?, ?)', [id, VENUE_ID, id])
    await databasePool.execute(
      'INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id) SELECT ?, ?, id, ? FROM roles WHERE code = ?',
      [VENUE_ID, id, VENUE_ID, role])
  }
  for (const [code, name, station, price] of [
    ['E2E_BAR', 'Cocktail thử', 'BAR', 185_000], ['E2E_KITCHEN', 'Đồ nhắm thử', 'KITCHEN', 95_000],
  ] as const) {
    const itemId = await insertMenuItem({
      venueId: VENUE_ID, categoryId: await insertMenuCategory(VENUE_ID, code), code, name, station, verifiedByUserId: 21_200,
    })
    const variantId = await insertMenuVariant({ venueId: VENUE_ID, itemId, code: 'GLASS', unit: 'GLASS' })
    await insertMenuPrice(VENUE_ID, variantId, price)
  }
}

/** Đơn thật, đơn chờ và khoản đã thu trong database: nguồn đối chiếu độc lập với màn hình. */
async function state(): Promise<void> {
  const [orders] = await databasePool.query<RowDataPacket[]>(
    `SELECT o.visit_id AS visitId, u.username AS orderedBy, o.approval_kind AS approval, l.item_name AS item,
       CAST(l.net_quantity AS SIGNED) AS quantity
     FROM sales_orders o JOIN users u ON u.id = o.ordered_by_user_id JOIN sales_order_lines l ON l.order_id = o.id
     ORDER BY o.id, l.line_no`)
  const [pending] = await databasePool.query<RowDataPacket[]>('SELECT visit_id AS visitId, status FROM pending_orders ORDER BY id')
  const [payments] = await databasePool.query<RowDataPacket[]>(
    "SELECT b.visit_id AS visitId, b.subtotal_vnd AS subtotalVnd FROM bills b JOIN bill_payments p ON p.bill_id = b.id WHERE p.status = 'CAPTURED'")
  const numbers = (rows: RowDataPacket[]) => rows.map((row) => ({
    ...row, visitId: Number(row.visitId),
    ...(row.quantity === undefined ? {} : { quantity: Number(row.quantity) }),
    ...(row.subtotalVnd === undefined ? {} : { subtotalVnd: Number(row.subtotalVnd) }),
  }))
  console.log(`state=${JSON.stringify({ orders: numbers(orders), pending: numbers(pending), payments: numbers(payments) })}`)
}

const commands: Record<string, () => Promise<void>> = { setup, state, cleanup: clearFixture }
const command = commands[process.argv[2] ?? '']
if (!command) throw new Error('Expected setup, state or cleanup')
try { await command() } finally { await databasePool.end() }
