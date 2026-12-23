/**
 * Đọc file Excel thực đơn. Hai mẫu:
 *
 * - `VENUE_TEMPLATE`: file mẫu chung ba quán (`docs/mau-thuc-don.xlsx`), có cột "Nơi làm món". Mọi dòng có chữ đều phải là
 *   một món đầy đủ; dòng sai báo lỗi theo số dòng Excel, không dòng nào bị lặng lẽ bỏ qua.
 * - `LEGACY_21GAM`: file 21GAM cũ, chín cột, giữ nguyên cách đọc cũ (dòng không có STT là dòng tiêu đề nhóm).
 */
import ExcelJS from 'exceljs'

import { buildMenuImportPlan, type ImportIssue, type MenuImportPlan, type MenuWorkbookRow } from '../src/modules/menu/import-mapping.js'

export type WorkbookFormat = 'LEGACY_21GAM' | 'VENUE_TEMPLATE'

const HEADER_ROW = 5
const COLUMNS = ['STT', 'Nhóm', 'Phân loại', 'Tên món', 'Mô tả / Thành phần', 'Giá ly-shot (nghìn đ)', 'Giá chai (nghìn đ)', 'Đơn vị bán', 'Ghi chú']
const PREPARATION_PLACE = 'Nơi làm món'

function text(value: ExcelJS.CellValue): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text.trim() || null
    if ('richText' in value) return value.richText.map((part) => part.text).join('').trim() || null
    // Ô công thức: lấy kết quả Excel đã tính. Ô lỗi (#N/A…) coi như trống để báo thiếu theo dòng.
    if ('result' in value) return text(value.result)
    if (!(value instanceof Date)) return null
  }
  return String(value).trim() || null
}

function formatOf(sheet: ExcelJS.Worksheet): WorkbookFormat {
  const headers = Array.from({ length: COLUMNS.length + 1 }, (_, index) => text(sheet.getRow(HEADER_ROW).getCell(index + 1).value))
  const place = headers.pop() ?? null
  if (headers.some((header, index) => header !== COLUMNS[index])) {
    throw new Error(`Header workbook không đúng mẫu: ${JSON.stringify(headers)}`)
  }
  if (place === null) return 'LEGACY_21GAM'
  if (place !== PREPARATION_PLACE) throw new Error(`Cột J dòng ${HEADER_ROW} phải là “${PREPARATION_PLACE}”, đang là “${place}”.`)
  return 'VENUE_TEMPLATE'
}

function readRows(sheet: ExcelJS.Worksheet, format: WorkbookFormat): { rows: MenuWorkbookRow[]; errors: ImportIssue[] } {
  const rows: MenuWorkbookRow[] = []
  const errors: ImportIssue[] = []
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber <= HEADER_ROW) return
    const sequence = row.getCell(1).value
    if (format === 'LEGACY_21GAM' && typeof sequence !== 'number') return
    const cells = Array.from({ length: COLUMNS.length + 1 }, (_, index) => text(row.getCell(index + 1).value))
    if (cells.every((cell) => cell === null)) return
    const [, group, category, name, description, , , sellingUnit, note, preparationPlace] = cells
    if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || !group || !category || !name || !sellingUnit) {
      if (format === 'LEGACY_21GAM') throw new Error(`Dòng ${rowNumber}: thiếu STT/nhóm/phân loại/tên/đơn vị bán.`)
      const missing = [
        ...(Number.isSafeInteger(sequence) ? [] : ['STT (số nguyên)']),
        ...[1, 2, 3, 7].filter((index) => !cells[index]).map((index) => COLUMNS[index]),
      ]
      errors.push({ rowNumber, code: 'MISSING_REQUIRED_CELL', message: `Thiếu ${missing.join(', ')}.` })
      return
    }
    if (format === 'VENUE_TEMPLATE' && /^ví dụ/i.test(name.normalize('NFC'))) {
      errors.push({ rowNumber, code: 'EXAMPLE_ROW', message: 'Đây là dòng ví dụ của file mẫu. Xóa dòng này rồi nạp lại.' })
      return
    }
    rows.push({
      rowNumber,
      sequence,
      group,
      category,
      name,
      description: description ?? null,
      glassShotPriceThousands: row.getCell(6).value,
      bottlePriceThousands: row.getCell(7).value,
      sellingUnit,
      note: note ?? null,
      ...(format === 'VENUE_TEMPLATE' ? { preparationPlace: preparationPlace ?? null } : {}),
    })
  })
  if (format === 'VENUE_TEMPLATE' && rows.length === 0 && errors.length === 0) {
    errors.push({ rowNumber: null, code: 'EMPTY_WORKBOOK', message: 'File không có món nào.' })
  }
  return { rows, errors }
}

export async function planFromWorkbook(file: string): Promise<{ format: WorkbookFormat; plan: MenuImportPlan }> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(file)
  const sheet = workbook.getWorksheet('Danh mục món')
  if (!sheet) throw new Error('Không tìm thấy sheet “Danh mục món”.')
  const format = formatOf(sheet)
  const { rows, errors } = readRows(sheet, format)
  const plan = buildMenuImportPlan(rows)
  return {
    format,
    plan: { ...plan, errors: [...errors, ...plan.errors].sort((left, right) => (left.rowNumber ?? 0) - (right.rowNumber ?? 0)) },
  }
}

/** File 21GAM cũ không ghi nơi làm món, nên nạp nó cho quán khác là đoán trạm theo tên nhóm. */
export function assertWorkbookFitsVenue(format: WorkbookFormat, venueCode: string): void {
  if (format === 'LEGACY_21GAM' && ['MID9', 'BLANK'].includes(venueCode)) {
    throw new Error(`Thực đơn của ${venueCode} phải dùng file mẫu chung có cột “${PREPARATION_PLACE}” (docs/mau-thuc-don.xlsx).`)
  }
}
