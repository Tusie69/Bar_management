/** Việc 505 — đọc file danh mục kho. Test ghi file Excel thật rồi đọc lại, vì phần dễ sai nhất là đọc ô. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import ExcelJS from 'exceljs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { STOCK_COLUMNS, readStockWorkbook } from '../scripts/stock-workbook.js'

type Cells = ExcelJS.CellValue[]

let folder: string
let fileNo = 0

async function save(workbook: ExcelJS.Workbook): Promise<string> {
  fileNo += 1
  const file = path.join(folder, `stock-${fileNo}.xlsx`)
  await workbook.xlsx.writeFile(file)
  return file
}

async function read(rows: Cells[], headers: Cells = [...STOCK_COLUMNS]) {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Danh mục hàng')
  sheet.getRow(5).values = headers
  rows.forEach((cells, index) => { sheet.getRow(6 + index).values = cells })
  return readStockWorkbook(await save(workbook))
}

const gin: Cells = ['Gin Bombay 700ml', null, 'Gin', 'ml', 'Chai', 700, 'Có', 'Mỗi ca', 3]
const ginWith = (changes: Record<number, ExcelJS.CellValue>): Cells => gin.map((cell, index) => index in changes ? changes[index]! : cell)
const template = fileURLToPath(new URL('../../docs/mau-danh-muc-kho.xlsx', import.meta.url))

beforeAll(async () => { folder = await mkdtemp(path.join(tmpdir(), 'stock-workbook-')) })
afterAll(() => rm(folder, { recursive: true, force: true }))

describe('đọc file danh mục kho', () => {
  it('đổi ô tiếng Việt thành mặt hàng, tự sinh mã khi để trống', async () => {
    const { rows, errors } = await read([
      gin,
      [],
      ['Khăn giấy', 'khan-01', 'Vật tư', ' CÁI ', 'Gói', '100', 'không', 'mỗi  tuần', null],
    ])
    expect(errors).toEqual([])
    expect(rows).toEqual([
      { rowNumber: 6, item: {
        code: 'GIN-BOMBAY-700ML', name: 'Gin Bombay 700ml', category: 'Gin', baseUnit: 'ML', unitName: 'Chai', unitContent: 700,
        countsTenths: true, countCycle: 'SHIFT', minQuantity: 3, vatRateBasisPoints: null,
      } },
      { rowNumber: 8, item: {
        code: 'KHAN-01', name: 'Khăn giấy', category: 'Vật tư', baseUnit: 'PIECE', unitName: 'Gói', unitContent: 100,
        countsTenths: false, countCycle: 'WEEK', minQuantity: null, vatRateBasisPoints: null,
      } },
    ])
  })

  it('đọc mức VAT ở mọi cách ghi, từ chối mức ngoài 8% đến 10%', async () => {
    const vat = [8, '8', '8%', '8,5', '10 %', 0.08, null]
    const good = await read(vat.map((value, index) => [...ginWith({ 0: `Gin ${index}` }), value]))
    expect(good.errors).toEqual([])
    expect(good.rows.map((row) => row.item.vatRateBasisPoints)).toEqual([800, 800, 800, 850, 1000, 800, null])
    const bad = await read([5, 11, 'tám', 0].map((value, index) => [...ginWith({ 0: `Gin ${index}` }), value]))
    expect(bad.rows).toEqual([])
    expect(bad.errors.map((error) => error.rowNumber)).toEqual([6, 7, 8, 9])
    for (const error of bad.errors) expect(error.message).toContain('VAT')
  })

  it('file mẫu cũ không có cột VAT vẫn đọc được và không nói gì về VAT', async () => {
    const { rows, errors } = await read([gin], STOCK_COLUMNS.slice(0, 9))
    expect(errors).toEqual([])
    expect(rows[0]!.item).not.toHaveProperty('vatRateBasisPoints')
    await expect(read([gin], [...STOCK_COLUMNS.slice(0, 9), 'Thuế'])).rejects.toThrow('“VAT (%)”')
  })

  it('ô công thức lấy kết quả đã tính, ô lỗi hoặc ngày tháng thì báo lỗi', async () => {
    const { rows, errors } = await read([
      ginWith({ 5: { formula: '7*100', result: 700, date1904: false } }),
      ginWith({ 0: 'Gin B', 5: { error: '#N/A' } }),
      ginWith({ 0: 'Gin C', 8: new Date('2026-02-01T00:00:00Z') }),
    ])
    expect(rows.map((row) => row.item.unitContent)).toEqual([700])
    expect(errors.map((error) => error.rowNumber)).toEqual([7, 8])
    expect(errors[0]!.message).toContain('Dung tích một đơn vị')
    expect(errors[1]!.message).toContain('Mức tối thiểu')
  })

  it('gom hết lỗi của mọi dòng và mọi ô trong một lần, đúng số dòng Excel', async () => {
    const { errors } = await read([
      ginWith({ 0: null, 3: 'lít', 6: null }),
      gin,
      ginWith({ 0: 'Gin D', 1: 'mã sai!', 5: 0, 7: 'Hằng ngày', 8: -1 }),
      ginWith({ 0: 'Gin E', 5: '700 ml', 8: 1.2345 }),
    ])
    expect(errors.map((error) => error.rowNumber)).toEqual([6, 6, 6, 8, 8, 8, 8, 9, 9])
    const at = (row: number) => errors.filter((error) => error.rowNumber === row).map((error) => error.message).join('\n')
    expect(at(6)).toMatch(/Tên hàng[^]*Đơn vị gốc[^]*lít[^]*Đếm phần mười/)
    expect(at(8)).toMatch(/Mã hàng[^]*Dung tích[^]*Nhịp đếm[^]*Mỗi ca[^]*Mức tối thiểu/)
    expect(at(9)).toMatch(/Dung tích[^]*700 ml[^]*Mức tối thiểu/)
  })

  it('từ chối hai dòng ra cùng một mã, nêu dòng đã dùng mã đó', async () => {
    const { errors } = await read([gin, ginWith({ 0: 'Khác', 1: 'gin-bombay-700ml' }), ginWith({ 0: 'GIN  BOMBAY 700ML' })])
    expect(errors.map((error) => error.rowNumber)).toEqual([7, 8])
    for (const error of errors) expect(error.message).toMatch(/GIN-BOMBAY-700ML.*dòng 6/)
  })

  it('từ chối file trống, file sai tên cột và file không có sheet danh mục', async () => {
    expect((await read([])).errors).toEqual([{ rowNumber: null, message: 'File không có mặt hàng nào.' }])
    await expect(read([gin], ['Tên', ...STOCK_COLUMNS.slice(1)])).rejects.toThrow('“Tên hàng”')
    const other = new ExcelJS.Workbook()
    other.addWorksheet('Sheet1')
    await expect(readStockWorkbook(await save(other))).rejects.toThrow('Danh mục hàng')
  })
})

describe('docs/mau-danh-muc-kho.xlsx', () => {
  it('đúng cấu trúc, và bị từ chối khi chưa xóa dòng ví dụ', async () => {
    const { rows, errors } = await readStockWorkbook(template)
    expect(rows).toEqual([])
    expect(errors).toEqual([{ rowNumber: 6, message: expect.stringContaining('dòng ví dụ') as string }])
  })

  it('điền theo danh sách chọn sẵn ở dòng 6 thì nạp được', async () => {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.readFile(template)
    const sheet = workbook.getWorksheet('Danh mục hàng')!
    sheet.getRow(6).getCell(1).value = 'Gin Bombay 700ml'
    const choices = (column: string) => {
      const formula = sheet.getCell(`${column}7`).dataValidation.formulae[0] as string
      return formula.replaceAll('"', '').split(',')
    }
    let row = 7
    for (const base of choices('D')) for (const tenths of choices('G')) for (const cycle of choices('H')) {
      sheet.getRow(row).values = [`Hàng ${row}`, null, choices('C')[0], base, choices('E')[0], 1, tenths, cycle, null]
      row += 1
    }
    const result = await readStockWorkbook(await save(workbook))
    expect(result.errors).toEqual([])
    expect(result.rows).toHaveLength(13)
    expect(workbook.getWorksheet('Hướng dẫn')).toBeDefined()
  })
})
