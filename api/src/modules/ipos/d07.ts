/**
 * Báo cáo iPOS "D07 - Bảng kê chi tiết hoá đơn bán hàng" thành danh sách bill đã kiểm của MỘT quán.
 *
 * iPOS xuất hai kiểu: file một ngày và file nhiều ngày, khác tên cột và khác dòng đầu. Đọc theo tên cột nên nhận cả hai.
 * Tên khách, số điện thoại, nhân viên, ghi chú và voucher không bao giờ rời khỏi file này; sheet của quán khác không được mở.
 */
import { AppError } from '../../errors/app-error.js'
import { openXlsx, type Cell } from './xlsx-reader.js'

export type IposMethod = 'CASH' | 'BANK_TRANSFER' | 'CARD' | 'OTHER'
export interface IposBill {
  /** `Mã hoá đơn`. `Số hoá đơn` có lặp trong tháng nên không dùng làm khoá. */
  code: string
  /** Đêm bán theo iPOS: 15:00 đến 14:59 hôm sau. */
  night: string
  openedAt: Date | null
  /** Cắt về phút, vì file một ngày không có giây. */
  closedAt: Date
  table: string
  method: IposMethod
  grossVnd: number
  discountVnd: number
  serviceFeeVnd: number
  taxVnd: number
  totalVnd: number
}
export interface D07File {
  bills: IposBill[]
  period: { from: string; to: string; source: 'TITLE' | 'FILE_NAME' | 'BILLS' }
  /** Hình thức trả app chưa biết, đã xếp vào `OTHER`. */
  unknownMethods: string[]
}

const DAY_MS = 86_400_000
export const VENUE_OFFSET_MS = 7 * 3_600_000
/** iPOS cắt ngày lúc 15:00. */
export const IPOS_CUTOFF_MS = 15 * 3_600_000

const METHODS: Readonly<Record<string, IposMethod>> = {
  'tiền mặt': 'CASH', transfer: 'BANK_TRANSFER', atm: 'CARD', visa: 'CARD', master: 'CARD',
}

export const fail = (code: string, message: string, row?: number) => new AppError(422, code, message, row === undefined ? undefined : { row })

export const nightOf = (instant: Date): string =>
  new Date(instant.getTime() + VENUE_OFFSET_MS - IPOS_CUTOFF_MS).toISOString().slice(0, 10)

const COLUMNS = {
  code: ['Mã hoá đơn'],
  number: ['Số HĐ', 'Số hoá đơn'],
  date: ['Ngày chứng từ'],
  timeIn: ['Giờ vào'],
  timeOut: ['Giờ ra'],
  table: ['Bàn'],
  method: ['PTTT'],
  gross: ['Thanh toán trước giảm giá'],
  discount: ['Giảm giá'],
  commission: ['Chiết khấu'],
  voucher: ['Phiếu GG', 'Phiếu giảm giá'],
  fee: ['Phí dịch vụ'],
  tax: ['Thuế'],
  total: ['Tổng tiền'],
} as const
type Field = keyof typeof COLUMNS

export const clean = (cell: Cell | undefined) => (cell === null || cell === undefined ? '' : String(cell).normalize('NFC').trim().replace(/\s+/g, ' '))

export function dateOf(day: string, month: string, year: string): string | null {
  const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  const time = Date.parse(`${iso}T00:00:00Z`)
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === iso ? iso : null
}
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)

function periodIn(text: string, pattern: RegExp, lastDayOffset: number): { from: string; to: string } | null {
  const found = pattern.exec(text)
  if (!found) return null
  const [, d1, m1, y1, d2, m2, y2] = found as unknown as string[]
  const from = dateOf(d1!, m1!, y1!)
  const end = dateOf(d2!, m2!, y2!)
  const to = end && addDays(end, lastDayOffset)
  return from && to && from <= to ? { from, to } : null
}
/** Tiêu đề ghi tới 14:59 của ngày hôm sau, nên đêm cuối là ngày trước đó. */
const TITLE = /(\d{1,2})\/(\d{1,2})\/(\d{4}) 15:00 đến (\d{1,2})\/(\d{1,2})\/(\d{4}) 14:59/
const FILE_NAME = /^d07-(\d{2})-(\d{2})-(\d{4})-to-(\d{2})-(\d{2})-(\d{4})(?!\d)/i

/** Các dòng của đúng một cửa hàng. */
export function storeRows(bytes: Buffer, storeId: string): Cell[][] {
  const file = openXlsx(bytes)
  const sheetName = file.sheetNames.find((name) => name.trim().startsWith(`${storeId}-`))
  if (sheetName === undefined) throw fail('IPOS_STORE_MISSING', 'File này không có dữ liệu của quán bạn. Hãy chọn đúng cửa hàng khi xuất từ iPOS.')
  return file.rows(sheetName)
}

export function parseD07(bytes: Buffer, fileName: string, storeId: string): D07File {
  const rows = storeRows(bytes, storeId)
  const headerIndex = rows.findIndex((row) => row.some((cell) => clean(cell) === COLUMNS.code[0]))
  if (headerIndex < 0) throw fail('IPOS_WRONG_REPORT', 'Đây không phải báo cáo D07 - Bảng kê chi tiết hoá đơn bán hàng.')

  const header = rows[headerIndex]!.map(clean)
  const position = Object.fromEntries((Object.keys(COLUMNS) as Field[]).map((field) => {
    const index = header.findIndex((name) => (COLUMNS[field] as readonly string[]).includes(name))
    if (index < 0) throw fail('IPOS_COLUMN_MISSING', `File thiếu cột “${COLUMNS[field].join('” hoặc “')}”.`)
    return [field, index]
  })) as Record<Field, number>

  const bills: IposBill[] = []
  const codes = new Set<string>()
  const unknownMethods = new Set<string>()
  let footer: number | null = null

  for (let index = headerIndex + 1; index < rows.length; index += 1) {
    const row = rows[index]!
    const line = index + 1
    const text = (field: Field) => clean(row[position[field]])
    const money = (field: Field): number => {
      const cell = row[position[field]]
      const value = cell === null || cell === undefined || cell === '' ? 0 : typeof cell === 'number' ? cell : NaN
      if (!Number.isSafeInteger(value)) throw fail('IPOS_BAD_VALUE', `Dòng ${line}: cột “${header[position[field]]}” không phải số tiền chẵn đồng.`, line)
      return value
    }
    // Dòng không có số hoá đơn là dòng cộng theo nhóm hoặc dòng tổng; dòng tổng nằm cuối cùng.
    if (text('number') === '') {
      if (row.some((cell) => clean(cell) !== '')) footer = money('total')
      continue
    }
    footer = null
    const code = text('code')
    if (code === '' || code.length > 64 || !/^[\x21-\x7e]+$/.test(code)) throw fail('IPOS_BAD_VALUE', `Dòng ${line}: Mã hoá đơn trống hoặc không hợp lệ.`, line)
    if (codes.has(code)) throw fail('IPOS_DUPLICATE_CODE', `Dòng ${line}: Mã hoá đơn bị trùng trong file.`, line)
    codes.add(code)

    const [, day, month, year] = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?: |$)/.exec(text('date')) ?? []
    const date = day ? dateOf(day, month!, year!) : null
    const out = minutesOf(text('timeOut'))
    const entered = text('timeIn') === '' ? undefined : minutesOf(text('timeIn'))
    if (date === null || out === null || entered === null) throw fail('IPOS_BAD_VALUE', `Dòng ${line}: ngày hoặc giờ không hợp lệ.`, line)
    const instant = (minutes: number) => new Date(Date.parse(`${date}T00:00:00Z`) - VENUE_OFFSET_MS + minutes * 60_000)
    const closedAt = instant(out)

    const methodName = text('method')
    const method = METHODS[methodName.toLocaleLowerCase('vi')]
    if (!method) unknownMethods.add(methodName)

    const amounts = {
      grossVnd: money('gross'), discountVnd: money('discount') + money('commission') + money('voucher'),
      serviceFeeVnd: money('fee'), taxVnd: money('tax'), totalVnd: money('total'),
    }
    if (Object.values(amounts).some((value) => value < 0)) throw fail('IPOS_BAD_VALUE', `Dòng ${line}: có số tiền âm.`, line)
    if (amounts.grossVnd - amounts.discountVnd + amounts.serviceFeeVnd + amounts.taxVnd !== amounts.totalVnd) {
      throw fail('IPOS_BILL_MISMATCH', `Dòng ${line}: tiền món, giảm giá, phí và thuế cộng lại khác tổng tiền.`, line)
    }
    bills.push({
      code, night: nightOf(closedAt),
      openedAt: entered === undefined ? null : instant(entered > out ? entered - 1_440 : entered),
      closedAt, table: text('table'), method: method ?? 'OTHER', ...amounts,
    })
  }

  if (!bills.length) throw fail('IPOS_NO_BILLS', 'File không có hoá đơn nào của quán bạn.')
  if (footer === null || footer !== bills.reduce((total, bill) => total + bill.totalVnd, 0)) {
    throw fail('IPOS_TOTAL_MISMATCH', 'Cộng các hoá đơn không bằng dòng tổng của file. File có thể thiếu dòng, hãy xuất lại.')
  }

  const nights = bills.map((bill) => bill.night).sort()
  const title = periodIn(rows.slice(0, headerIndex).flat().map(clean).join(' '), TITLE, -1)
  const named = title ? null : periodIn(fileName, FILE_NAME, 0)
  const period: D07File['period'] = title ? { ...title, source: 'TITLE' }
    : named ? { ...named, source: 'FILE_NAME' } : { from: nights[0]!, to: nights.at(-1)!, source: 'BILLS' }
  assertInPeriod(bills, period)
  return { bills, period, unknownMethods: [...unknownMethods] }

  function assertInPeriod(items: readonly IposBill[], { from, to }: { from: string; to: string }): void {
    if (items.every((bill) => bill.night >= from && bill.night <= to)) return
    const outside = items.find((bill) => bill.night < from || bill.night > to)!
    const line = rows.findIndex((row, index) => index > headerIndex && clean(row[position.code]) === outside.code) + 1
    throw fail('IPOS_BILL_OUTSIDE_PERIOD', `Dòng ${line}: hoá đơn nằm ngoài khoảng ngày của file.`, line)
  }
}

/** Phút trong ngày. File dài không đệm số 0: `21:4` là 21:04. */
export function minutesOf(time: string): number | null {
  const [, hour, minute] = /^(\d{1,2}):(\d{1,2})(?::\d{1,2})?$/.exec(time) ?? []
  if (!hour || Number(hour) > 23 || Number(minute) > 59) return null
  return Number(hour) * 60 + Number(minute)
}
