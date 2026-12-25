/** Tạo lại `docs/mau-danh-muc-kho.xlsx`: `pnpm --filter @21gam/api exec tsx scripts/create-stock-template.ts`. */
import { fileURLToPath } from 'node:url'

import ExcelJS from 'exceljs'

import { STOCK_CHOICES, STOCK_COLUMNS, STOCK_HEADER_ROW, STOCK_SHEET } from './stock-workbook.js'

const LAST_ROW = 505
const FONT = { name: 'Arial', size: 11 }
const solid = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } })
const line = { style: 'thin', color: { argb: 'FFBFBFBF' } } as const
const BORDER = { top: line, left: line, bottom: line, right: line }

const workbook = new ExcelJS.Workbook()
const sheet = workbook.addWorksheet(STOCK_SHEET, { views: [{ state: 'frozen', ySplit: STOCK_HEADER_ROW, xSplit: 1 }] })
const widths = [34, 24, 18, 14, 14, 16, 14, 14, 16, 12]
STOCK_COLUMNS.forEach((_, index) => { sheet.getColumn(index + 1).width = widths[index]! })

sheet.getCell('A1').value = 'DANH MỤC HÀNG TRONG KHO'
sheet.getCell('A1').font = { ...FONT, size: 16, bold: true }
sheet.getCell('A2').value = 'Mỗi quán một file riêng. Mỗi dòng là một mặt hàng. Cột xanh đậm bắt buộc điền, cột xám có thể để trống.'
sheet.getCell('A3').value = 'Xóa dòng 6 (dòng ví dụ) trước khi gửi. Không đổi tên cột ở dòng 5. Cách điền từng cột nằm ở sheet “Hướng dẫn”.'
for (const address of ['A2', 'A3']) sheet.getCell(address).font = FONT

const header = sheet.getRow(STOCK_HEADER_ROW)
header.values = [...STOCK_COLUMNS]
header.height = 34
STOCK_COLUMNS.forEach((_, index) => {
  const cell = header.getCell(index + 1)
  const optional = index === 1 || index === 8 || index === 9
  cell.fill = solid(optional ? 'FF7F7F7F' : 'FF1F4E78')
  cell.font = { ...FONT, bold: true, color: { argb: 'FFFFFFFF' } }
  cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }
  cell.border = BORDER
})

const list = (values: string[]) => [`"${values.join(',')}"`]
const pick = (values: string[], prompt: string): ExcelJS.DataValidation => ({
  type: 'list', allowBlank: true, formulae: list(values), showInputMessage: true, promptTitle: 'Chọn trong danh sách', prompt,
  showErrorMessage: true, errorTitle: 'Giá trị không đúng', error: `Chọn một trong: ${values.join(', ')}.`,
})
/** Gợi ý để cả quán viết giống nhau; vẫn gõ được chữ khác. */
const suggest = (values: string[], prompt: string): ExcelJS.DataValidation => ({
  type: 'list', allowBlank: true, formulae: list(values), showInputMessage: true, promptTitle: 'Chọn hoặc tự gõ', prompt, showErrorMessage: false,
})
const validations: Record<string, ExcelJS.DataValidation> = {
  C: suggest(['Gin', 'Vodka', 'Rum', 'Whisky', 'Tequila', 'Cognac', 'Liqueur', 'Rượu vang', 'Bia', 'Nước ngọt', 'Siro', 'Trái cây', 'Đồ khô', 'Vật tư'],
    'Hàng cùng nhóm hãy ghi giống hệt nhau.'),
  D: pick(Object.keys(STOCK_CHOICES.baseUnit), 'ml cho đồ lỏng, g cho đồ cân, cái cho đồ đếm từng cái.'),
  E: suggest(['Chai', 'Lon', 'Hộp', 'Gói', 'Túi', 'Bình', 'Thùng', 'Kg', 'Cái'], 'Thứ thủ kho cầm lên đếm.'),
  F: {
    type: 'whole', operator: 'between', formulae: [1, 1_000_000], allowBlank: true, showInputMessage: true, promptTitle: 'Chỉ ghi số',
    prompt: 'Chai 700 ml ghi 700. Túi 1 kg ghi 1000.', showErrorMessage: true, errorTitle: 'Giá trị không đúng',
    error: 'Ghi số nguyên từ 1 đến 1.000.000, không kèm chữ ml hay g.',
  },
  G: pick(Object.keys(STOCK_CHOICES.countsTenths), 'Có: chai đang mở được ước 0,1 đến 0,9. Không: chỉ đếm số nguyên.'),
  H: pick(Object.keys(STOCK_CHOICES.countCycle), 'Hàng đắt đếm mỗi ca, còn lại đếm mỗi tuần.'),
  I: {
    type: 'decimal', operator: 'between', formulae: [0, 100_000], allowBlank: true, showInputMessage: true, promptTitle: 'Có thể để trống',
    prompt: 'Tính theo đơn vị đếm. Còn 3 chai là phải mua thì ghi 3.', showErrorMessage: true, errorTitle: 'Giá trị không đúng',
    error: 'Ghi một số không âm, không kèm chữ.',
  },
  J: {
    type: 'decimal', operator: 'between', formulae: [8, 10], allowBlank: true, showInputMessage: true, promptTitle: 'Có thể để trống',
    prompt: 'Chỉ ghi số: 8 là 8%. Để trống thì theo mức chung của quán.', showErrorMessage: true, errorTitle: 'Giá trị không đúng',
    error: 'Ghi một số từ 8 đến 10, không kèm dấu %.',
  },
}
for (let rowNumber = STOCK_HEADER_ROW + 1; rowNumber <= LAST_ROW; rowNumber += 1) {
  STOCK_COLUMNS.forEach((_, index) => {
    const cell = sheet.getRow(rowNumber).getCell(index + 1)
    cell.font = FONT
    cell.border = BORDER
    // Tên và mã giữ dạng chữ, để Excel không đổi "0123" thành 123 hay "1-2" thành ngày tháng.
    if (index < 2) cell.numFmt = '@'
  })
}
// Đặt theo cả vùng: đặt từng ô thì exceljs ghi ra hai vùng chồng nhau, Excel có thể báo file hỏng. Hàm này thiếu trong kiểu của exceljs.
const { dataValidations } = sheet as unknown as { dataValidations: { add(range: string, validation: ExcelJS.DataValidation): void } }
for (const [column, validation] of Object.entries(validations)) {
  dataValidations.add(`${column}${STOCK_HEADER_ROW + 1}:${column}${LAST_ROW}`, validation)
}
const example = sheet.getRow(STOCK_HEADER_ROW + 1)
const exampleValues = ['VÍ DỤ - xóa dòng này', null, 'Gin', 'ml', 'Chai', 700, 'Có', 'Mỗi ca', 3]
exampleValues.forEach((value, index) => {
  const cell = example.getCell(index + 1)
  cell.value = value
  cell.fill = solid('FFFFF2CC')
  cell.font = { ...FONT, italic: true }
})
sheet.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `${STOCK_HEADER_ROW}:${STOCK_HEADER_ROW}` }

const guide = workbook.addWorksheet('Hướng dẫn', { views: [{ state: 'frozen', ySplit: 1 }] })
guide.getColumn(1).width = 26
guide.getColumn(2).width = 100
const guideRows: [string, string][] = [
  ['Tên hàng', 'Bắt buộc. Ghi cả dung tích, ví dụ “Gin Bombay 700ml”. Ba quán ghi cùng một tên thì Tổng kho tự cộng chung.'],
  ['Mã hàng', 'Nên để trống, hệ thống tự tạo từ tên: “Gin Bombay 700ml” thành GIN-BOMBAY-700ML. Chỉ tự ghi khi hai mặt hàng bị trùng mã; dùng chữ không dấu, số và dấu gạch, tối đa 40 ký tự.'],
  ['Nhóm hàng', 'Bắt buộc. Chọn trong danh sách hoặc tự gõ. Hàng cùng nhóm ghi giống hệt nhau.'],
  ['Đơn vị gốc', 'Bắt buộc. ml cho đồ lỏng, g cho đồ cân, cái cho đồ đếm từng cái.'],
  ['Đơn vị đếm', 'Bắt buộc. Thứ thủ kho cầm lên đếm: Chai, Lon, Túi…'],
  ['Dung tích một đơn vị', 'Bắt buộc. Một đơn vị đếm có bao nhiêu ml, g hoặc cái. Chỉ ghi số: chai 700 ml ghi 700, túi 1 kg ghi 1000.'],
  ['Đếm phần mười', 'Bắt buộc. Có: chai đang mở được ước 0,1 đến 0,9 (hợp với rượu, siro). Không: chỉ đếm số nguyên (hợp với lon, bia chai).'],
  ['Nhịp đếm', 'Bắt buộc. Mỗi ca cho hàng đắt, Mỗi tuần cho phần còn lại.'],
  ['Mức tối thiểu', 'Có thể để trống. Tính theo đơn vị đếm: ghi 3 thì khi còn 3 chai trở xuống, app báo “Sắp hết”.'],
  ['VAT (%)', 'Có thể để trống. Chỉ ghi khi Kế toán đã chốt mức của mặt hàng: ghi 8 hoặc 10. Để trống thì theo mức chung của quán. Người nạp file cần quyền khai mức VAT.'],
  ['Dòng ví dụ', 'Xóa cả dòng 6 trước khi gửi. Còn dòng này thì file bị từ chối.'],
  ['Khi file có lỗi', 'Hệ thống báo hết lỗi theo số dòng Excel và không nạp dòng nào. Sửa xong gửi lại là được.'],
]
guide.addRow(['Cột', 'Cách điền'])
guide.addRows(guideRows)
guide.addRow([])
guide.addRow(['Vài dòng mẫu'])
const samplesAt = guide.rowCount
for (const sample of [
  'Gin Bombay 700ml | (trống) | Gin | ml | Chai | 700 | Có | Mỗi ca | 3',
  'Tonic Schweppes lon 330ml | (trống) | Nước ngọt | ml | Lon | 330 | Không | Mỗi tuần | 24',
  'Đường trắng 1kg | (trống) | Đồ khô | g | Túi | 1000 | Có | Mỗi tuần | 2',
  'Ống hút giấy gói 100 | (trống) | Vật tư | cái | Gói | 100 | Không | Mỗi tuần | (trống)',
]) guide.addRow([null, sample])
guide.eachRow((row, rowNumber) => {
  row.eachCell((cell, column) => {
    cell.font = { ...FONT, bold: column === 1 || rowNumber === 1 }
    cell.alignment = { vertical: 'top', wrapText: true }
  })
  // Excel không tự giãn dòng của file do máy tạo ra, nên đặt sẵn chiều cao cho đoạn dài.
  const length = row.getCell(2).text.length
  if (rowNumber < samplesAt) row.height = length > 105 ? 32 : 18
})
guide.getRow(1).eachCell((cell) => {
  cell.fill = solid('FF1F4E78')
  cell.font = { ...FONT, bold: true, color: { argb: 'FFFFFFFF' } }
})

const target = fileURLToPath(new URL('../../docs/mau-danh-muc-kho.xlsx', import.meta.url))
await workbook.xlsx.writeFile(target)
console.log(`Đã tạo ${target}`)
