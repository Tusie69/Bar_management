/** Mã 406 — nhập file D07 qua HTTP thật và MySQL thật. File thử dùng số liệu bịa. */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { importD07, previewImport } from '../src/modules/ipos/ipos-import.repository.js'
import { nightOf } from '../src/modules/ipos/d07.js'
import {
  actor, clearFixture, initializeFixture, otherVenueId, resetFixture, seedFixtureAccount, signInAtPortal,
} from './support/integration-fixture.js'
import { buildD07, SECRETS, type FakeBill } from './support/ipos-file.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '') ? describe : describe.skip

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const NIGHT = '2026-10-24'
const period = { from: NIGHT, to: NIGHT }
const query = `from=${NIGHT}&to=${NIGHT}`
const bill = (over: Partial<FakeBill> = {}): FakeBill => ({
  code: 'MA1', number: '1', out: `${NIGHT}T23:15:00`, table: 'A01 - KHU A', method: 'Tiền mặt', gross: 200_000, fee: 20_000, ...over,
})
const home = [bill(), bill({ code: 'MA2', number: '2', out: '2026-10-25T01:10:00', method: 'TRANSFER' })]
const foreign = [bill({ code: 'KIA1', number: '1', gross: 777_000 })]
const file = (bills: FakeBill[] = home, kind: 'SHORT' | 'LONG' = 'SHORT', range = period) => buildD07(kind, [
  { id: '900001', name: 'QUÁN NHÀ', bills }, { id: '900002', name: 'QUÁN KIA', bills: foreign },
], range)

type Session = Awaited<ReturnType<typeof signInAtPortal>>
const accountant = { ...actor, userId: 9860, membershipId: 9860 }
const codeOf = (response: { body: unknown }) => (response.body as { error?: { code: string } }).error?.code

mysqlDescribe('nhập file iPOS (MySQL)', () => {
  let session: Session

  const send = (path: string, bytes: Buffer, by = session, csrf = by.csrfToken) => by.agent.post(`/api/v1/accounting/ipos${path}`)
    .set('Origin', env.webOrigin).set('x-csrf-token', csrf).set('Content-Type', XLSX)
    .set('X-File-Name', encodeURIComponent('bảng kê.xlsx')).send(bytes)
  const get = (path: string, by = session) => by.agent.get(`/api/v1/accounting/ipos${path}`)
  interface Saved extends RowDataPacket { venue_id: string; code: string; table_name: string; gross_vnd: string; removed_at: Date | null }
  const snapshot = async () => (await databasePool.query<Saved[]>('SELECT * FROM ipos_bills ORDER BY venue_id, code'))[0]
  const count = async (table: string) =>
    Number((await databasePool.query<RowDataPacket[]>(`SELECT COUNT(*) AS n FROM ${table}`))[0][0]!.n)
  const load = async (bytes: Buffer, range = period, name = 'x.xlsx') => {
    const { sha256 } = await previewImport(accountant, bytes, name, range)
    return importD07(accountant, bytes, name, range, sha256)
  }

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await seedFixtureAccount(9860, 'integration_accountant', 'ACCOUNTANT')
    for (const [venueId, storeId] of [[actor.venueId, '900001'], [otherVenueId, '900002']] as const) {
      await databasePool.execute("INSERT INTO venue_settings (organization_id, venue_id, `key`, `value`) VALUES (?, ?, 'ipos', ?)",
        [actor.organizationId, venueId, JSON.stringify({ storeId, prefixes: {}, codes: {} })])
    }
    session = await signInAtPortal('integration_accountant', 'accountant')
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  it('lúc nhập chỉ dùng một kết nối, nên nhiều người nhập cùng lúc không treo API', async () => {
    const { sha256 } = await previewImport(accountant, file(), 'x.xlsx', period)
    const extra = [vi.spyOn(databasePool, 'query'), vi.spyOn(databasePool, 'execute')]
    try {
      await importD07(accountant, file(), 'x.xlsx', period, sha256)
      for (const spy of extra) expect(spy).not.toHaveBeenCalled()
    } finally {
      for (const spy of extra) spy.mockRestore()
    }
  })

  it('xem trước không ghi gì; nhập xong lưu đúng bill; nhập lại cùng file thì không đổi', async () => {
    const preview = await send('/preview', file())
    expect(preview.status, JSON.stringify(preview.body)).toBe(200)
    expect(preview.body).toMatchObject({
      period: { ...period, source: 'TITLE' }, bills: 2, totalVnd: 440_000, added: 2, changed: 0, unchanged: 0, removed: 0,
      skippedNight: null, unknownMethods: [], unknownTables: [],
    })
    expect(await count('ipos_bills')).toBe(0)
    const { sha256 } = preview.body as { sha256: string }
    const saved = await send(`/imports?${query}&sha256=${sha256}`, file())
    expect(saved.status, JSON.stringify(saved.body)).toBe(201)
    expect(await snapshot()).toEqual([
      expect.objectContaining({ code: 'MA1', table_name: 'A01', method: 'CASH', closed_at: new Date('2026-10-24T16:15:00Z'), removed_at: null }),
      expect.objectContaining({ code: 'MA2', method: 'BANK_TRANSFER', night: new Date('2026-10-24T00:00:00Z') }),
    ])
    const before = await snapshot()
    const again = await send(`/imports?${query}&sha256=${sha256}`, file())
    expect(again.body).toMatchObject({ importId: null, preview: { unchanged: 2, added: 0 } })
    expect(await snapshot()).toEqual(before)
    expect(await count('ipos_imports')).toBe(1)
    const list = (await get('/imports')).body as { imports: unknown[] }
    expect(list.imports).toEqual([expect.objectContaining({ ...period, bills: 2, importedBy: 'integration_accountant', undoneAt: null, canUndo: true })])
  })

  it('hai lần bấm Nhập cùng lúc chỉ tạo một lần nhập', async () => {
    const results = await Promise.all([load(file()), load(file())])
    expect(results.filter((result) => result.importId !== null)).toHaveLength(1)
    expect(await count('ipos_imports')).toBe(1)
    expect(await count('ipos_bills')).toBe(2)
  })

  it('file một ngày rồi file nhiều ngày phủ cùng đêm: không bill nào bị coi là đổi', async () => {
    await load(file())
    const range = { from: '2026-10-23', to: '2026-10-25' }
    const long = await load(file([...home, bill({ code: 'MA3', number: '3', out: '2026-10-25T22:00:00' })], 'LONG'), range, 'd07-23-10-2026-to-25-10-2026.xlsx')
    expect(long.preview).toMatchObject({ added: 1, changed: 0, unchanged: 2, removed: 0 })
    expect(long.importId).not.toBeNull()
  })

  it('sửa một bill, bỏ một bill, rồi gỡ thì trở về đúng như trước', async () => {
    const first = await load(file())
    const before = await snapshot()
    const second = await load(file([bill({ gross: 300_000 })]))
    expect(second.preview).toMatchObject({ added: 0, changed: 1, unchanged: 0, removed: 1 })
    expect((await snapshot()).map((row) => [row.code, Number(row.gross_vnd), row.removed_at !== null])).toEqual([['MA1', 300_000, false], ['MA2', 200_000, true]])

    const undo = (id: number | null) => send(`/imports/${id}/undo`, Buffer.alloc(0))
    expect(codeOf(await undo(first.importId))).toBe('IPOS_NOT_LATEST')
    expect((await undo(second.importId)).status).toBe(204)
    expect(await snapshot()).toEqual(before)
    expect(codeOf(await undo(second.importId))).toBe('IPOS_NOT_LATEST')
    expect((await undo(first.importId)).status).toBe(204)
    expect(await snapshot()).toEqual([])
  })

  it('bill vắng rồi có lại thì được tính lại', async () => {
    await load(file())
    await load(file([home[0]!]))
    const back = await load(file())
    expect(back.preview).toMatchObject({ changed: 1, unchanged: 1 })
    expect((await snapshot()).every((row) => row.removed_at === null)).toBe(true)
  })

  it('hai quán cùng tải một file: mỗi bên chỉ có bill của mình ở mọi nơi', async () => {
    const other = { ...actor, venueId: otherVenueId, userId: 9802, membershipId: 9802 }
    const mine = await load(file())
    const theirs = await previewImport(other, file(), 'x.xlsx', period)
    await importD07(other, file(), 'x.xlsx', period, theirs.sha256)
    expect(theirs).toMatchObject({ bills: 1, totalVnd: 797_000 })
    expect(JSON.stringify(mine)).not.toMatch(/KIA|797000/)
    const rows = await snapshot()
    expect(rows.filter((row) => Number(row.venue_id) === actor.venueId).map((row) => row.code)).toEqual(['MA1', 'MA2'])
    expect(rows.filter((row) => Number(row.venue_id) === otherVenueId).map((row) => row.code)).toEqual(['KIA1'])
    expect(((await get('/imports')).body as { imports: unknown[] }).imports).toHaveLength(1)
    const [log] = await databasePool.query<RowDataPacket[]>("SELECT venue_id, changes FROM operation_log WHERE action = 'IPOS_IMPORTED'")
    expect(log).toHaveLength(2)
    const everything = JSON.stringify([rows, log, mine])
    for (const secret of SECRETS) expect(everything).not.toContain(secret)
  })

  it('lỗi giữa lúc ghi thì database không đổi', async () => {
    // Mã phiên âm không lưu được, nên dòng nhật ký, bước ghi cuối cùng, bị MySQL từ chối.
    const broken = { ...accountant, authSessionId: -1 }
    const { sha256 } = await previewImport(broken, file(), 'x.xlsx', period)
    await expect(importD07(broken, file(), 'x.xlsx', period, sha256)).rejects.toThrow(/auth_session_id/)
    for (const table of ['ipos_bills', 'ipos_imports', 'ipos_bill_changes']) expect(await count(table)).toBe(0)
    // Khoá đã nhả: lần sau vẫn nhập được.
    expect((await load(file())).importId).not.toBeNull()
  })

  it('đêm chưa kết thúc bị bỏ, và gửi lại khoảng ngày của bản xem trước vẫn nhập được', async () => {
    const tonight = nightOf(new Date())
    const lastNight = nightOf(new Date(Date.now() - 86_400_000))
    const range = { from: lastNight, to: tonight }
    const bytes = file([bill({ out: `${lastNight}T20:00:00` }), bill({ code: 'MA2', number: '2', out: `${tonight}T15:00:00` })], 'SHORT', range)
    const preview = await previewImport(accountant, bytes, 'x.xlsx')
    expect(preview).toMatchObject({ period: { ...range, source: 'TITLE' }, bills: 1, skippedNight: tonight })
    await importD07(accountant, bytes, 'x.xlsx', { from: preview.period.from, to: preview.period.to }, preview.sha256)
    expect((await snapshot()).map((row) => row.code)).toEqual(['MA1'])
    expect(((await get('/imports')).body as { imports: { to: string }[] }).imports[0]!.to).toBe(lastNight)
    const only = file([bill({ out: `${tonight}T15:00:00` })], 'SHORT', { from: tonight, to: tonight })
    await expect(previewImport(accountant, only, 'x.xlsx')).rejects.toMatchObject({ code: 'IPOS_NIGHT_NOT_ENDED' })
  })

  it('bàn mang tên người không được lưu, chỉ hiện ở bản xem trước', async () => {
    const bills = [bill({ table: 'Anh Nào Đó - KHU VIP' }), bill({ code: 'MA2', number: '2', table: 'Social 01 - KHU SOCIAL' }),
      bill({ code: 'MA3', number: '3', table: 'A01 - Chị Tên Thật' })]
    const { preview } = await load(file(bills))
    expect(preview.unknownTables).toEqual(['Anh Nào Đó - KHU VIP', 'Social 01 - KHU SOCIAL'])
    expect((await snapshot()).map((row) => row.table_name)).toEqual(['Bàn khác', 'Social 01', 'A01'])
  })

  it('khoảng ngày sai và file đã đổi', async () => {
    const wide = { from: '2026-10-20', to: NIGHT }
    await expect(previewImport(accountant, file(), 'x.xlsx', wide)).rejects.toMatchObject({ code: 'IPOS_PERIOD_MISMATCH' })
    await expect(previewImport(accountant, file(home, 'LONG'), 'x.xlsx', { from: '2026-10-20', to: '2026-10-23' })).rejects.toMatchObject({ code: 'IPOS_BILL_OUTSIDE_PERIOD' })
    await expect(previewImport(accountant, file(home, 'LONG'), 'x.xlsx', { from: '2026-01-01', to: NIGHT })).rejects.toMatchObject({ code: 'IPOS_PERIOD_INVALID' })
    expect((await previewImport(accountant, file(home, 'LONG'), 'x.xlsx', wide)).period).toMatchObject(wide)
    await expect(importD07(accountant, file(), 'x.xlsx', period, 'a'.repeat(64))).rejects.toMatchObject({ code: 'IPOS_FILE_CHANGED' })
  })

  it('không đủ quyền, thiếu mã bảo mật, file quá lớn', async () => {
    expect(codeOf(await send('/preview', Buffer.alloc(2_200_000), session))).toBe('IPOS_FILE_TOO_LARGE')
    expect(codeOf(await send('/preview', Buffer.from('abc')))).toBe('IPOS_FILE_UNREADABLE')
    expect((await send('/preview', file(), session, 'sai')).status).toBe(403)
    expect((await send('/imports?from=2026-10-24', file())).status).toBe(422)
    await databasePool.execute(
      `INSERT INTO user_permission_overrides (organization_id, user_id, permission_id, is_enabled)
       SELECT ?, 9860, id, 0 FROM permissions WHERE code = 'ipos.import'`, [actor.organizationId])
    for (const path of ['/preview', `/imports?${query}&sha256=${'a'.repeat(64)}`, '/imports/1/undo']) expect((await send(path, file())).status, path).toBe(403)
    expect((await get('/imports')).status).toBe(200)
  })

  it('quán chưa khai iPOS: chỉ có trạng thái tắt', async () => {
    expect((await get('/status')).body).toEqual({ enabled: true, appFrom: null })
    await databasePool.execute("DELETE FROM venue_settings WHERE venue_id = ? AND `key` = 'ipos'", [actor.venueId])
    expect((await get('/status')).body).toEqual({ enabled: false, appFrom: null })
    expect(codeOf(await get('/imports'))).toBe('IPOS_NOT_CONFIGURED')
    expect(codeOf(await send('/preview', file()))).toBe('IPOS_NOT_CONFIGURED')
  })
})
