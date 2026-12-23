/**
 * Mã 204 + 302: file mẫu thực đơn chung cho ba quán, có cột "Nơi làm món".
 * Test ghi file Excel thật rồi đọc lại, vì phần dễ sai nhất là đọc ô chứ không phải ánh xạ.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import ExcelJS from 'exceljs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { assertWorkbookFitsVenue, planFromWorkbook } from '../scripts/menu-workbook.js'

const LEGACY_HEADERS = ['STT', 'Nhóm', 'Phân loại', 'Tên món', 'Mô tả / Thành phần', 'Giá ly-shot (nghìn đ)',
  'Giá chai (nghìn đ)', 'Đơn vị bán', 'Ghi chú']
const HEADERS = [...LEGACY_HEADERS, 'Nơi làm món']
type Cells = (string | number | null | ExcelJS.CellFormulaValue)[]

let folder: string
let fileNo = 0

async function write(headers: Cells, rows: Cells[]): Promise<string> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Danh mục món')
  sheet.getRow(5).values = headers
  rows.forEach((cells, index) => { sheet.getRow(6 + index).values = cells })
  fileNo += 1
  const file = path.join(folder, `menu-${fileNo}.xlsx`)
  await workbook.xlsx.writeFile(file)
  return file
}

const drink = (station: string | null, name = 'Gin Tonic', stt: number | null = 1): Cells =>
  [stt, 'Cocktail', 'Classic', name, null, 150, null, 'ly', null, station]

beforeAll(async () => { folder = await mkdtemp(path.join(tmpdir(), 'menu-workbook-')) })
afterAll(() => rm(folder, { recursive: true, force: true }))

describe('file mẫu thực đơn chung', () => {
  it('đọc nơi làm món từ cột riêng, không suy từ tên nhóm', async () => {
    const file = await write(HEADERS, [
      drink('Bartender'),
      [2, 'Đồ ăn', 'Snack', 'Hạt điều', null, 60, null, 'phần', null, 'Bartender'],
      [3, 'Đồ uống', 'Nóng', 'Súp', null, 90, null, 'phần', null, ' đầu  bếp '],
    ])
    const { format, plan } = await planFromWorkbook(file)
    expect(format).toBe('VENUE_TEMPLATE')
    expect(plan.errors).toEqual([])
    expect(plan.items.map((item) => [item.name, item.preparationStation])).toEqual([
      ['Gin Tonic', 'BAR'], ['Hạt điều', 'BAR'], ['Súp', 'KITCHEN'],
    ])
  })

  it('ô công thức lấy kết quả đã tính, không ghi "[object Object]" thành tên món', async () => {
    const cells = drink('Bartender')
    cells[3] = { formula: 'CONCATENATE("Gin"," Tonic")', result: 'Gin Tonic', date1904: false }
    const { plan } = await planFromWorkbook(await write(HEADERS, [cells]))
    expect(plan.items.map((item) => item.name)).toEqual(['Gin Tonic'])
  })

  it('báo đủ mọi dòng thiếu hoặc sai nơi làm món, đúng số dòng Excel', async () => {
    const file = await write(HEADERS, [drink(null, 'A'), drink('Bartender', 'B', 2), drink('Bếp trưởng', 'C', 3)])
    const { plan } = await planFromWorkbook(file)
    expect(plan.errors.map((error) => [error.rowNumber, error.code])).toEqual([
      [6, 'MISSING_PREPARATION_PLACE'], [8, 'INVALID_PREPARATION_PLACE'],
    ])
    expect(plan.errors[1]!.message).toContain('Bếp trưởng')
  })

  it('không lặng lẽ bỏ qua dòng quên STT hoặc thiếu ô bắt buộc', async () => {
    const file = await write(HEADERS, [
      drink('Bartender', 'A', null),
      [2, 'Cocktail', null, 'B', null, 150, null, 'ly', null, 'Bartender'],
      [],
      drink('Bartender', 'C', 3),
    ])
    const { plan } = await planFromWorkbook(file)
    expect(plan.errors.map((error) => [error.rowNumber, error.code])).toEqual([
      [6, 'MISSING_REQUIRED_CELL'], [7, 'MISSING_REQUIRED_CELL'],
    ])
    expect(plan.errors[0]!.message).toContain('STT')
    expect(plan.errors[1]!.message).toContain('Phân loại')
    expect(plan.items.map((item) => item.name)).toEqual(['C'])
  })

  it('từ chối cùng một món ghi hai lần, kể cả khi hai dòng khác nơi làm món', async () => {
    const file = await write(HEADERS, [drink('Bartender'), drink('Đầu bếp', 'GIN  TONIC', 2)])
    const { plan } = await planFromWorkbook(file)
    expect(plan.errors).toEqual([expect.objectContaining({ rowNumber: 7, code: 'DUPLICATE_ITEM_ROW' })])
    expect(plan.errors[0]!.message).toContain('6')
  })

  it('từ chối file không có món nào', async () => {
    const { plan } = await planFromWorkbook(await write(HEADERS, []))
    expect(plan.errors.map((error) => error.code)).toEqual(['EMPTY_WORKBOOK'])
  })

  it('không coi file gõ sai tên cột nơi làm món là file 21GAM cũ', async () => {
    const file = await write([...LEGACY_HEADERS, 'Nơi làm'], [drink('Bartender')])
    await expect(planFromWorkbook(file)).rejects.toThrow('Nơi làm món')
  })

  it('file mẫu trong docs đúng cấu trúc, và dòng ví dụ phải được xóa trước khi nạp', async () => {
    const { format, plan } = await planFromWorkbook(fileURLToPath(new URL('../../docs/mau-thuc-don.xlsx', import.meta.url)))
    expect(format).toBe('VENUE_TEMPLATE')
    expect(plan.errors.map((error) => [error.rowNumber, error.code])).toEqual([[6, 'EXAMPLE_ROW']])
  })
})

describe('file 21GAM cũ', () => {
  it('giữ luật cũ: Đồ ăn về Bếp, còn lại về Bar, bỏ qua dòng tiêu đề nhóm', async () => {
    const file = await write(LEGACY_HEADERS, [
      ['▸ Cocktails'],
      [1, 'Cocktail', 'Classic', 'Gin Tonic', null, 150, null, 'ly', null],
      [2, 'Đồ ăn', 'Snack', 'Hạt điều', null, 60, null, 'phần', null],
    ])
    const { format, plan } = await planFromWorkbook(file)
    expect(format).toBe('LEGACY_21GAM')
    expect(plan.errors).toEqual([])
    expect(plan.items.map((item) => item.preparationStation)).toEqual(['BAR', 'KITCHEN'])
  })

  it('không nạp được vào MID9 hoặc Blank vì file không ghi nơi làm món', () => {
    expect(() => assertWorkbookFitsVenue('LEGACY_21GAM', 'MID9')).toThrow('Nơi làm món')
    expect(() => assertWorkbookFitsVenue('LEGACY_21GAM', 'BLANK')).toThrow('Nơi làm món')
    expect(() => assertWorkbookFitsVenue('LEGACY_21GAM', '21GAM')).not.toThrow()
    expect(() => assertWorkbookFitsVenue('VENUE_TEMPLATE', 'MID9')).not.toThrow()
  })

  it('món 21GAM chuyển sang file mẫu chung vẫn là món cũ, không thành món trùng', async () => {
    const cells: Cells = [1, 'Cocktail', 'Classic', 'Gin Tonic', 'Gin', 150, null, 'ly', null]
    const before = await planFromWorkbook(await write(LEGACY_HEADERS, [cells]))
    const after = await planFromWorkbook(await write(HEADERS, [[...cells, 'Bartender']]))
    expect(after.plan.items[0]).toEqual(before.plan.items[0])
  })
})
