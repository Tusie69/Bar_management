/**
 * Việc 505 — đọc file Excel danh mục kho (`docs/mau-danh-muc-kho.xlsx`).
 *
 * File này chỉ đổi ô tiếng Việt thành dữ liệu; luật của từng trường nằm ở `parseStockItem`, đúng hàm mà app dùng khi thủ kho
 * thêm hàng. Mọi dòng có chữ đều phải là một mặt hàng đầy đủ, không dòng nào bị lặng lẽ bỏ qua.
 */
import ExcelJS from 'exceljs'

import { parseStockItem, type StockItemInput } from '../src/modules/inventory/inventory.model.js'

export const STOCK_SHEET = 'Danh mục hàng'
export const STOCK_HEADER_ROW = 5
export const STOCK_COLUMNS = ['Tên hàng', 'Mã hàng', 'Nhóm hàng', 'Đơn vị gốc', 'Đơn vị đếm', 'Dung tích một đơn vị',
  'Đếm phần mười', 'Nhịp đếm', 'Mức tối thiểu'] as const

export const STOCK_CHOICES = {
  baseUnit: { ml: 'ML', g: 'G', cái: 'PIECE' },
  countsTenths: { Có: true, Không: false },
  countCycle: { 'Mỗi ca': 'SHIFT', 'Mỗi tuần': 'WEEK' },
} as const

/** Trường của mặt hàng, đúng thứ tự cột trong file. */
export const STOCK_FIELDS = ['name', 'code', 'category', 'baseUnit', 'unitName', 'unitContent', 'countsTenths', 'countCycle',
  'minQuantity'] as const satisfies readonly (keyof StockItemInput)[]
type Field = typeof STOCK_FIELDS[number]

export interface StockRow { rowNumber: number; item: StockItemInput }
export interface StockIssue { rowNumber: number | null; message: string }

/** Một mặt hàng hợp lệ để thay từng ô vào: nhờ vậy mỗi ô sai báo riêng, vẫn bằng luật của `parseStockItem`. */
const VALID_ITEM = {
  name: 'X', code: 'X', category: 'X', baseUnit: 'ML', unitName: 'X', unitContent: 1, countsTenths: false, countCycle: 'WEEK',
  minQuantity: null,
}

const oneLine = (value: string) => value.normalize('NFC').trim().replace(/\s+/g, ' ')

/** `undefined` là ô có nội dung nhưng không đọc được: ngày tháng, công thức lỗi. */
function cellText(value: ExcelJS.CellValue): string | null | undefined {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object') return oneLine(String(value)) || null
  if ('richText' in value) return oneLine(value.richText.map((part) => part.text).join('')) || null
  if ('text' in value) return cellText(value.text)
  if ('formula' in value || 'sharedFormula' in value) return cellText(value.result)
  return undefined
}

function choice(options: Record<string, unknown>, text: string): unknown {
  const match = Object.entries(options).find(([label]) => label.toLocaleLowerCase('vi') === text.toLocaleLowerCase('vi'))
  if (!match) throw new Error(`đang ghi “${text}”, phải chọn ${Object.keys(options).map((label) => `“${label}”`).join(' hoặc ')}.`)
  return match[1]
}

function numeric(value: ExcelJS.CellValue, text: string): number {
  const raw = typeof value === 'object' && value !== null && 'result' in value ? value.result : value
  if (typeof raw === 'number') return raw
  if (/^\d+$/.test(text)) return Number(text)
  throw new Error(`đang ghi “${text}”, phải là số, không kèm chữ hay đơn vị.`)
}

function fieldValue(field: Field, value: ExcelJS.CellValue): unknown {
  const text = cellText(value)
  if (text === undefined) throw new Error('ô này là ngày tháng hoặc công thức lỗi. Hãy gõ lại giá trị.')
  if (text === null) {
    if (field === 'code' || field === 'minQuantity') return null
    throw new Error('đang để trống, bắt buộc phải điền.')
  }
  if (field === 'baseUnit' || field === 'countsTenths' || field === 'countCycle') return choice(STOCK_CHOICES[field], text)
  return field === 'unitContent' || field === 'minQuantity' ? numeric(value, text) : text
}

function readRow(cells: ExcelJS.CellValue[]): StockItemInput | string[] {
  const values: Partial<Record<Field, unknown>> = {}
  const problems: string[] = []
  STOCK_FIELDS.forEach((field, index) => {
    try {
      values[field] = fieldValue(field, cells[index])
      // Mã trống được sinh từ tên, nên phải thử cùng tên thật. Tên sai thì đã báo ở ô tên.
      const name = field === 'code' && values.name !== undefined ? { name: values.name } : {}
      parseStockItem({ ...VALID_ITEM, ...name, [field]: values[field] })
    } catch (error) {
      if (field === 'name') delete values.name
      const column = STOCK_COLUMNS[index]!
      const { message } = error as Error
      problems.push(message.startsWith(column) ? message : `${column}: ${message}`)
    }
  })
  return problems.length ? problems : parseStockItem(values)
}

export async function readStockWorkbook(file: string): Promise<{ rows: StockRow[]; errors: StockIssue[] }> {
  const workbook = new ExcelJS.Workbook()
  try {
    await workbook.xlsx.readFile(file)
  } catch {
    throw new Error(`Không mở được file Excel (.xlsx): ${file}`)
  }
  const sheet = workbook.getWorksheet(STOCK_SHEET)
  if (!sheet) throw new Error(`Không tìm thấy sheet “${STOCK_SHEET}”. Hãy dùng file mẫu docs/mau-danh-muc-kho.xlsx.`)
  STOCK_COLUMNS.forEach((column, index) => {
    const header = cellText(sheet.getRow(STOCK_HEADER_ROW).getCell(index + 1).value)
    if (header !== column) {
      throw new Error(`Cột ${index + 1} dòng ${STOCK_HEADER_ROW} phải là “${column}”, đang là “${header ?? 'trống'}”. Không đổi hay chèn dòng, cột phía trên danh sách.`)
    }
  })

  const rows: StockRow[] = []
  const errors: StockIssue[] = []
  const rowByCode = new Map<string, number>()
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber <= STOCK_HEADER_ROW) return
    const cells = STOCK_COLUMNS.map((_, index) => row.getCell(index + 1).value)
    if (cells.every((cell) => cellText(cell) === null)) return
    if (/^ví dụ/i.test(cellText(cells[0]) ?? '')) {
      errors.push({ rowNumber, message: 'Đây là dòng ví dụ của file mẫu. Xóa dòng này rồi nạp lại.' })
      return
    }
    const item = readRow(cells)
    if (Array.isArray(item)) {
      errors.push(...item.map((message) => ({ rowNumber, message })))
      return
    }
    const first = rowByCode.get(item.code)
    if (first !== undefined) {
      errors.push({
        rowNumber,
        message: `Mã hàng: ${item.code} đã dùng ở dòng ${first}. Xóa một dòng nếu là cùng một mặt hàng, hoặc ghi mã khác nếu là hai mặt hàng.`,
      })
      return
    }
    rowByCode.set(item.code, rowNumber)
    rows.push({ rowNumber, item })
  })
  if (rows.length === 0 && errors.length === 0) errors.push({ rowNumber: null, message: 'File không có mặt hàng nào.' })
  return { rows, errors }
}
