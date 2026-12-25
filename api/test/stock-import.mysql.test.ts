/** Việc 505 — nạp danh mục kho vào MySQL thật: chỉ ghi quán đích, không ghi đè, chạy lại không tạo trùng. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import ExcelJS from 'exceljs'
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { importStockItems, runStockImport } from '../scripts/import-stock-items.js'
import { STOCK_COLUMNS } from '../scripts/stock-workbook.js'
import { databasePool } from '../src/database/pool.js'
import { actor, clearFixture, initializeFixture, otherVenueId, resetFixture, seedFixtureAccount } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

type Cells = ExcelJS.CellValue[]
const gin: Cells = ['Gin Bombay 700ml', null, 'Gin', 'ml', 'Chai', 700, 'Có', 'Mỗi ca', 2.5]
const tonic: Cells = ['Tonic lon', null, 'Nước ngọt', 'ml', 'Lon', 330, 'Không', 'Mỗi tuần', null]

mysqlDescribe('stock:import (MySQL)', () => {
  let folder: string
  let fileNo = 0

  async function run(rows: Cells[], ...flags: string[]) {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('Danh mục hàng')
    sheet.getRow(5).values = [...STOCK_COLUMNS]
    rows.forEach((cells, index) => { sheet.getRow(6 + index).values = cells })
    fileNo += 1
    const file = path.join(folder, `stock-${fileNo}.xlsx`)
    await workbook.xlsx.writeFile(file)
    const lines: string[] = []
    const exitCode = await runStockImport([`--file=${file}`, ...flags], (line) => { lines.push(line) })
    return { exitCode, output: lines.join('\n') }
  }
  const apply = (rows: Cells[], by = 'import_keeper') => run(rows, '--venue', 'home', '--apply', `--by=${by}`)
  const select = async (sql: string, values: (string | number)[] = []) =>
    (await databasePool.query<RowDataPacket[]>(sql, values))[0]
  /** Mọi thứ lệnh này có thể ghi, của mọi quán. */
  const everything = async () => ({
    items: await select('SELECT * FROM stock_items ORDER BY id'),
    venues: await select('SELECT * FROM venues ORDER BY id'),
    logs: await select('SELECT * FROM operation_log ORDER BY id'),
  })

  beforeAll(async () => {
    folder = await mkdtemp(path.join(tmpdir(), 'stock-import-'))
    await initializeFixture()
  })
  beforeEach(async () => {
    await resetFixture()
    await seedFixtureAccount(9850, 'import_keeper', 'WAREHOUSE')
  })
  afterAll(async () => {
    await rm(folder, { recursive: true, force: true })
    await clearFixture()
    await databasePool.end()
  })

  it('mặc định chỉ chạy thử: nêu tên quán, không ghi gì', async () => {
    const before = await everything()
    const { exitCode, output } = await run([gin, tonic], '--venue=HOME')
    expect(exitCode).toBe(0)
    expect(output).toMatch(/Home \(HOME\)[^]*GIN-BOMBAY-700ML[^]*CHƯA GHI/)
    expect(await everything()).toEqual(before)
  })

  it('--apply ghi đúng quán, tăng change_seq và để lại nhật ký như thêm trên app', async () => {
    const before = await everything()
    expect((await apply([gin, tonic])).exitCode).toBe(0)
    const after = await everything()
    expect(after.items).toMatchObject([
      { organization_id: String(actor.organizationId), venue_id: String(actor.venueId), code: 'GIN-BOMBAY-700ML', name: 'Gin Bombay 700ml',
        category: 'Gin', base_unit: 'ML', unit_name: 'Chai', unit_content: 700, counts_tenths: 1, count_cycle: 'SHIFT',
        min_quantity_milli: '1750000', is_active: 1, created_by_user_id: '9850' },
      { venue_id: String(actor.venueId), code: 'TONIC-LON', counts_tenths: 0, count_cycle: 'WEEK', min_quantity_milli: null },
    ])
    const venue = (rows: RowDataPacket[], id: number) => rows.find((row) => Number(row.id) === id)!
    expect(Number(venue(after.venues, actor.venueId).change_seq)).toBe(Number(venue(before.venues, actor.venueId).change_seq) + 2)
    expect(venue(after.venues, otherVenueId)).toEqual(venue(before.venues, otherVenueId))
    expect(after.logs.slice(before.logs.length)).toMatchObject(after.items.map((item) => ({
      venue_id: String(actor.venueId), actor_user_id: '9850', action: 'STOCK_ITEM_CREATED', entity_type: 'stock_item',
      entity_id: item.id as string,
    })))
  })

  it('chạy lại lần hai không ghi gì', async () => {
    await apply([gin, tonic])
    const before = await everything()
    const again = await apply([gin, tonic])
    expect(again.exitCode).toBe(0)
    expect(again.output).toContain('Giống hệt, bỏ qua: 2')
    expect(await everything()).toEqual(before)
  })

  it('hàng đã có mà khác thì báo từng ô khác, không ghi đè; hàng mới vẫn được thêm', async () => {
    await apply([gin])
    const [before] = await select('SELECT * FROM stock_items')
    const changed = gin.map((cell, index) => index === 5 ? 750 : index === 8 ? null : cell)
    const { exitCode, output } = await apply([changed, tonic])
    expect(exitCode).toBe(0)
    expect(output).toMatch(/Dòng 6[^\n]*GIN-BOMBAY-700ML[^]*Dung tích một đơn vị[^\n]*700[^\n]*750[^]*Mức tối thiểu[^\n]*2,5[^\n]*trống/)
    const items = await select('SELECT * FROM stock_items ORDER BY id')
    expect(items).toHaveLength(2)
    expect(items[0]).toEqual(before)
  })

  it('nhắc khi hàng cùng tên đang mang mã khác', async () => {
    await apply([gin])
    const { output } = await run([gin.map((cell, index) => index === 1 ? 'GIN-01' : cell)], '--venue=HOME')
    expect(output).toMatch(/Dòng 6[^\n]*cùng tên[^\n]*GIN-BOMBAY-700ML/)
  })

  it('cùng mã ở quán khác không cản và không bị đụng tới', async () => {
    await databasePool.execute(
      `INSERT INTO stock_items (organization_id, venue_id, code, name, category, base_unit, unit_name, unit_content, created_by_user_id)
       VALUES (?, ?, 'GIN-BOMBAY-700ML', 'Gin quán khác', 'Gin', 'ML', 'Chai', 750, 9802)`, [actor.organizationId, otherVenueId])
    const other = () => select('SELECT * FROM stock_items WHERE venue_id = ?', [otherVenueId])
    const before = await other()
    const { output } = await apply([gin])
    expect(output).toContain('Đã thêm 1 mặt hàng')
    expect(await other()).toEqual(before)
  })

  it('một dòng lỗi thì không ghi dòng nào', async () => {
    const before = await everything()
    const { exitCode, output } = await apply([gin, tonic.map((cell, index) => index === 5 ? null : cell)])
    expect(exitCode).toBe(1)
    expect(output).toMatch(/Dòng 7[^\n]*Dung tích một đơn vị/)
    expect(await everything()).toEqual(before)
  })

  it('hỏng giữa chừng thì trả lại hết', async () => {
    const before = await everything()
    const item = {
      code: 'A', name: 'A', category: 'Gin', baseUnit: 'ML', unitName: 'Chai', unitContent: 700, countsTenths: true,
      countCycle: 'SHIFT', minQuantity: null,
    } as const
    // Dung tích 0 không qua được lúc đọc file; ở đây dùng nó để chính MySQL từ chối dòng thứ hai.
    const rows = [{ rowNumber: 6, item }, { rowNumber: 7, item: { ...item, code: 'B', unitContent: 0 } }]
    await expect(importStockItems({ ...actor, userId: 9850, membershipId: 9850 }, rows)).rejects.toThrow('ck_stock_items_content')
    expect(await everything()).toEqual(before)
  })

  it('hai người cùng nạp một file chỉ ra một bộ hàng', async () => {
    const results = await Promise.all([apply([gin, tonic]), apply([gin, tonic])])
    expect(results.map((result) => result.exitCode)).toEqual([0, 0])
    expect(await select('SELECT code FROM stock_items ORDER BY id')).toEqual([{ code: 'GIN-BOMBAY-700ML' }, { code: 'TONIC-LON' }])
  })

  it('mức VAT trong file chỉ ghi được bằng tài khoản có quyền khai VAT', async () => {
    const before = await everything()
    const withVat = [...gin, 8]
    const refused = await apply([withVat, tonic])
    expect([refused.exitCode, refused.output]).toEqual([1, expect.stringContaining('không có quyền khai mức VAT')])
    expect(await everything()).toEqual(before)

    expect((await apply([withVat, tonic], 'integration_owner')).exitCode).toBe(0)
    expect(await select('SELECT code, vat_rate_basis_points FROM stock_items ORDER BY id')).toEqual([
      { code: 'GIN-BOMBAY-700ML', vat_rate_basis_points: 800 }, { code: 'TONIC-LON', vat_rate_basis_points: null }])
    const { output } = await run([[...gin, 10]], '--venue=HOME')
    expect(output).toMatch(/VAT \(%\)[^\n]*8%[^\n]*10%/)
  })

  it('bắt buộc ghi rõ quán, và người nạp phải có quyền thêm hàng ở quán đó', async () => {
    await seedFixtureAccount(9851, 'import_waiter', 'WAITER')
    await seedFixtureAccount(9852, 'import_other', 'WAREHOUSE', otherVenueId)
    const before = await everything()
    await expect(run([gin])).rejects.toThrow('--venue')
    await expect(run([gin], '--venue=MID8')).rejects.toThrow('HOME')
    await expect(run([gin], '--venue=HOME', '--apply')).rejects.toThrow('--by')
    for (const by of ['import_waiter', 'import_other', 'khong_co']) await expect(apply([gin], by)).rejects.toThrow(by)
    expect(await everything()).toEqual(before)
    expect((await apply([gin], 'integration_owner')).exitCode).toBe(0)
  })
})
