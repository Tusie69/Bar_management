/** Q25, Q54 — khai mức VAT cho hàng trong kho và món bán, qua HTTP thật và MySQL thật. */
import { randomUUID } from 'node:crypto'

import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { insertMenuCategory, insertMenuItem, insertMenuVariant } from './support/menu-fixture.js'
import {
  actor, clearFixture, initializeFixture, otherVenueId, resetFixture, seedFixtureAccount, signInAtPortal,
} from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

type Session = Awaited<ReturnType<typeof signInAtPortal>>
interface Catalog {
  venueVatRateBasisPoints: number; usedByBills: boolean
  items: { id: number; vatRateBasisPoints: number | null; version: number }[]
  menu: {
    variantId: number; itemName: string; stockItemId: number | null; vatRateBasisPoints: number | null
    effectiveVatRateBasisPoints: number; source: string; version: number
  }[]
}

const beer = {
  name: 'Bia Heineken lon', category: 'Bia', baseUnit: 'PIECE', unitName: 'Lon', unitContent: 1, countsTenths: false,
  countCycle: 'WEEK', minQuantity: null,
}
const codeOf = (response: { body: unknown }) => (response.body as { error?: { code: string } }).error?.code

mysqlDescribe('VAT của hàng trong kho và món bán (MySQL)', () => {
  let keeper: Session
  let admin: Session
  let beerVariant: number
  let cocktailVariant: number

  const send = (session: Session, method: 'post' | 'put', path: string, body: object) =>
    session.agent[method](`/api/v1/inventory${path}`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).set('Idempotency-Key', randomUUID()).send(body)
  const catalog = async (session = admin) => {
    const response = await session.agent.get('/api/v1/inventory/vat')
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    return response.body as Catalog
  }
  const save = (entries: object[], session = admin) => send(session, 'put', '/vat', { entries })
  const dish = async (variantId: number) => (await catalog()).menu.find((row) => row.variantId === variantId)!
  const menuEntry = (variantId: number, version: number, stockItemId: number | null, rate: number | null) =>
    ({ type: 'MENU', variantId, version, stockItemId, vatRateBasisPoints: rate })
  const itemEntry = (itemId: number, version: number, rate: number | null) =>
    ({ type: 'ITEM', itemId, version, vatRateBasisPoints: rate })
  const addItem = async (body: object = beer, session = admin) => {
    const response = await send(session, 'post', '/items', body)
    expect(response.status, JSON.stringify(response.body)).toBe(201)
    return (response.body as { id: number }).id
  }
  const rows = async (sql: string, values: (string | number)[] = []) =>
    (await databasePool.query<RowDataPacket[]>(sql, values))[0]
  const addDish = async (venueId: number, name: string, unit: 'BOTTLE' | 'GLASS') => {
    const categoryId = await insertMenuCategory(venueId, `VAT-${name}-${venueId}`)
    const itemId = await insertMenuItem({ venueId, categoryId, code: name, name, verifiedByUserId: actor.userId })
    return insertMenuVariant({ venueId, itemId, code: `${name}-1`, unit })
  }

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await seedFixtureAccount(9850, 'integration_keeper', 'WAREHOUSE')
    keeper = await signInAtPortal('integration_keeper', 'warehouse')
    admin = await signInAtPortal('integration_owner', 'admin')
    beerVariant = await addDish(actor.venueId, 'BIA', 'BOTTLE')
    cocktailVariant = await addDish(actor.venueId, 'NEGRONI', 'GLASS')
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  it('chưa khai gì thì mọi món theo mức chung của quán, và không quán nào bị đổi mức', async () => {
    const before = await rows('SELECT id, vat_rate_basis_points FROM venues ORDER BY id')
    const { menu, venueVatRateBasisPoints: rate, usedByBills } = await catalog()
    expect(usedByBills).toBe(false)
    expect(menu).toHaveLength(2)
    for (const row of menu) expect(row).toMatchObject({ source: 'VENUE', effectiveVatRateBasisPoints: rate, version: 0 })
    const id = await addItem()
    expect((await save([itemEntry(id, 1, 800), menuEntry(beerVariant, 0, id, null)])).status).toBe(200)
    expect(await rows('SELECT id, vat_rate_basis_points FROM venues ORDER BY id')).toEqual(before)
  })

  it('món nối với hàng thì theo mức của hàng; cocktail theo mức khai riêng', async () => {
    const id = await addItem()
    expect((await save([menuEntry(beerVariant, 0, id, null), menuEntry(cocktailVariant, 0, null, 1000)])).status).toBe(200)
    // Đã nối nhưng hàng còn trống mức: vẫn nằm trong danh sách phải điền.
    expect(await dish(beerVariant)).toMatchObject({ source: 'VENUE', stockItemId: id, version: 1 })
    expect(await dish(cocktailVariant)).toMatchObject({ source: 'OWN', effectiveVatRateBasisPoints: 1000 })

    expect((await save([itemEntry(id, 1, 800)])).status).toBe(200)
    expect(await dish(beerVariant)).toMatchObject({ source: 'STOCK_ITEM', effectiveVatRateBasisPoints: 800 })

    expect((await save([menuEntry(beerVariant, 1, null, null)])).status).toBe(200)
    expect(await dish(beerVariant)).toMatchObject({ source: 'VENUE', stockItemId: null, version: 2 })
  })

  it('lưu cả loạt hoặc không dòng nào; bản cũ bị từ chối, bấm lại lần hai không ghi thêm', async () => {
    const id = await addItem()
    const stale = await save([menuEntry(cocktailVariant, 0, null, 800), itemEntry(id, 7, 800)])
    expect([stale.status, codeOf(stale)]).toEqual([409, 'VERSION_CONFLICT'])
    expect((await dish(cocktailVariant)).version).toBe(0)

    const body = [menuEntry(cocktailVariant, 0, null, 800), itemEntry(id, 1, 800)]
    expect((await save(body)).status).toBe(200)
    const logs = () => rows("SELECT id, actor_user_id, changes FROM operation_log WHERE action = 'VENUE_SETTINGS_UPDATED' ORDER BY id")
    const first = await logs()
    expect(first).toHaveLength(1)
    expect(JSON.stringify(first[0]!.changes)).toMatch(/NEGRONI[^]*theo mức chung → 8%[^]*Heineken/)
    expect((await save(body)).status).toBe(200)
    expect(await logs()).toEqual(first)

    const both = await Promise.all([800, 1000].map((rate) => save([menuEntry(beerVariant, 0, null, rate)])))
    expect(both.map((response) => response.status).sort()).toEqual([200, 409])
  })

  it('thủ kho xem được nhưng không khai được; sửa mặt hàng không làm mất mức đã khai', async () => {
    const id = await addItem()
    await save([itemEntry(id, 1, 800)])
    await catalog(keeper)
    expect((await save([itemEntry(id, 2, 1000)], keeper)).status).toBe(403)
    expect(codeOf(await send(keeper, 'post', '/items', { ...beer, name: 'Bia khác', vatRateBasisPoints: 800 }))).toBe('PERMISSION_DENIED')
    const update = { ...beer, code: 'BIA-HEINEKEN-LON', isActive: true }
    // Web bản cũ không gửi trường VAT; web mới của thủ kho gửi lại đúng mức cũ.
    expect((await send(keeper, 'put', `/items/${id}`, { ...update, minQuantity: 5, version: 2 })).status).toBe(200)
    expect((await send(keeper, 'put', `/items/${id}`, { ...update, minQuantity: 6, version: 3, vatRateBasisPoints: 800 })).status).toBe(200)
    expect((await catalog()).items).toMatchObject([{ id, vatRateBasisPoints: 800, version: 4 }])
    const changed = await send(keeper, 'put', `/items/${id}`, { ...update, version: 4, vatRateBasisPoints: null })
    expect([changed.status, codeOf(changed)]).toEqual([403, 'PERMISSION_DENIED'])
    expect((await send(admin, 'put', `/items/${id}`, { ...update, version: 4, vatRateBasisPoints: 1000 })).status).toBe(200)
  })

  it('từ chối mức ngoài khoảng, vừa nối vừa khai riêng, dòng trùng và món hay hàng của quán khác', async () => {
    const id = await addItem()
    for (const rate of [0, 799, 1001, 8.5, '800']) expect((await save([menuEntry(beerVariant, 0, null, rate as number)])).status).toBe(400)
    expect((await save([menuEntry(beerVariant, 0, id, 800)])).status).toBe(400)
    expect((await save([itemEntry(id, 1, 800), itemEntry(id, 1, 1000)])).status).toBe(400)
    expect((await save([])).status).toBe(400)

    const foreignVariant = await addDish(otherVenueId, 'BIA-KHAC', 'BOTTLE')
    await databasePool.execute(
      `INSERT INTO stock_items (organization_id, venue_id, code, name, category, base_unit, unit_name, unit_content, created_by_user_id)
       VALUES (?, ?, 'X', 'Hàng quán khác', 'Bia', 'PIECE', 'Lon', 1, 9802)`, [actor.organizationId, otherVenueId])
    const foreignItem = Number((await rows('SELECT id FROM stock_items WHERE venue_id = ?', [otherVenueId]))[0]!.id)
    expect((await save([menuEntry(foreignVariant, 0, null, 800)])).status).toBe(404)
    expect((await save([itemEntry(foreignItem, 1, 800)])).status).toBe(404)
    expect((await save([menuEntry(beerVariant, 0, foreignItem, null)])).status).toBe(422)
    expect((await catalog()).menu.map((row) => row.variantId)).not.toContain(foreignVariant)
    expect(await rows('SELECT * FROM menu_variant_vat')).toEqual([])
  })
})
