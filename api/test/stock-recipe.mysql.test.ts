/** Việc 505, đợt 2 — công thức món và trừ hàng đã bán, qua HTTP thật và MySQL thật. */
import { randomUUID } from 'node:crypto'

import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { createWalkIn } from '../src/modules/bookings/booking.repository.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './support/menu-fixture.js'
import {
  actor, businessDate, clearFixture, initializeFixture, otherVenueId, resetFixture, seedFixtureAccount, signInAtPortal, tableId,
} from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

type Session = Awaited<ReturnType<typeof signInAtPortal>>
interface Catalog {
  salesFrom: string | null; settingsVersion: number
  menu: { variantId: number; recipe: { id: number; lines: { itemId: number; quantity: number }[] } | null; soldQuantity?: number }[]
}
interface Entry {
  type: string; quantity: number; expected?: number; variance?: number; needsReview?: boolean; salesCheck?: string | null
  missingRecipes?: string[]; dishes?: { name: string; made: number; quantity: number }[]
}
interface Detail { salesDeducted: boolean; item: { estimate?: number; salesCheck?: string }; entries: Entry[] }

const gin = {
  name: 'Gin Bombay', category: 'Gin', baseUnit: 'ML', unitName: 'Chai', unitContent: 700, countsTenths: true,
  countCycle: 'SHIFT', minQuantity: null,
}
const codeOf = (response: { body: unknown }) => (response.body as { error?: { code: string } }).error?.code

mysqlDescribe('Công thức món và trừ hàng đã bán (MySQL)', () => {
  let keeper: Session
  let admin: Session
  let visitId: number
  let ginId: number
  let ginTonic: Dish
  let fries: Dish
  let orders = 0
  interface Dish { itemId: number; variantId: number; priceId: number; name: string }

  const base = Date.now() - 10 * 3_600_000
  /** Phút thứ mấy trong ca thử. Mọi mốc được đặt tay để không phụ thuộc máy chạy nhanh hay chậm. */
  const at = (minute: number) => new Date(base + minute * 60_000)

  const send = (session: Session, method: 'post' | 'put', path: string, body: object) =>
    session.agent[method](`/api/v1/inventory${path}`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).set('Idempotency-Key', randomUUID()).send(body)
  const get = async <T>(path: string, session = admin): Promise<T> => {
    const response = await session.agent.get(`/api/v1/inventory${path}`)
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    return response.body as T
  }
  const detail = (session = admin) => get<Detail>(`/items/${ginId}`, session)
  const recipeOf = async (variantId: number) =>
    (await get<Catalog>('/recipes')).menu.find((row) => row.variantId === variantId)!.recipe
  const entry = (variantId: number, recipeId: number | null, ml: number | null, mode = 'NOW') =>
    ({ variantId, recipeId, mode, lines: ml === null ? [] : [{ itemId: ginId, quantity: ml }] })
  const save = (entries: object[], session = admin) => send(session, 'put', '/recipes', { entries })
  const saved = async (...entries: object[]) => {
    const response = await save(entries)
    expect(response.status, JSON.stringify(response.body)).toBe(200)
  }

  const addDish = async (venueId: number, name: string): Promise<Dish> => {
    const categoryId = await insertMenuCategory(venueId, `CT-${name}-${venueId}`)
    const itemId = await insertMenuItem({ venueId, categoryId, code: name, name, verifiedByUserId: actor.userId })
    const variantId = await insertMenuVariant({ venueId, itemId, code: `${name}-1`, unit: 'GLASS' })
    return { itemId, variantId, name, priceId: await insertMenuPrice(venueId, variantId, 100_000) }
  }
  const count = async (minute: number, fullUnits: number, openTenths = 0) => {
    const response = await send(keeper, 'post', '/counts', { lines: [{ itemId: ginId, fullUnits, openTenths }] })
    expect(response.status, JSON.stringify(response.body)).toBe(201)
    await databasePool.execute('UPDATE stock_counts SET counted_at = ? WHERE id = ?', [at(minute), (response.body as { id: number }).id])
  }
  const order = async (minute: number, dish: Dish, quantity: number) => {
    orders += 1
    const [inserted] = await databasePool.execute<ResultSetHeader>(
      `INSERT INTO sales_orders (organization_id, venue_id, visit_id, visit_sequence, business_date, submitted_at,
         ordered_by_user_id, ordered_by_membership_id, line_count, item_count, total_amount_vnd)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [actor.organizationId, actor.venueId, visitId, orders, businessDate, at(minute), actor.userId, actor.membershipId,
        quantity, quantity * 100_000])
    const [line] = await databasePool.execute<ResultSetHeader>(
      `INSERT INTO sales_order_lines (organization_id, venue_id, order_id, line_no, menu_item_id, menu_item_variant_id, price_id,
         price_version, item_code, item_name, variant_display_name, unit_code, preparation_station, unit_price_vnd, quantity)
       VALUES (?, ?, ?, 1, ?, ?, ?, 1, ?, ?, 'Ly', 'GLASS', 'BAR', 100000, ?)`,
      [actor.organizationId, actor.venueId, inserted.insertId, dish.itemId, dish.variantId, dish.priceId, dish.name, dish.name, quantity])
    return { orderId: inserted.insertId, lineId: line.insertId }
  }
  const cancel = async (target: { orderId: number; lineId: number }, quantity: number, waste: number) => {
    await databasePool.execute('UPDATE sales_order_lines SET cancelled_quantity = cancelled_quantity + ? WHERE id = ?', [quantity, target.lineId])
    await databasePool.execute(
      `INSERT INTO sales_order_cancellations (organization_id, venue_id, visit_id, order_id, line_id, line_no, quantity, reason,
         policy, waste_quantity, status, station, ticket_status_at_request, requested_by_user_id, requested_by_membership_id,
         decided_by_user_id, decided_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, 'Thử', ?, ?, 'APPROVED', 'BAR', 'READY', ?, ?, ?, UTC_TIMESTAMP(3))`,
      [actor.organizationId, actor.venueId, visitId, target.orderId, target.lineId, quantity, waste ? 'READY_WASTE' : 'STANDARD', waste,
        actor.userId, actor.membershipId, actor.userId])
  }
  const deductFrom = async (minute: number) => {
    const { settingsVersion } = await get<Catalog>('/recipes')
    const response = await send(admin, 'put', '/sales-deduction', { enabled: true, version: settingsVersion })
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    await databasePool.execute('UPDATE stock_venue_settings SET sales_from = ? WHERE venue_id = ?', [at(minute), actor.venueId])
  }

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    orders = 0
    await seedFixtureAccount(9870, 'integration_keeper', 'WAREHOUSE')
    keeper = await signInAtPortal('integration_keeper', 'warehouse')
    admin = await signInAtPortal('integration_owner', 'admin')
    visitId = (await createWalkIn(actor, { tableIds: [tableId], partySize: 2, businessDate })).visitId
    ginId = ((await send(admin, 'post', '/items', gin)).body as { id: number }).id
    ginTonic = await addDish(actor.venueId, 'GIN-TONIC')
    fries = await addDish(actor.venueId, 'KHOAI')
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  it('mặc định chưa trừ: có công thức và có đơn thì số vẫn như trước, thiếu không bị báo', async () => {
    await saved(entry(ginTonic.variantId, null, 50))
    await count(0, 10)
    await order(10, ginTonic, 28)
    await count(20, 8)
    const { salesDeducted, entries } = await detail()
    expect(salesDeducted).toBe(false)
    expect(entries.map((row) => row.type)).toEqual(['COUNT', 'COUNT'])
    expect(entries[0]).toMatchObject({ expected: 10, variance: -2, needsReview: false, salesCheck: 'OFF' })
  })

  it('28 ly × 50 ml là đúng hai chai: khớp thì yên, thiếu thêm nửa chai thì báo', async () => {
    await saved(entry(ginTonic.variantId, null, 50))
    await deductFrom(0)
    await count(0, 10)
    await order(10, ginTonic, 28)
    await count(20, 8)
    await order(30, ginTonic, 14)
    let view = await detail()
    expect(view).toMatchObject({ salesDeducted: true, item: { estimate: 7, salesCheck: 'FULL' } })
    expect(view.entries.map((row) => row.type)).toEqual(['SALES', 'COUNT', 'SALES', 'COUNT'])
    expect(view.entries[1]).toMatchObject({ expected: 8, variance: 0, needsReview: false, salesCheck: 'FULL' })
    expect(view.entries[2]).toMatchObject({ quantity: -2, dishes: [{ name: 'GIN-TONIC (Ly)', made: 28, quantity: 2 }] })
    await count(40, 6, 5)
    view = await detail()
    expect(view.entries[0]).toMatchObject({ expected: 7, variance: -0.5, needsReview: true })
    expect(await get('/overview')).toMatchObject({ salesDeducted: true, openVariances: 1 })
  })

  it('món hủy trước khi làm không trừ, làm xong rồi mới hủy thì vẫn trừ', async () => {
    await saved(entry(ginTonic.variantId, null, 70))
    await deductFrom(0)
    await count(0, 10)
    await cancel(await order(10, ginTonic, 10), 10, 0)
    await cancel(await order(11, ginTonic, 10), 10, 4)
    expect((await detail()).item.estimate).toBe(9.6)
  })

  it('đổi công thức từ bây giờ giữ nguyên số cũ; sửa công thức ghi sai thì tính lại', async () => {
    await saved(entry(ginTonic.variantId, null, 70))
    await deductFrom(0)
    await count(0, 10)
    await order(10, ginTonic, 10)
    expect((await detail()).item.estimate).toBe(9)
    await saved(entry(ginTonic.variantId, (await recipeOf(ginTonic.variantId))!.id, 35))
    expect((await detail()).item.estimate).toBe(9)
    // Món đã bán trước lần đổi vẫn theo 70 ml; phần bán sau đó theo 35 ml.
    await databasePool.execute('UPDATE stock_recipes SET effective_from = ? WHERE effective_from > ?', [at(15), at(0)])
    await order(20, ginTonic, 10)
    expect((await detail()).item.estimate).toBe(8.5)
    await saved(entry(ginTonic.variantId, (await recipeOf(ginTonic.variantId))!.id, 70, 'CORRECTION'))
    expect((await detail()).item.estimate).toBe(8)
  })

  it('đúng thời điểm giáp ranh: gọi lúc đếm thuộc khoảng trước, gọi lúc đổi công thức theo công thức mới', async () => {
    await saved(entry(ginTonic.variantId, null, 70))
    await saved(entry(ginTonic.variantId, (await recipeOf(ginTonic.variantId))!.id, 35))
    await databasePool.execute('UPDATE stock_recipes SET effective_from = ? WHERE effective_from > ?', [at(30), at(0)])
    await deductFrom(0)
    await count(0, 10)
    await order(0, ginTonic, 10)
    await order(20, ginTonic, 10)
    await count(20, 9)
    await order(30, ginTonic, 10)
    const view = await detail()
    expect(view.item.estimate).toBe(8.5)
    expect(view.entries.find((row) => row.type === 'COUNT')).toMatchObject({ expected: 9, variance: 0 })
  })

  it('món bán chưa có công thức: không kết luận thiếu và nêu tên món; khai "không dùng kho" thì hết', async () => {
    await saved(entry(ginTonic.variantId, null, 50))
    await deductFrom(0)
    await count(0, 10)
    await order(10, fries, 2)
    await count(20, 7)
    let view = await detail()
    expect(view.entries[0]).toMatchObject({ variance: -3, needsReview: false, salesCheck: 'MISSING', missingRecipes: ['KHOAI (Ly)'] })
    await saved(entry(fries.variantId, null, null))
    view = await detail()
    expect(view.entries[0]).toMatchObject({ variance: -3, needsReview: true, salesCheck: 'FULL', missingRecipes: [] })
    expect((await recipeOf(fries.variantId))!.lines).toEqual([])
  })

  it('bật giữa chừng: hàng bán trước mốc không trừ, khoảng chứa mốc không bị báo thiếu', async () => {
    await saved(entry(ginTonic.variantId, null, 70))
    await count(0, 10)
    await order(10, ginTonic, 10)
    await deductFrom(15)
    await order(20, ginTonic, 10)
    expect(await detail()).toMatchObject({ salesDeducted: false, item: { estimate: 9, salesCheck: 'PARTIAL' } })
    await count(30, 8)
    expect((await detail()).entries[0]).toMatchObject({ variance: -1, needsReview: false, salesCheck: 'PARTIAL' })
    expect((await detail()).salesDeducted).toBe(true)
  })

  it('bật hai lần giữ mốc cũ; tắt thì về như trước; máy cũ bị từ chối', async () => {
    await deductFrom(5)
    const before = await get<Catalog>('/recipes')
    expect((await send(admin, 'put', '/sales-deduction', { enabled: true, version: 0 })).status).toBe(200)
    expect((await get<Catalog>('/recipes')).salesFrom).toBe(before.salesFrom)
    expect(codeOf(await send(admin, 'put', '/sales-deduction', { enabled: false, version: 0 }))).toBe('VERSION_CONFLICT')
    const off = await send(admin, 'put', '/sales-deduction', { enabled: false, version: before.settingsVersion })
    expect(off.body).toMatchObject({ salesFrom: null, settingsVersion: before.settingsVersion + 1 })
  })

  it('thủ kho không đọc được công thức, không thấy hàng đã bán, không bật được', async () => {
    await saved(entry(ginTonic.variantId, null, 50))
    await deductFrom(0)
    await count(0, 10)
    await order(10, ginTonic, 28)
    expect((await keeper.agent.get('/api/v1/inventory/recipes')).status).toBe(403)
    expect((await save([entry(ginTonic.variantId, null, 10)], keeper)).status).toBe(403)
    expect((await send(keeper, 'put', '/sales-deduction', { enabled: false, version: 1 })).status).toBe(403)
    const seen = JSON.stringify([await detail(keeper), await get('/items', keeper)])
    for (const secret of ['estimate', 'SALES', 'dishes', 'missingRecipes', 'salesCheck', 'GIN-TONIC']) expect(seen).not.toContain(secret)
  })

  it('người được tích riêng quyền công thức không nhận số đã bán', async () => {
    await order(10, ginTonic, 3)
    expect((await get<Catalog>('/recipes')).menu.find((row) => row.variantId === ginTonic.variantId)!.soldQuantity).toBe(3)
    await databasePool.execute(
      `INSERT INTO user_permission_overrides (organization_id, user_id, permission_id, is_enabled)
       SELECT ?, 9870, id, 1 FROM permissions WHERE code = 'stock.recipe.manage'`, [actor.organizationId])
    const catalog = await get<Catalog>('/recipes', keeper)
    expect(catalog.menu).toHaveLength(2)
    expect(JSON.stringify(catalog)).not.toContain('soldQuantity')
  })

  it('bấm lưu hai lần chỉ có một công thức; hai máy sửa khác nhau thì máy sau bị từ chối', async () => {
    const first = entry(ginTonic.variantId, null, 50)
    const results = await Promise.all([save([first]), save([first])])
    expect(results.map((response) => response.status)).toEqual([200, 200])
    const [rows] = await databasePool.query<RowDataPacket[]>('SELECT id FROM stock_recipes')
    expect(rows).toHaveLength(1)
    expect(codeOf(await save([entry(ginTonic.variantId, null, 40)]))).toBe('VERSION_CONFLICT')
    const [log] = await databasePool.query<RowDataPacket[]>(
      "SELECT changes FROM operation_log WHERE action = 'VENUE_SETTINGS_UPDATED' ORDER BY id DESC LIMIT 1")
    expect(JSON.stringify(log[0]!.changes)).toContain('Gin Bombay 50 ml')
  })

  it('một món sai thì không món nào được lưu; món và hàng của quán khác bị từ chối', async () => {
    const foreign = await addDish(otherVenueId, 'NGOAI')
    expect(codeOf(await save([entry(ginTonic.variantId, null, 50), entry(foreign.variantId, null, 50)]))).toBe('MENU_VARIANT_NOT_FOUND')
    expect(await recipeOf(ginTonic.variantId)).toBeNull()
    expect(codeOf(await save([{ ...entry(ginTonic.variantId, null, null), lines: [{ itemId: ginId + 999, quantity: 1 }] }])))
      .toBe('STOCK_ITEM_UNAVAILABLE')
    for (const quantity of [0, -1, 0.0001, 100_001, '5']) {
      expect(codeOf(await save([{ ...entry(ginTonic.variantId, null, null), lines: [{ itemId: ginId, quantity }] }])))
        .toBe('INVALID_STOCK_QUANTITY')
    }
    expect((await save([{ ...entry(ginTonic.variantId, null, 5), venueId: otherVenueId }])).status).toBe(400)
  })

  it('màn Lệch kho: xếp loại từng lần đếm, giữ hàng đã ẩn, thủ kho không xem được', async () => {
    interface Variances {
      venues: { venueId: number; olderOpen: number }[]
      rows: { lineId: number; variance: number; status: string; isActive: boolean; lastUnitPriceVnd: number | null }[]
    }
    const variances = async (days = 30) => get<Variances>(`/variances?days=${days}`)
    await saved(entry(ginTonic.variantId, null, 70))
    await count(0, 10)
    await count(10, 9)
    await deductFrom(15)
    await count(20, 9)
    await count(30, 8)
    await count(40, 7, 9)
    await count(50, 8, 5)
    await order(55, fries, 1)
    await count(60, 5)
    const { venues, rows: lines } = await variances()
    expect(venues).toMatchObject([{ venueId: actor.venueId, olderOpen: 0 }])
    // Lần đếm khớp sổ và lần đầu kỳ không nằm trong danh sách.
    expect(lines.map((row) => [row.variance, row.status])).toEqual([
      [-1, 'INCONCLUSIVE'], [-1, 'OPEN'], [-0.1, 'SMALL'], [0.6, 'OPEN'], [-3.5, 'INCONCLUSIVE'],
    ])
    expect((await send(admin, 'post', `/count-lines/${lines[1]!.lineId}/review`, { varianceSeen: -1, note: null })).status).toBe(200)
    await databasePool.execute('UPDATE stock_items SET is_active = 0 WHERE id = ?', [ginId])
    expect((await variances()).rows[1]).toMatchObject({ status: 'REVIEWED', isActive: false, lastUnitPriceVnd: null })
    await databasePool.execute('UPDATE stock_counts SET business_date = business_date - INTERVAL 40 DAY')
    expect(await variances()).toMatchObject({ venues: [{ olderOpen: 1 }], rows: [] })
    expect((await variances(90)).rows).toHaveLength(5)
    for (const days of ['0', '367', 'abc', '1.5']) {
      expect((await admin.agent.get(`/api/v1/inventory/variances?days=${days}`)).status).toBe(422)
    }
    expect((await keeper.agent.get('/api/v1/inventory/variances')).status).toBe(403)
  })

  it('hàng đã nằm trong công thức thì không đổi được dung tích', async () => {
    await saved(entry(ginTonic.variantId, null, 50))
    const [rows] = await databasePool.query<RowDataPacket[]>('SELECT code, version FROM stock_items WHERE id = ?', [ginId])
    expect(codeOf(await send(admin, 'put', `/items/${ginId}`,
      { ...gin, unitContent: 750, code: rows[0]!.code as string, version: Number(rows[0]!.version), isActive: true }))).toBe('STOCK_UNIT_IN_USE')
  })
})
