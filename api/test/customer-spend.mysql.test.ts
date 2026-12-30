/**
 * Mã 209 và 603: món đã gọi, tổng chi tiêu và bộ lọc nhóm khách của trang Khách hàng, qua luồng gọi món → bill → thu tiền thật.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { provisionVenue, type VenueData } from '../src/database/provision-venue.js'
import { closeBill } from '../src/modules/bills/bill.repository.js'
import { capturePayment } from '../src/modules/bills/payment.repository.js'
import { createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { createWaiterOrder } from '../src/modules/orders/order.repository.js'
import { createSocialGroup, setSocialEnabled } from '../src/modules/social/social.repository.js'
import { getCustomerProfile, searchCustomers } from '../src/modules/visits/customer-directory.repository.js'
import type { GuestMix } from '../src/modules/visits/guest-mix.js'
import { mergeVisitTables } from '../src/modules/visits/visit.repository.js'
import { businessDate, clearFixture, initializeFixture, login, resetFixture, seedFixtureAccount, signInAtPortal } from './support/integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './support/menu-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && process.env.DB_NAME === 'gam21_platform_it_test'
  ? describe
  : describe.skip

const RUSSIAN: GuestMix = { local: 0, russian: 2, european: 0, asian: 0, foreignUnknown: 0 }
const LOCAL: GuestMix = { ...RUSSIAN, local: 2, russian: 0 }
const withSpend = { includeSpend: true }

function venueActor(id: 11 | 12) {
  return { organizationId: id, venueId: id, userId: 9801, membershipId: 9800 + id * 10, portal: 'admin' as const }
}
const mid9 = venueActor(11)
const blank = venueActor(12)
type Actor = typeof mid9

const menus = new Map<number, { variantId: number; priceId: number }[]>()

async function setUpVenue(actor: Actor) {
  const connection = await databasePool.getConnection()
  try {
    const file = new URL(`../database/venues/venue-${actor.venueId}.json`, import.meta.url)
    await provisionVenue(connection, JSON.parse(readFileSync(file, 'utf8')) as VenueData)
  } finally { connection.release() }
  await databasePool.execute('UPDATE venues SET vat_rate_basis_points = 1000 WHERE id = ?', [actor.venueId])
  await databasePool.execute('INSERT INTO memberships (id, organization_id, user_id) VALUES (?, ?, ?)',
    [actor.membershipId, actor.organizationId, actor.userId])
  await databasePool.execute(
    "INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id) SELECT ?, ?, id, ? FROM roles WHERE code = 'OWNER'",
    [actor.organizationId, actor.membershipId, actor.venueId])
  const categoryId = await insertMenuCategory(actor.venueId, 'THU')
  const menu = []
  for (const [name, amount] of [['Gin Tonic', 100_000], ['Hạt điều', 50_000]] as const) {
    const itemId = await insertMenuItem({ venueId: actor.venueId, categoryId, code: `MON_${amount}`, name, verifiedByUserId: actor.userId })
    const variantId = await insertMenuVariant({ venueId: actor.venueId, itemId, code: 'GLASS', unit: 'GLASS' })
    menu.push({ variantId, priceId: await insertMenuPrice(actor.venueId, variantId, amount) })
  }
  menus.set(actor.venueId, menu)
}

async function tables(actor: Actor): Promise<number[]> {
  const [rows] = await databasePool.execute<(RowDataPacket & { id: number })[]>(
    "SELECT id FROM dining_tables WHERE venue_id = ? AND kind = 'TABLE' AND status = 'ACTIVE' AND capacity >= 2 ORDER BY id LIMIT 4",
    [actor.venueId])
  return rows.map((row) => Number(row.id))
}

async function seat(actor: Actor, table: number, guestName: string, guestMix: GuestMix | null, phoneNumber = '0901234678') {
  const { visitId } = await createWalkIn(actor, {
    tableIds: [(await tables(actor))[table]!], partySize: 2, businessDate, guestName, phoneNumber, ...(guestMix ? { guestMix } : {}),
  })
  return visitId
}

/** Gọi `quantities[i]` phần của món thứ i. */
async function order(actor: Actor, visitId: number, quantities: number[]) {
  const menu = menus.get(actor.venueId)!
  return createWaiterOrder(actor, {
    visitId, idempotencyKey: randomUUID(),
    lines: quantities.flatMap((quantity, index) => quantity ? [{ ...menu[index]!, priceVersion: 1, quantity }] : []),
  })
}

const bill = (actor: Actor, visitId: number) => closeBill(actor, { visitId, idempotencyKey: randomUUID() })
async function pay(actor: Actor, visitId: number) {
  const { id, totalVnd } = await bill(actor, visitId)
  await capturePayment(actor, { billId: id, method: 'CASH', tenderedAmountVnd: totalVnd, idempotencyKey: randomUUID() })
  return totalVnd
}
const only = async (actor: Actor) => {
  const list = await searchCustomers(actor, '', withSpend)
  expect(list).toHaveLength(1)
  return list[0]!
}

mysqlDescribe('Chi tiêu và món đã gọi của khách', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => { await resetFixture(); await setUpVenue(mid9); await setUpVenue(blank) })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('cộng tiền đã thu của nhiều lượt, gồm VAT; bill chưa thu không tính', async () => {
    const first = await seat(mid9, 0, 'Ivan', RUSSIAN)
    await order(mid9, first, [2, 0])
    await order(mid9, first, [0, 1])
    expect(await pay(mid9, first)).toBe(275_000)
    const second = await seat(mid9, 0, 'Ivan', RUSSIAN)
    await order(mid9, second, [1, 0])
    await pay(mid9, second)
    const unpaid = await seat(mid9, 0, 'Ivan', RUSSIAN)
    await order(mid9, unpaid, [5, 0])
    await bill(mid9, unpaid)

    const customer = await only(mid9)
    expect(customer).toMatchObject({ visitCount: 3, totalSpentVnd: 385_000 })
    // Trung bình chia cho hai lượt đã thu tiền, không kéo xuống bởi lượt đang ngồi.
    expect(await getCustomerProfile(mid9, customer.id, withSpend))
      .toMatchObject({ totalSpentVnd: 385_000, paidVisitCount: 2, averageSpentVnd: 192_500 })
  })

  it('trừ tiền đã hoàn từng món', async () => {
    const visitId = await seat(mid9, 0, 'Ivan', RUSSIAN)
    await order(mid9, visitId, [2, 1])
    await pay(mid9, visitId)
    await databasePool.execute(
      `INSERT INTO bill_refunds (organization_id, venue_id, bill_id, payment_id, business_date, method, amount_vnd, subtotal_vnd, vat_vnd,
         rounding_vnd, reason, refunded_by_user_id, idempotency_key)
       SELECT organization_id, venue_id, bill_id, id, business_date, 'CASH', 110000, 100000, 10000, 0, 'Khách trả món', ?, 'hoan-1'
         FROM bill_payments WHERE venue_id = ?`, [mid9.userId, mid9.venueId])
    expect(await only(mid9)).toMatchObject({ visitCount: 1, totalSpentVnd: 165_000 })
  })

  it('bàn ghép và hai bill trong một lượt không cộng trùng', async () => {
    const visitId = await seat(mid9, 0, 'Ivan', RUSSIAN)
    const ids = await tables(mid9)
    await mergeVisitTables(mid9, { visitId, expectedVersion: 1, tableIds: [ids[0]!, ids[1]!] })
    await order(mid9, visitId, [1, 0])
    const early = await bill(mid9, visitId)
    await order(mid9, visitId, [0, 2])
    const late = await bill(mid9, visitId)
    for (const { id, totalVnd } of [early, late]) {
      await capturePayment(mid9, { billId: id, method: 'CASH', tenderedAmountVnd: totalVnd, idempotencyKey: randomUUID() })
    }
    const { id } = await only(mid9)
    const profile = await getCustomerProfile(mid9, id, withSpend)
    expect(profile).toMatchObject({ visitCount: 1, totalSpentVnd: 220_000, paidVisitCount: 1, averageSpentVnd: 220_000 })
    expect(profile.visits[0]!.orderedItems).toEqual([
      { name: 'Gin Tonic', variantName: 'Ly', quantity: 1 }, { name: 'Hạt điều', variantName: 'Ly', quantity: 2 },
    ])
  })

  it('hai nhóm Khách đứng chung bàn ảo: tiền và món của ai về hồ sơ người đó', async () => {
    await setSocialEnabled(mid9, true)
    const group = (guestName: string, phoneNumber: string) =>
      createSocialGroup(mid9, { guestName, phoneNumber, partySize: 2, guestMix: RUSSIAN, businessDate })
    const { visitId: a } = await group('Nhóm A', '0901234678')
    const { visitId: b } = await group('Nhóm B', '0901234679')
    await order(mid9, a, [1, 0])
    await order(mid9, b, [0, 1])
    await pay(mid9, a)
    await pay(mid9, b)
    const list = await searchCustomers(mid9, '', withSpend)
    expect(Object.fromEntries(list.map((row) => [row.displayName, row.totalSpentVnd]))).toEqual({ 'Nhóm A': 110_000, 'Nhóm B': 55_000 })
    const profile = await getCustomerProfile(mid9, list.find((row) => row.displayName === 'Nhóm B')!.id, withSpend)
    expect(profile.visits.map((visit) => visit.orderedItems)).toEqual([[{ name: 'Hạt điều', variantName: 'Ly', quantity: 1 }]])
  })

  it('món theo từng lượt: gộp lần gọi lại, bỏ phần đã huỷ', async () => {
    const visitId = await seat(mid9, 0, 'Ivan', RUSSIAN)
    const { orderId } = await order(mid9, visitId, [3, 1])
    await order(mid9, visitId, [1, 0])
    await databasePool.execute(
      'UPDATE sales_order_lines SET cancelled_quantity = IF(unit_price_vnd = 100000, 1, quantity) WHERE order_id = ?', [orderId])
    const { id } = await only(mid9)
    const { visits } = await getCustomerProfile(mid9, id)
    expect(visits[0]!.orderedItems).toEqual([{ name: 'Gin Tonic', variantName: 'Ly', quantity: 3 }])
  })

  it('khách chưa có bill đã thu thì là null, không phải 0', async () => {
    await seat(mid9, 0, 'Ivan', RUSSIAN)
    const customer = await only(mid9)
    expect(customer.totalSpentVnd).toBeNull()
    expect(await getCustomerProfile(mid9, customer.id, withSpend))
      .toMatchObject({ totalSpentVnd: null, averageSpentVnd: null, paidVisitCount: 0 })
  })

  it('lọc khách Nga của MID9 kèm chi tiêu; không lẫn quán khác, không gán nhóm cho hồ sơ cũ', async () => {
    const russian = await seat(mid9, 0, 'Ivan', RUSSIAN, '0901234671')
    await order(mid9, russian, [1, 0])
    await pay(mid9, russian)
    await seat(mid9, 1, 'Chị Lan', LOCAL, '0901234672')
    await seat(mid9, 2, 'Hồ sơ cũ', null, '0901234673')
    // Cùng số điện thoại ở Blank là hồ sơ khác, tiền khác.
    const foreign = await seat(blank, 0, 'Ivan Blank', RUSSIAN, '0901234671')
    await order(blank, foreign, [3, 0])
    await pay(blank, foreign)

    const pick = async (actor: Actor, guestGroup: 'local' | 'russian' | 'european' | 'asian') =>
      (await searchCustomers(actor, '', { ...withSpend, guestGroup })).map((row) => [row.displayName, row.totalSpentVnd])
    expect(await pick(mid9, 'russian')).toEqual([['Ivan', 110_000]])
    expect(await pick(mid9, 'local')).toEqual([['Chị Lan', null]])
    expect(await pick(mid9, 'european')).toEqual([])
    expect(await pick(mid9, 'asian')).toEqual([])
    expect(await pick(blank, 'russian')).toEqual([['Ivan Blank', 330_000]])
    expect(await searchCustomers(mid9, '')).toHaveLength(3)
  })

  it('API chỉ trả tiền cho người có quyền xem báo cáo, và từ chối nhóm khách lạ', async () => {
    await seedFixtureAccount(9870, 'thu_ngan_chi_tieu', 'CASHIER')
    const reception = await login()
    const owner = await login('integration_owner')
    const cashier = await signInAtPortal('thu_ngan_chi_tieu', 'cashier')
    const { visitId } = await createWalkIn({ organizationId: 1, venueId: 1, userId: 9801, membershipId: 9801 }, {
      tableIds: [9801], partySize: 2, businessDate, guestName: 'An', phoneNumber: '0900000013',
    })
    expect(visitId).toBeGreaterThan(0)
    const list = async (session: typeof owner) => (await session.agent.get('/api/v1/customers').expect(200)).body as { id: number }[]
    const [seen] = await list(owner)
    expect(seen).toHaveProperty('totalSpentVnd', null)
    for (const session of [reception, cashier]) {
      expect((await list(session))[0]).not.toHaveProperty('totalSpentVnd')
      const profile = await session.agent.get(`/api/v1/customers/${seen!.id}`).expect(200)
      expect(profile.body).not.toHaveProperty('totalSpentVnd')
    }
    await owner.agent.get('/api/v1/customers?guestGroup=russian').expect(200)
    await owner.agent.get('/api/v1/customers?guestGroup=foreignUnknown').expect(422)
    await owner.agent.get('/api/v1/customers?guestGroup=x').expect(422)
  })
})
