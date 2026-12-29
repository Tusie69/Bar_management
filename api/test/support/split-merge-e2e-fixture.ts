/**
 * Dữ liệu cho `web/e2e/split-merge.mjs`: quán 21GAM, hai món thử, công tắc Gộp và tách bill đang bật.
 *
 * XOÁ SẠCH database nó trỏ tới, nên người chạy phải ghi lại đúng tên database vào `E2E_WIPE_DB`.
 * Chạy: tsx test/support/split-merge-e2e-fixture.ts setup|state|classic|cleanup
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
  ['quanly', 'Quản Lý Thử', 'OWNER'], ['letan', 'Lễ Tân Thử', 'RECEPTIONIST'], ['thungan', 'Lan', 'CASHIER'], ['thungan2', 'Minh', 'CASHIER'], ['phucvu', 'Hoa', 'WAITER'],
] as const

if (env.database.host !== '127.0.0.1' || !env.database.name.endsWith('_test') || process.env.E2E_WIPE_DB !== env.database.name) {
  throw new Error('Refusing E2E fixture: E2E_WIPE_DB must repeat the name of a local *_test database')
}

async function features(value: Record<string, boolean>): Promise<void> {
  await databasePool.execute(
    `INSERT INTO venue_settings (organization_id, venue_id, \`key\`, \`value\`) VALUES (?, ?, 'payment_features', ?)
     ON DUPLICATE KEY UPDATE \`value\` = VALUES(\`value\`)`,
    [VENUE_ID, VENUE_ID, JSON.stringify(value)])
}

async function setup(): Promise<void> {
  const password = process.env.E2E_PASSWORD
  if (!password) throw new Error('E2E_PASSWORD is required')
  await initializeFixture()
  await resetFixture()
  await seed21Gam()
  await features({ quickCollect: true, cashDrawer: true, splitMerge: true })
  const passwordHash = await hashPassword(password)
  for (const [index, [name, displayName, role]] of ACCOUNTS.entries()) {
    const id = 21_300 + index
    await databasePool.execute('INSERT INTO users (id, username, display_name, password_hash) VALUES (?, ?, ?, ?)',
      [id, `split_${name}`, displayName, passwordHash])
    await databasePool.execute('INSERT INTO memberships (id, organization_id, user_id) VALUES (?, ?, ?)', [id, VENUE_ID, id])
    await databasePool.execute(
      'INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id) SELECT ?, ?, id, ? FROM roles WHERE code = ?',
      [VENUE_ID, id, VENUE_ID, role])
  }
  const categoryId = await insertMenuCategory(VENUE_ID, 'E2E')
  const menu: Record<string, { variantId: number; priceId: number }> = {}
  // Giá lẻ để thấy phần làm tròn khi tách.
  for (const [code, name, price] of [['beer', 'Bia thử', 45_500], ['cocktail', 'Cocktail thử', 120_300]] as const) {
    const itemId = await insertMenuItem({
      venueId: VENUE_ID, categoryId, code: code.toUpperCase(), name, station: 'BAR', verifiedByUserId: 21_300,
    })
    const variantId = await insertMenuVariant({ venueId: VENUE_ID, itemId, code: 'GLASS', unit: 'GLASS' })
    menu[code] = { variantId, priceId: await insertMenuPrice(VENUE_ID, variantId, price) }
  }
  console.log(`menu=${JSON.stringify(menu)}`)
}

interface BillRow extends RowDataPacket {
  visitId: number | string; status: string; isSplit: number; totalVnd: number | string
  groupId: number | null; visitStatus: string; items: string
}

/** Bill, nhóm thu và lượt ngồi trong database: nguồn đối chiếu độc lập với màn hình. */
async function state(): Promise<void> {
  const [bills] = await databasePool.query<BillRow[]>(
    `SELECT b.id, b.visit_id AS visitId, b.status, b.is_split AS isSplit, b.total_vnd AS totalVnd,
       p.collection_group_id AS groupId, IF(v.ended_at IS NULL, 'SEATED', 'ENDED') AS visitStatus,
       (SELECT GROUP_CONCAT(CONCAT(l.item_name, 'x', l.quantity) ORDER BY l.id) FROM bill_lines l WHERE l.bill_id = b.id) AS items
     FROM bills b JOIN visits v ON v.id = b.visit_id LEFT JOIN bill_payments p ON p.bill_id = b.id AND p.status = 'CAPTURED'
     WHERE b.status <> 'VOIDED' ORDER BY b.id`)
  console.log(`state=${JSON.stringify(bills.map((row) => ({
    visitId: Number(row.visitId), status: row.status, isSplit: Boolean(row.isSplit), totalVnd: Number(row.totalVnd),
    grouped: row.groupId !== null, visitStatus: row.visitStatus, items: row.items,
  })))}`)
}

const commands: Record<string, () => Promise<void>> = {
  setup, state, cleanup: clearFixture, classic: () => features({ quickCollect: false, cashDrawer: true, splitMerge: true }),
}
const command = commands[process.argv[2] ?? '']
if (!command) throw new Error('Expected setup, state, classic or cleanup')
try { await command() } finally { await databasePool.end() }
