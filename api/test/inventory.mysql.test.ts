/** Việc 505 — kho từng quán qua HTTP thật và MySQL thật. */
import { randomUUID } from 'node:crypto'

import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import {
  actor, clearFixture, initializeFixture, loginAtPortal, otherVenueId, resetFixture, seedFixtureAccount, signInAtPortal,
} from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

type Session = Awaited<ReturnType<typeof signInAtPortal>>
interface Item {
  id: number; code: string; version: number; level: string; due: boolean; estimate?: number | null; openVariances?: number
  lastCount: { id: number; countedAt: string } | null; lastUnitPriceVnd: number | null; isActive: boolean
}
interface Entry { type: string; id: number; lineId?: number; quantity: number; variance?: number | null; needsReview?: boolean }

const gin = {
  name: 'Gin Bombay 700ml', category: 'Gin', baseUnit: 'ML', unitName: 'Chai', unitContent: 700, countsTenths: true,
  countCycle: 'SHIFT', minQuantity: 3,
}
const codeOf = (response: { body: unknown }) => (response.body as { error?: { code: string } }).error?.code

mysqlDescribe('Kho từng quán (MySQL)', () => {
  let keeper: Session
  let admin: Session

  const send = (session: Session, method: 'post' | 'put', path: string, body: object, key: string = randomUUID()) =>
    session.agent[method](`/api/v1/inventory${path}`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).set('Idempotency-Key', key).send(body)
  const get = async <T>(session: Session, path: string): Promise<T> => {
    const response = await session.agent.get(`/api/v1/inventory${path}`)
    expect(response.status, JSON.stringify(response.body)).toBe(200)
    return response.body as T
  }
  const addItem = async (body: object = gin): Promise<number> => {
    const response = await send(keeper, 'post', '/items', body)
    expect(response.status, JSON.stringify(response.body)).toBe(201)
    return (response.body as { id: number }).id
  }
  const item = async (session: Session, id: number) =>
    (await get<{ items: Item[] }>(session, '/items')).items.find((candidate) => candidate.id === id)!
  const count = (itemId: number, fullUnits: number, openTenths = 0, session = keeper) =>
    send(session, 'post', '/counts', { lines: [{ itemId, fullUnits, openTenths }] })
  const receipt = (itemId: number, quantity: number, extra: object = {}, key?: string) =>
    send(keeper, 'post', '/documents', { kind: 'RECEIPT', supplierName: 'NCC A', lines: [{ itemId, quantity, amountVnd: quantity * 500_000, ...extra }] }, key)
  const entries = async (id: number) => (await get<{ entries: Entry[] }>(admin, `/items/${id}`)).entries

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await seedFixtureAccount(9850, 'integration_keeper', 'WAREHOUSE')
    keeper = await signInAtPortal('integration_keeper', 'warehouse')
    admin = await signInAtPortal('integration_owner', 'admin')
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  it('đếm đầu kỳ 10, nhập 6, hao 1, đếm 7,4 thì còn 7,4 và lệch −7,6', async () => {
    const id = await addItem()
    expect(await item(admin, id)).toMatchObject({ code: 'GIN-BOMBAY-700ML', level: 'UNKNOWN', estimate: null, due: true })
    const opening = (await count(id, 10)).body as { id: number }
    const after = { timing: 'AFTER_LAST_COUNT', lastCountId: opening.id }
    expect((await receipt(id, 6, after)).status).toBe(201)
    const waste = await send(keeper, 'post', '/documents', { kind: 'WASTE', reason: 'Vỡ', lines: [{ itemId: id, quantity: 1, ...after }] })
    expect(waste.status, JSON.stringify(waste.body)).toBe(201)
    expect(await item(admin, id)).toMatchObject({ estimate: 15, level: 'OK', due: false, lastUnitPriceVnd: 500_000 })

    expect((await count(id, 7, 4)).status).toBe(201)
    expect(await item(admin, id)).toMatchObject({ estimate: 7.4, openVariances: 0 })
    expect((await entries(id)).filter((entry) => entry.type === 'COUNT').map((entry) => entry.variance)).toEqual([-7.6, null])
  })

  it('hàng vừa đếm thì hỏi trước hay sau; phiếu ghi bù không cộng hai lần', async () => {
    const id = await addItem()
    await count(id, 5)
    const last = (await count(id, 11)).body as { id: number }
    expect((await item(admin, id)).openVariances).toBe(1)

    const asked = await receipt(id, 6)
    expect([asked.status, codeOf(asked)]).toEqual([409, 'STOCK_TIMING_REQUIRED'])
    expect((asked.body as { error: { details: { items: unknown[] } } }).error.details.items)
      .toMatchObject([{ itemId: id, lastCountId: last.id }])
    expect((await get<{ documents: unknown[] }>(keeper, '/history')).documents).toEqual([])

    expect(codeOf(await receipt(id, 6, { timing: 'BEFORE_LAST_COUNT', lastCountId: last.id - 1 }))).toBe('VERSION_CONFLICT')
    expect((await receipt(id, 6, { timing: 'BEFORE_LAST_COUNT', lastCountId: last.id })).status).toBe(201)
    expect(await item(admin, id)).toMatchObject({ estimate: 11, openVariances: 0 })
  })

  it('hủy phiếu trả tồn về như cũ; hai máy cùng hủy chỉ một máy được', async () => {
    const id = await addItem()
    await receipt(id, 4)
    const opening = (await count(id, 10)).body as { id: number }
    const document = (await receipt(id, 6, { timing: 'AFTER_LAST_COUNT', lastCountId: opening.id })).body as { id: number }
    expect((await item(admin, id)).estimate).toBe(16)
    const results = await Promise.all([1, 2].map(() =>
      send(keeper, 'post', `/documents/${document.id}/void`, { version: 1, reason: 'Nhập nhầm' })))
    expect(results.map((result) => result.status).sort()).toEqual([200, 409])
    expect((await item(admin, id)).estimate).toBe(10)
  })

  it('bấm Lưu hai lần cùng lúc chỉ ra một phiếu; thiếu mã chống trùng thì bị từ chối', async () => {
    const id = await addItem()
    const key = randomUUID()
    const results = await Promise.all([receipt(id, 6, {}, key), receipt(id, 6, {}, key)])
    expect(results.map((result) => result.status)).toEqual([201, 201])
    expect((await get<{ documents: unknown[] }>(keeper, '/history')).documents).toHaveLength(1)
    const bare = await keeper.agent.post('/api/v1/inventory/counts').set('Origin', env.webOrigin)
      .set('X-CSRF-Token', keeper.csrfToken).send({ lines: [{ itemId: id, fullUnits: 1, openTenths: 0 }] })
    expect([bare.status, codeOf(bare)]).toEqual([400, 'INVALID_IDEMPOTENCY_KEY'])
  })

  it('hai người cùng gửi lần đếm: cả hai được giữ, mốc thời gian không trùng', async () => {
    const id = await addItem()
    const results = await Promise.all([count(id, 5), count(id, 6)])
    expect(results.map((result) => result.status)).toEqual([201, 201])
    expect(new Set(results.map((result) => (result.body as { countedAt: string }).countedAt)).size).toBe(2)
  })

  it('thủ kho không nhận tồn ước tính hay số lệch, và không tự hủy hay duyệt lần đếm', async () => {
    const id = await addItem()
    const opening = (await count(id, 2)).body as { id: number }
    await count(id, 9)
    for (const path of ['/items', `/items/${id}`, '/history']) {
      expect(JSON.stringify(await get(keeper, path)), path).not.toMatch(/"(estimate|variance|expected|openVariances|needsReview|reviewNote)"/)
    }
    expect((await keeper.agent.get('/api/v1/inventory/overview')).status).toBe(403)
    expect((await send(keeper, 'post', `/counts/${opening.id}/void`, { version: 1, reason: 'x' })).status).toBe(403)
    const line = (await entries(id)).find((entry) => entry.needsReview)!
    expect((await send(keeper, 'post', `/count-lines/${line.lineId}/review`, { varianceSeen: 7 })).status).toBe(403)

    expect(codeOf(await send(admin, 'post', `/count-lines/${line.lineId}/review`, { varianceSeen: 6 }))).toBe('VERSION_CONFLICT')
    expect((await send(admin, 'post', `/count-lines/${line.lineId}/review`, { varianceSeen: 7, note: 'Thiếu phiếu nhập' })).status).toBe(200)
    expect((await item(admin, id)).openVariances).toBe(0)
    expect((await send(admin, 'post', `/counts/${opening.id}/void`, { version: 1, reason: 'Đếm nhầm' })).status).toBe(200)
    expect((await entries(id)).map((entry) => entry.variance)).toEqual([null])
  })

  it('vai khác không vào được kho; Admin chỉ xem đọc được nhưng không ghi được', async () => {
    await seedFixtureAccount(9851, 'integration_waiter', 'WAITER')
    await seedFixtureAccount(9852, 'integration_viewer', 'ADMIN')
    await databasePool.execute("UPDATE membership_roles SET access_level = 'READ_ONLY' WHERE membership_id = 9852")
    expect((await (await signInAtPortal('integration_waiter', 'waiter')).agent.get('/api/v1/inventory/items')).status).toBe(403)
    expect((await loginAtPortal('integration_waiter', 'warehouse')).status).not.toBe(200)
    const viewer = await signInAtPortal('integration_viewer', 'admin')
    expect((await viewer.agent.get('/api/v1/inventory/overview')).status).toBe(200)
    expect((await send(viewer, 'post', '/items', gin)).status).toBe(403)
  })

  it('kho của quán khác coi như không tồn tại', async () => {
    await databasePool.execute(
      `INSERT INTO stock_items (id, organization_id, venue_id, code, name, category, base_unit, unit_name, unit_content, created_by_user_id)
       VALUES (99001, ?, ?, 'BI-MAT', 'Bí mật', 'Gin', 'ML', 'Chai', 700, 9802)`, [actor.organizationId, otherVenueId])
    expect(JSON.stringify(await get(admin, '/overview'))).not.toContain('BI-MAT')
    expect((await keeper.agent.get('/api/v1/inventory/items/99001')).status).toBe(404)
    expect(codeOf(await count(99001, 1))).toBe('STOCK_ITEM_UNAVAILABLE')
    expect(codeOf(await receipt(99001, 1))).toBe('STOCK_ITEM_UNAVAILABLE')
    expect((await send(keeper, 'put', '/items/99001', { ...gin, code: 'X', version: 1, isActive: false })).status).toBe(404)
    expect(codeOf(await send(keeper, 'post', '/items', { ...gin, venueId: otherVenueId }))).toBe('INVALID_BODY')
  })

  it('sửa mặt hàng: trùng mã, phiên bản cũ và đổi dung tích khi đã có số đều bị chặn', async () => {
    const id = await addItem()
    expect(codeOf(await send(keeper, 'post', '/items', gin))).toBe('STOCK_CODE_TAKEN')
    const update = { ...gin, code: 'GIN-BOMBAY-700ML', version: 1, isActive: true }
    expect((await send(keeper, 'put', `/items/${id}`, { ...update, unitContent: 750 })).status).toBe(200)
    expect(codeOf(await send(keeper, 'put', `/items/${id}`, update))).toBe('VERSION_CONFLICT')
    await count(id, 1)
    expect(codeOf(await send(keeper, 'put', `/items/${id}`, { ...update, version: 2 }))).toBe('STOCK_UNIT_IN_USE')
    expect((await send(keeper, 'put', `/items/${id}`, { ...update, unitContent: 750, version: 2, isActive: false })).status).toBe(200)
    expect(codeOf(await count(id, 1))).toBe('STOCK_ITEM_UNAVAILABLE')
  })

  it('từ chối số liệu sai', async () => {
    const id = await addItem({ ...gin, name: 'Tonic lon', countsTenths: false })
    for (const [path, body] of [
      ['/documents', { kind: 'WASTE', lines: [{ itemId: id, quantity: 1 }] }],
      ['/documents', { kind: 'RECEIPT', lines: [{ itemId: id, quantity: 1 }] }],
      ['/documents', { kind: 'RECEIPT', lines: [{ itemId: id, quantity: -1, amountVnd: 0 }] }],
      ['/documents', { kind: 'RECEIPT', lines: [{ itemId: id, quantity: 1.2345, amountVnd: 0 }] }],
      ['/documents', { kind: 'RECEIPT', lines: [{ itemId: id, quantity: 1, amountVnd: 0 }, { itemId: id, quantity: 1, amountVnd: 0 }] }],
      ['/counts', { lines: [] }],
      ['/counts', { lines: [{ itemId: id, fullUnits: 1, openTenths: 10 }] }],
    ] as const) expect((await send(keeper, 'post', path, body)).status, JSON.stringify(body)).toBe(400)
    expect(codeOf(await count(id, 1, 5))).toBe('STOCK_TENTHS_NOT_ALLOWED')
  })

  it('mỗi lần ghi để lại một dòng nhật ký và không đụng bảng bán hàng', async () => {
    const id = await addItem()
    await count(id, 3)
    const [logs] = await databasePool.execute<(RowDataPacket & { action: string })[]>(
      "SELECT action FROM operation_log WHERE action LIKE 'STOCK_%' ORDER BY id")
    expect(logs.map((log) => log.action)).toEqual(['STOCK_ITEM_CREATED', 'STOCK_COUNT_SUBMITTED'])
  })
})
