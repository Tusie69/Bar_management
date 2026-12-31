/**
 * File chi tiết của iPOS (danh sách hoá đơn kèm món) thành món của từng bill, chỉ của MỘT quán.
 *
 * Mỗi bill là một dòng đầu có `Mã hoá đơn`, rồi tới các dòng món không có mã. Mã ở đây bị iPOS rút còn `#` và 5 ký tự cuối.
 * Đọc theo tên cột; các cột tên khách, số điện thoại, địa chỉ, ghi chú, nhân viên và voucher không bao giờ được đọc tới.
 */
import { clean, dateOf, fail, minutesOf, storeRows, VENUE_OFFSET_MS } from './d07.js'
import { assertLinesMatch, cleanText, type BillLines } from './item-lines.js'

export type DetailBill = Omit<BillLines, 'code'> & { shortCode: string; closedAt: Date }

const COLUMNS = {
  code: 'Mã hoá đơn', dateOut: 'Ngày ra', timeOut: 'Giờ ra', name: 'Tên hàng', quantity: 'Số lượng', unit: 'Đơn vị', price: 'Đơn giá',
  amount: 'Thành tiền', fee: 'Phí dịch vụ',
  // Số âm. Cột `Giảm giá` là phần giảm riêng của món, đã trừ sẵn trong `Thành tiền`, nên không dùng.
  discount: 'Chiết khấu thanh toán',
  // Không phải `Tổng tiền`: cột đó là tổng tiền món.
  total: 'Tổng hóa đơn',
} as const
type Field = keyof typeof COLUMNS

export function parseDetail(bytes: Buffer, storeId: string): DetailBill[] {
  const rows = storeRows(bytes, storeId)
  const headerIndex = rows.findIndex((row) => row.some((cell) => clean(cell) === COLUMNS.code))
  const header = (rows[headerIndex] ?? []).map(clean)
  if (!header.includes(COLUMNS.name)) throw fail('IPOS_WRONG_REPORT', 'Đây không phải file chi tiết có món. File D07 thì tải ở nút Tải file D07.')
  const position = Object.fromEntries((Object.keys(COLUMNS) as Field[]).map((field) => {
    const index = header.indexOf(COLUMNS[field])
    if (index < 0) throw fail('IPOS_COLUMN_MISSING', `File thiếu cột “${COLUMNS[field]}”.`)
    return [field, index]
  })) as Record<Field, number>

  const bills: DetailBill[] = []
  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index]!
    const line = index + 1
    const text = (field: Field) => clean(row[position[field]])
    const whole = (field: Field): number => {
      const cell = row[position[field]]
      const value = cell === null || cell === undefined || cell === '' ? 0 : typeof cell === 'number' ? cell : NaN
      if (!Number.isSafeInteger(value) || (value < 0 && field !== 'discount')) {
        throw fail('IPOS_BAD_VALUE', `Dòng ${line}: cột “${COLUMNS[field]}” không hợp lệ.`, line)
      }
      return value
    }
    if (text('code') !== '') {
      const shortCode = /^#([\x21-\x7e]{5})$/.exec(text('code'))?.[1]
      const [, day, month, year] = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text('dateOut')) ?? []
      const date = day ? dateOf(day, month!, year!) : null
      const minutes = minutesOf(text('timeOut'))
      if (!shortCode || date === null || minutes === null) throw fail('IPOS_BAD_VALUE', `Dòng ${line}: mã hoá đơn, ngày hoặc giờ không hợp lệ.`, line)
      bills.push({
        shortCode, closedAt: new Date(Date.parse(`${date}T00:00:00Z`) - VENUE_OFFSET_MS + minutes * 60_000),
        feeVnd: whole('fee'), discountVnd: Math.abs(whole('discount')), totalVnd: whole('total'), lines: [],
      })
      continue
    }
    if (text('name') === '') {
      // Dòng tiêu đề phụ của iPOS. Có số lượng hay tiền mà không có tên thì là dữ liệu hỏng.
      if (text('quantity') === '' && text('amount') === '') continue
      throw fail('IPOS_BAD_VALUE', `Dòng ${line}: món không có tên.`, line)
    }
    const bill = bills.at(-1)
    if (!bill) throw fail('IPOS_BAD_VALUE', `Dòng ${line}: món không thuộc hoá đơn nào.`, line)
    bill.lines.push({
      lineNo: bill.lines.length + 1, itemCode: '', itemName: cleanText(text('name'), 160), groupName: null, unit: cleanText(text('unit'), 40) || null,
      quantity: whole('quantity'), unitPriceVnd: whole('price'), amountVnd: whole('amount'),
    })
  }
  if (!bills.length) throw fail('IPOS_NO_BILLS', 'File không có hoá đơn nào của quán bạn.')
  assertLinesMatch(bills.map((bill) => ({ ...bill, code: `#${bill.shortCode}` })))
  return bills
}
