/**
 * Dữ liệu cho `web/e2e/mid9-bar-orders.mjs`: quán MID9 dựng từ đúng tệp `venue-11.json` dùng khi triển khai,
 * bốn tài khoản (Bartender, Lễ tân, Thu ngân, Phục vụ) và một món Bar, một món Bếp.
 *
 * XOÁ SẠCH database nó trỏ tới, nên chỉ nhận 127.0.0.1, database thử và cổng khác 3306.
 * Chạy: tsx test/support/mid9-bar-e2e-fixture.ts setup|snapshot|cleanup
 */
import { readFileSync } from 'node:fs'

import type { RowDataPacket } from 'mysql2/promise'

import { hashPassword } from '../../src/auth/password.js'
import { env } from '../../src/config/env.js'
import { databasePool } from '../../src/database/pool.js'
import { provisionVenue, type VenueData } from '../../src/database/provision-venue.js'
import { clearFixture, initializeFixture, resetFixture } from './integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './menu-fixture.js'

const VENUE_ID = 11
const ROLES = { bar: 'BAR', reception: 'RECEPTIONIST', cashier: 'CASHIER', waiter: 'WAITER' } as const

if (env.database.host !== '127.0.0.1' || env.database.port === 3306 || !env.database.name.endsWith('_test')) {
  throw new Error('Refusing E2E fixture outside a local throwaway database')
}

async function setup(): Promise<void> {
  const password = process.env.E2E_PASSWORD
  if (!password) throw new Error('E2E_PASSWORD is required')
  await initializeFixture()
  await resetFixture()
  const connection = await databasePool.getConnection()
  try {
    await provisionVenue(connection, JSON.parse(
      readFileSync(new URL(`../../database/venues/venue-${VENUE_ID}.json`, import.meta.url), 'utf8')) as VenueData)
  } finally { connection.release() }
  await databasePool.execute('UPDATE venues SET vat_rate_basis_points = 800 WHERE id = ?', [VENUE_ID])
  const passwordHash = await hashPassword(password)
  for (const [index, [name, role]] of Object.entries(ROLES).entries()) {
    const id = 21_100 + index
    await databasePool.execute('INSERT INTO users (id, username, display_name, password_hash) VALUES (?, ?, ?, ?)',
      [id, `mid9_${name}`, `MID9 ${name}`, passwordHash])
    await databasePool.execute('INSERT INTO memberships (id, organization_id, user_id) VALUES (?, ?, ?)', [id, VENUE_ID, id])
    await databasePool.execute(
      'INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id) SELECT ?, ?, id, ? FROM roles WHERE code = ?',
      [VENUE_ID, id, VENUE_ID, role])
  }
  for (const [code, name, station, price] of [
    ['E2E_BAR', 'Cocktail thử', 'BAR', 185_000], ['E2E_KITCHEN', 'Đồ nhắm thử', 'KITCHEN', 95_500],
  ] as const) {
    const itemId = await insertMenuItem({
      venueId: VENUE_ID, categoryId: await insertMenuCategory(VENUE_ID, code), code, name, station, verifiedByUserId: 21_100,
    })
    const variantId = await insertMenuVariant({ venueId: VENUE_ID, itemId, code: 'GLASS', unit: 'GLASS' })
    await insertMenuPrice(VENUE_ID, variantId, price)
  }
}

/** Đơn đã lưu, theo vị trí khách đang ngồi: nguồn đối chiếu độc lập với màn hình. */
async function snapshot(): Promise<void> {
  const [orders] = await databasePool.execute<RowDataPacket[]>(
    `SELECT o.id, o.venue_id AS venueId, o.visit_id AS visitId, o.ordered_by_user_id AS orderedBy,
       (SELECT GROUP_CONCAT(dt.code ORDER BY dt.code) FROM table_allocations a JOIN dining_tables dt ON dt.id = a.table_id
        WHERE a.visit_id = o.visit_id AND a.released_at IS NULL) AS tables,
       (SELECT CAST(SUM(l.quantity) AS UNSIGNED) FROM sales_order_lines l WHERE l.order_id = o.id) AS items
     FROM sales_orders o ORDER BY o.id`)
  console.log(`snapshot=${JSON.stringify(orders.map((row) => ({
    ...row, id: Number(row.id), venueId: Number(row.venueId), visitId: Number(row.visitId),
    orderedBy: Number(row.orderedBy), items: Number(row.items) })))}`)
}

const commands: Record<string, () => Promise<void>> = { setup, snapshot, cleanup: clearFixture }
const command = commands[process.argv[2] ?? '']
if (!command) throw new Error('Expected setup, snapshot or cleanup')
try { await command() } finally { await databasePool.end() }
