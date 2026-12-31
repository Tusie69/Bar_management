/**
 * Dựng file D07 bịa theo đúng hai kiểu iPOS xuất ra.
 *
 * `SHORT` (một ngày): có dòng tiêu đề và dòng cộng theo nhóm, ô có địa chỉ, chữ nằm ở `sharedStrings`.
 * `LONG` (nhiều ngày): không tiêu đề, ô không địa chỉ, chữ nằm trong ô, ngày kèm giây, kích thước không có ở đầu mục zip.
 */
import { crc32, deflateRawSync } from 'node:zlib'

export interface FakeBill {
  code: string
  number: string
  /** Giờ Việt Nam, vd. `2030-10-24T23:15:00`. */
  out: string
  /** `HH:MM`, bỏ trống thì trùng giờ ra. */
  in?: string
  table: string
  method: string
  gross: number
  discount?: number
  fee?: number
  total?: number
}
export interface FakeStore { id: string; name: string; bills: FakeBill[] }
export interface FakeOptions {
  /** Khoảng ngày trong tiêu đề của file `SHORT`; bỏ trống thì không có tiêu đề. */
  from?: string
  to?: string
  dropColumn?: string
  /** Cộng thêm vào dòng tổng. */
  totalOff?: number
}

export const SECRETS = ['Khách Bí Mật', '0900000001', 'Ghi chú riêng', 'Nhân viên kín', 'Voucher kín']
const [GUEST, PHONE, NOTE, STAFF, VOUCHER] = SECRETS as [string, string, string, string, string]

type Value = string | number | null
type Row = Value[]

const COLUMNS = {
  SHORT: ['Mã hoá đơn', 'Số HĐ', 'Mã ca', 'Số khách', 'Nguồn', 'Khu vực', 'Ngày chứng từ', 'Giờ vào', 'Giờ ra', 'Bàn', 'PTTT',
    'Thanh toán trước giảm giá', 'Giảm giá', 'Chiết khấu(%)', 'Chiết khấu', 'Phí dịch vụ', 'Thuế', 'Phiếu GG', 'Tổng tiền', 'Tên khách',
    'Nhân viên', 'Mã voucher', 'Số điện thoại', 'Ghi chú'],
  LONG: ['Tên của hàng', 'Mã hoá đơn', 'Số hoá đơn', 'Mã ca', 'Số khách', 'Nguồn', 'Ngày chứng từ', 'Giờ vào', 'Giờ ra', 'Bàn', 'PTTT',
    'Thanh toán trước giảm giá', 'Giảm giá', 'Chiết khấu(%)', 'Chiết khấu', 'Phí dịch vụ', 'Thuế', 'Phiếu giảm giá', 'Tổng tiền', 'Tên khách',
    'Mã voucher', 'Số điện thoại', 'Ghi chú'],
} as const

const vnDate = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/')
const addDay = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
/** iPOS không đệm số 0 ở phút của file dài: 21:04 thành `21:4`. */
const loose = (time: string) => time.split(':').map(Number).join(':')

const totalOf = (bill: FakeBill) => bill.total ?? bill.gross - (bill.discount ?? 0) + (bill.fee ?? 0)

function sheetRows(kind: 'SHORT' | 'LONG', store: FakeStore, options: FakeOptions): Row[] {
  const columns = COLUMNS[kind].filter((column) => column !== options.dropColumn)
  const row = (cells: Record<string, Value>): Row => columns.map((column) => cells[column] ?? null)
  const bills = store.bills.map((bill) => {
    const time = bill.out.slice(11, 16)
    return row({
      'Tên của hàng': store.name, 'Mã hoá đơn': bill.code, 'Số HĐ': bill.number, 'Số hoá đơn': bill.number, 'Mã ca': 'CA1',
      'Số khách': 0, 'Nguồn': 'TẠI CHỖ', 'Khu vực': 'KHU',
      'Ngày chứng từ': kind === 'SHORT' ? vnDate(bill.out) : `${vnDate(bill.out)} ${time}:37`,
      'Giờ vào': kind === 'SHORT' ? bill.in ?? time : loose(bill.in ?? time), 'Giờ ra': kind === 'SHORT' ? time : loose(time),
      'Bàn': bill.table, PTTT: bill.method, 'Thanh toán trước giảm giá': bill.gross, 'Giảm giá': bill.discount ?? 0, 'Chiết khấu(%)': 0,
      'Chiết khấu': 0, 'Phí dịch vụ': bill.fee ?? 0, 'Thuế': 0, 'Phiếu GG': 0, 'Phiếu giảm giá': 0, 'Tổng tiền': totalOf(bill),
      'Tên khách': GUEST, 'Nhân viên': STAFF, 'Mã voucher': VOUCHER, 'Số điện thoại': PHONE, 'Ghi chú': NOTE,
    })
  })
  const sum = store.bills.reduce((total, bill) => total + totalOf(bill), 0)
  const footer = row({ 'Tổng tiền': sum + (options.totalOff ?? 0) })
  if (kind === 'LONG') return [[...columns], ...bills, footer]
  const title = options.from && options.to
    ? [[`Bảng kê chi tiết hoá đơn từ ${vnDate(options.from)} 15:00 đến ${vnDate(addDay(options.to))} 14:59 tại ${store.name}`]]
    : []
  return [...title, [...columns], row({ 'Nguồn': 'TẠI CHỖ', 'Tổng tiền': sum }), ...bills, ['Tổng', ...footer.slice(1)]]
}

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
const columnName = (index: number): string =>
  index < 26 ? String.fromCharCode(65 + index) : columnName(Math.floor(index / 26) - 1) + columnName(index % 26)

function sheetXml(kind: 'SHORT' | 'LONG', rows: Row[], shared: string[]): string {
  const cell = (value: Value, column: number, line: number) => {
    const at = kind === 'SHORT' ? ` r="${columnName(column)}${line}"` : ''
    // File thật của kiểu SHORT bỏ hẳn một số ô trống, nên chỉ địa chỉ mới cho biết đúng cột.
    if (value === null) return kind === 'SHORT' ? '' : '<c s="1"/>'
    if (typeof value === 'number') return `<c${at} s="1"><v>${value}</v></c>`
    if (kind === 'LONG') return `<c s="1" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`
    if (!shared.includes(value)) shared.push(value)
    return `<c${at} s="1" t="s"><v>${shared.indexOf(value)}</v></c>`
  }
  const body = rows.map((row, i) => `<row r="${i + 1}">${row.map((value, column) => cell(value, column, i + 1)).join('')}</row>`).join('')
  return `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>${body}</sheetData></worksheet>`
}

/** `streamed`: kích thước ở đầu mục để 0 và ghi sau dữ liệu, như file dài của iPOS. */
export function zip(files: readonly [string, string | Buffer][], streamed = false): Buffer {
  const parts: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const [name, text] of files) {
    const raw = Buffer.from(text)
    const data = deflateRawSync(raw)
    const path = Buffer.from(name)
    const sizes = Buffer.alloc(12)
    sizes.writeUInt32LE(crc32(raw), 0)
    sizes.writeUInt32LE(data.length, 4)
    sizes.writeUInt32LE(raw.length, 8)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(streamed ? 8 : 0, 6)
    local.writeUInt16LE(8, 8)
    if (!streamed) sizes.copy(local, 14)
    local.writeUInt16LE(path.length, 26)
    const tail = streamed ? Buffer.concat([Buffer.from([0x50, 0x4b, 7, 8]), sizes]) : Buffer.alloc(0)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(streamed ? 8 : 0, 8)
    entry.writeUInt16LE(8, 10)
    sizes.copy(entry, 16)
    entry.writeUInt16LE(path.length, 28)
    entry.writeUInt32LE(offset, 42)
    directory.push(entry, path)
    parts.push(local, path, data, tail)
    offset += local.length + path.length + data.length + tail.length
  }
  const central = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, central, end])
}

export function buildXlsx(kind: 'SHORT' | 'LONG', sheets: { name: string; rows: Row[] }[]): Buffer {
  const shared: string[] = []
  const bodies = sheets.map((sheet) => sheetXml(kind, sheet.rows, shared))
  const files: [string, string][] = [
    ['xl/workbook.xml', `<workbook><sheets>${sheets.map((sheet, i) =>
      `<sheet name="${escapeXml(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}" />`).join('\n')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<Relationships>${sheets.map((_, i) =>
      `<Relationship Id="rId${i + 1}" Type="worksheet" Target="worksheets/sheet${i + 1}.xml" />`).join('\n')}</Relationships>`],
    ...bodies.map((body, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, body]),
  ]
  if (kind === 'SHORT') files.push(['xl/sharedStrings.xml', `<sst>${shared.map((text) => `<si><t>${escapeXml(text)}</t></si>`).join('')}</sst>`])
  return zip(files, kind === 'LONG')
}

export function buildD07(kind: 'SHORT' | 'LONG', stores: FakeStore[], options: FakeOptions = {}): Buffer {
  const all = { id: '', name: 'Tất cả cửa hàng', bills: stores.flatMap((store) => store.bills) }
  return buildXlsx(kind, [
    ...stores.map((store) => ({ name: `${store.id}-${store.name}`, rows: sheetRows(kind, store, options) })),
    { name: all.name, rows: sheetRows(kind, all, options) },
  ])
}

export interface FakeDetailLine { name: string; quantity: number; price: number; amount?: number; unit?: string }
export interface FakeDetailBill {
  /** Mã đầy đủ; file chỉ ghi `#` và 5 ký tự cuối. */
  code: string
  out: string
  lines: FakeDetailLine[]
  fee?: number
  /** Giảm giá cả bill. Giảm giá riêng của món nằm sẵn trong `amount`. */
  discount?: number
  total?: number
}

/** File chi tiết: mỗi bill một dòng đầu có mã, rồi tới các dòng món không có mã; dưới tiêu đề còn một dòng tiêu đề phụ. */
export function buildDetail(stores: { id: string; name: string; bills: FakeDetailBill[] }[], options: { dropColumn?: string; orphan?: boolean } = {}): Buffer {
  const columns = ['STT', 'Cửa hàng', 'Mã ca', 'Mã hoá đơn', 'Số hoá đơn', 'Ngày vào', 'Giờ vào', 'Ngày ra', 'Giờ ra', 'Bàn', 'Tên hàng', 'Số lượng',
    'Đơn vị', 'Đơn giá', 'Thành tiền', 'Tổng tiền', 'Giảm giá', 'Phí dịch vụ', 'VAT', 'Chiết khấu thanh toán', 'Tên khách', 'SĐT', 'Ghi chú',
    'Tổng hóa đơn', 'Mã giảm giá'].filter((column) => column !== options.dropColumn)
  const row = (cells: Record<string, Value>): Row => columns.map((column) => cells[column] ?? null)
  const itemRow = (line: FakeDetailLine) => row({
    'Tên hàng': line.name, 'Số lượng': line.quantity, 'Đơn vị': line.unit ?? null, 'Đơn giá': line.price,
    // Món 0 đồng để trống ô Thành tiền.
    'Thành tiền': (line.amount ?? line.price * line.quantity) || null,
  })
  return buildXlsx('SHORT', stores.map(({ id, name, bills }) => ({
    name: `${id}-${name}`,
    rows: [
      [`Danh sách hoá đơn tại ${name}`], [...columns], row({ 'Mã giảm giá': 'Tên voucher' }),
      ...(options.orphan ? [itemRow({ name: 'Món lạc', quantity: 1, price: 1 })] : []),
      ...bills.flatMap((bill, index) => {
        const goods = bill.lines.reduce((sum, line) => sum + (line.amount ?? line.price * line.quantity), 0)
        const listed = bill.lines.reduce((sum, line) => sum + line.price * line.quantity, 0)
        return [row({
          STT: index + 1, 'Cửa hàng': name, 'Mã ca': STAFF, 'Mã hoá đơn': `#${bill.code.slice(-5)}`, 'Số hoá đơn': String(index + 1),
          'Ngày vào': vnDate(bill.out), 'Giờ vào': bill.out.slice(11, 16), 'Ngày ra': vnDate(bill.out), 'Giờ ra': bill.out.slice(11, 16), 'Bàn': 'A01',
          'Tổng tiền': goods, 'Giảm giá': listed - goods, 'Phí dịch vụ': bill.fee ?? 0, VAT: 0, 'Chiết khấu thanh toán': -(bill.discount ?? 0),
          'Tên khách': GUEST, 'SĐT': PHONE, 'Ghi chú': NOTE, 'Tổng hóa đơn': bill.total ?? goods + (bill.fee ?? 0) - (bill.discount ?? 0),
          'Mã giảm giá': VOUCHER,
        }), ...bill.lines.map(itemRow)]
      }),
    ],
  })))
}
