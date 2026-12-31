/** Bố cục file Google Sheet: cột, tên tab, công thức, định dạng. Thuần tính toán, không gọi mạng. */
import type { DailyRow } from './daily-rows.js'

export interface ReportVenue {
  organizationId: number
  venueId: number
  /** Tên trên tab và trong Tổng hợp. */
  name: string
  /** Có đêm lấy số iPOS: đêm đó có thể có tiền mà không có số khách, hoặc ngược lại. */
  ipos?: true
}

interface Column {
  header: string
  /** Vắng mặt = người nhập tay, hệ thống không bao giờ ghi. */
  key?: keyof DailyRow
  /** Không cộng dồn (Date, Note, Kiểm tra). */
  text?: true
  /** Tiêu đề trước 27/12/2026, còn trên các tab đã dựng: vẫn nhận, và đổi sang `header` ở lần ghi kế tiếp. */
  oldHeader?: string
}

export const COLUMNS: readonly Column[] = [
  { header: 'Date', key: 'businessDate', text: true },
  { header: 'Doanh thu', key: 'revenue' },
  { header: 'Tổng bill', key: 'bills' },
  { header: 'Bill MKT', key: 'marketingBills' },
  { header: 'Doanh thu MKT', key: 'marketingRevenue' },
  { header: 'Bill CĐT', key: 'shareholderBills' },
  { header: 'Doanh thu CĐT', key: 'shareholderRevenue' },
  { header: 'Bill NV', key: 'staffBills' },
  { header: 'Doanh thu NV', key: 'staffRevenue' },
  { header: 'Tổng khách', key: 'guests' },
  { header: 'Booking', key: 'bookingGuests' },
  { header: 'Walkin', key: 'walkInGuests' },
  { header: 'CĐT', key: 'shareholderGuests' },
  { header: 'Khách mời' },
  { header: 'Nhân sự', key: 'staffGuests' },
  { header: 'Khách sớm', key: 'earlyGuests' },
  { header: 'Khách muộn', key: 'lateGuests' },
  { header: 'Khách quen (O)', key: 'returningGuests' },
  { header: 'Khách lạ (N)', key: 'newGuests' },
  { header: 'Local', oldHeader: 'Khách local', key: 'localGuests' },
  { header: 'Khách NNN', oldHeader: 'Khách Foreigner', key: 'foreignGuests' },
  { header: 'NNN Á', oldHeader: 'Khách Á', key: 'asianGuests' },
  { header: 'NNN Âu', oldHeader: 'Khách Âu', key: 'europeanGuests' },
  { header: 'NNN Nga', oldHeader: 'Khách Nga', key: 'russianGuests' },
  { header: 'Doanh thu NNN', oldHeader: 'Doanh thu Foreigner', key: 'foreignRevenue' },
  { header: 'Review' },
  { header: 'Note', text: true },
  { header: 'Kiểm tra', key: 'check', text: true },
]

export const SUMMARY_TAB = 'Tổng hợp'
/** Ngày d nằm ở dòng d + 1; 31 dòng ngày ở mọi tháng nên dòng tổng luôn cố định. */
const LAST_DAY_ROW = 32
const TOTAL_ROW = 33
const WEEK_HEADER_ROW = 35

export function columnLetter(index: number): string {
  let letters = ''
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters
  }
  return letters
}

const letterOf = (header: string): string => columnLetter(COLUMNS.findIndex((column) => column.header === header))

/** Chữ cột của từng tiêu đề trong một tab. */
type Letters = (header: string) => string

/** Theo hàng tiêu đề đang có trên tab, vì người dùng có thể đã dời cột. Nhận cả tiêu đề cũ. */
export function headerLetters(tab: string, headerRow: unknown[] | undefined): Letters {
  const headers = cellsOf(headerRow)
  return (header) => {
    const oldHeader = COLUMNS.find((column) => column.header === header)?.oldHeader
    const found = headers.flatMap((name, index) => (name === header || (oldHeader && name === oldHeader) ? [index] : []))
    const [at] = found
    if (at === undefined) throw new Error(`Tab "${tab}": không thấy cột "${header}".`)
    if (found.length > 1) throw new Error(`Tab "${tab}": cột "${header}" bị lặp.`)
    return columnLetter(at)
  }
}

/** Số ngày của Google Sheets, đếm từ 30/12/1899. */
export function sheetSerial(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / 86_400_000 + 25_569
}

/** `month` dạng "2026-12"; tên tab theo mẫu cũ: "T12.2026 Blank". */
export function tabName(month: string, venue: ReportVenue): string {
  return `T${month.slice(5, 7)}.${month.slice(0, 4)} ${venue.name}`
}

export function monthDates(month: string): { from: string; to: string } {
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))
  return { from: `${month}-01`, to: last.toISOString().slice(0, 10) }
}

export function previousMonth(month: string): string {
  return new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7)
}

const quoted = (tab: string): string => `'${tab.replaceAll("'", "''")}'`

/**
 * Các tuần thứ Hai–Chủ nhật có Chủ nhật nằm trong tháng. Tuần vắt tháng lấy thêm ngày cuối tháng trước; những ngày
 * sau Chủ nhật cuối cùng thuộc tuần đầu của tháng sau.
 */
export function weeksOf(month: string): { label: string; previousRows?: [number, number]; rows: [number, number] }[] {
  const { from, to } = monthDates(month)
  const previousLast = Number(monthDates(previousMonth(month)).to.slice(8))
  const lastDay = Number(to.slice(8))
  const firstWeekday = new Date(`${from}T00:00:00Z`).getUTCDay()
  const weeks = []
  for (let sunday = firstWeekday === 0 ? 1 : 8 - firstWeekday; sunday <= lastDay; sunday += 7) {
    const monday = sunday - 6
    const shown = (day: number): string => {
      const date = new Date(Date.parse(`${from}T00:00:00Z`) + (day - 1) * 86_400_000).toISOString()
      return `${date.slice(8, 10)}/${date.slice(5, 7)}`
    }
    weeks.push({
      label: `${shown(monday)} - ${shown(sunday)}`,
      rows: [Math.max(monday, 1) + 1, sunday + 1] as [number, number],
      ...(monday < 1 ? { previousRows: [previousLast + monday + 1, previousLast + 1] as [number, number] } : {}),
    })
  }
  return weeks
}

type Cell = string | number
/** Công thức chỉ dùng ";" để tách tham số: Google nhận dấu này ở mọi ngôn ngữ của file, dấu "," thì không. */
function cellData(value: Cell, format?: object): object {
  const entered = typeof value === 'number' ? { numberValue: value }
    : value.startsWith('=') ? { formulaValue: value } : { stringValue: value }
  return { ...(value === '' ? {} : { userEnteredValue: entered }), ...(format ? { userEnteredFormat: format } : {}) }
}

const HEADER_FORMAT = {
  textFormat: { bold: true }, backgroundColor: { red: 0.85, green: 0.92, blue: 0.83 }, wrapStrategy: 'WRAP',
}
const TOTAL_FORMAT = { textFormat: { bold: true }, numberFormat: { type: 'NUMBER', pattern: '#,##0' } }
const ALERT = { red: 0.98, green: 0.8, blue: 0.8 }

function writeRows(sheetId: number, rowIndex: number, columnIndex: number, rows: object[][]): object {
  return {
    updateCells: {
      start: { sheetId, rowIndex, columnIndex },
      rows: rows.map((values) => ({ values })),
      fields: 'userEnteredValue,userEnteredFormat',
    },
  }
}

const sumOf = (ranges: readonly string[]): string => `=IF(COUNT(${ranges.join(';')})=0;"";SUM(${ranges.join(';')}))`

/** Tô đỏ ô Kiểm tra có việc phải xem. "Số iPOS" đứng một mình chỉ là ghi chú nguồn, tô đỏ thì cả tháng đỏ rực. */
const checkCondition = (column: number): object => {
  const cell = `${columnLetter(column)}2`
  return { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: `=(${cell}<>"")*(${cell}<>"Số iPOS")>0` }] }
}

export interface ConditionalFormat {
  ranges?: { startColumnIndex?: number }[]
  booleanRule?: { condition?: { type?: string }; format?: object }
}

/** Đổi luật tô đỏ cũ (cứ có chữ là đỏ) của một tab đã dựng; luật người khác tự thêm thì để nguyên. */
export function checkRuleRequests(sheetId: number, rules: readonly ConditionalFormat[]): object[] {
  return rules.flatMap((rule, index) => {
    const column = rule.ranges?.[0]?.startColumnIndex
    if (rule.booleanRule?.condition?.type !== 'NOT_BLANK' || column === undefined) return []
    return [{ updateConditionalFormatRule: {
      sheetId, index, rule: { ...rule, booleanRule: { ...rule.booleanRule, condition: checkCondition(column) } },
    } }]
  })
}

/** Mọi lệnh dựng một tab tháng. `previousTab` chỉ truyền khi tab đó có thật, nếu không công thức tuần sẽ lỗi. */
export function monthTabRequests(sheetId: number, title: string, month: string, previousTab?: string): object[] {
  const sumRow = (label: string, formula: (letter: string) => string): object[] =>
    COLUMNS.map((column, index) => cellData(
      index === 0 ? label : column.text ? '' : formula(columnLetter(index)), TOTAL_FORMAT))
  const weekRows = weeksOf(month).map((week) => sumRow(week.label, (letter) => {
    const ranges = [`${letter}${week.rows[0]}:${letter}${week.rows[1]}`]
    if (week.previousRows && previousTab) {
      ranges.unshift(`${quoted(previousTab)}!${letter}${week.previousRows[0]}:${letter}${week.previousRows[1]}`)
    }
    return sumOf(ranges)
  }))

  const protectedRanges: object[] = []
  for (let start = 0; start < COLUMNS.length; start += 1) {
    if (!COLUMNS[start]?.key) continue
    let end = start
    while (COLUMNS[end]?.key) end += 1
    protectedRanges.push({
      addProtectedRange: {
        protectedRange: {
          range: { sheetId, startRowIndex: 0, endRowIndex: LAST_DAY_ROW, startColumnIndex: start, endColumnIndex: end },
          description: 'Cột tự động: sửa tay sẽ bị ghi đè ở lần cập nhật sau.', warningOnly: true,
        },
      },
    })
    start = end
  }
  const checkColumn = COLUMNS.length - 1
  const body = { sheetId, startRowIndex: 1, endRowIndex: LAST_DAY_ROW }
  return [
    { addSheet: { properties: {
      sheetId, title, gridProperties: { rowCount: 60, columnCount: COLUMNS.length + 2, frozenRowCount: 1, frozenColumnCount: 1 },
    } } },
    writeRows(sheetId, 0, 0, [COLUMNS.map((column) => cellData(column.header, HEADER_FORMAT))]),
    { repeatCell: {
      range: { ...body, startColumnIndex: 0, endColumnIndex: 1 },
      cell: { userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'dd/mm/yyyy' } } },
      fields: 'userEnteredFormat.numberFormat',
    } },
    { repeatCell: {
      range: { ...body, startColumnIndex: 1, endColumnIndex: COLUMNS.length - 2 },
      cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '#,##0' } } },
      fields: 'userEnteredFormat.numberFormat',
    } },
    writeRows(sheetId, TOTAL_ROW - 1, 0, [
      sumRow('Tổng', (letter) => {
        const range = `${letter}2:${letter}${LAST_DAY_ROW}`
        return `=IF(COUNT(${range})=0;"";SUM(${range}))`
      }),
    ]),
    writeRows(sheetId, WEEK_HEADER_ROW - 1, 0, [[cellData('Tổng theo tuần', HEADER_FORMAT)], ...weekRows]),
    { updateDimensionProperties: {
      range: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: COLUMNS.length },
      properties: { pixelSize: 105 }, fields: 'pixelSize',
    } },
    { updateDimensionProperties: {
      range: { sheetId, dimension: 'COLUMNS', startIndex: checkColumn - 1, endIndex: checkColumn + 1 },
      properties: { pixelSize: 260 }, fields: 'pixelSize',
    } },
    { addConditionalFormatRule: { index: 0, rule: {
      ranges: [{ ...body, startColumnIndex: checkColumn, endColumnIndex: checkColumn + 1 }],
      booleanRule: { condition: checkCondition(checkColumn), format: { backgroundColor: ALERT } },
    } } },
    ...protectedRanges,
  ]
}

type Base = 'revenue' | 'bills' | 'guests'
interface Metric {
  label: string
  /** Như `Column.oldHeader`, cho cột Hạng mục của Tổng hợp. */
  oldLabel?: string
  /** Cột của tab tháng được cộng; hoặc `formula` tính từ các dòng khác trong cùng cột Tổng hợp. */
  header?: string
  base?: Base
  formula?: (row: (label: string) => string) => string
  /** Cột Tổng cộng các quán thay vì tính lại công thức: quán chưa phân loại khách để trống thì không được lọt vào tổng. */
  sumVenues?: true
}

const REVENUE = 'Tổng doanh thu'
const BILLS = 'Tổng Bill thực tế'
const GUESTS = 'Tổng khách thực tế'
const FOREIGN_REVENUE = 'Doanh thu NNN'
const PER_DAY = 'Doanh thu TB/Ngày'
const LOCAL_REVENUE = 'Doanh thu Local (gồm khách chưa phân loại)'
const BASE_LABEL: Record<Base, string> = { revenue: REVENUE, bills: BILLS, guests: GUESTS }
/** Google Sheets coi ô "" là 0 khi chia, nên phải tự giữ ô trống: chưa có số thì không được hiện 0. */
const quotient = (top: string, bottom: string): string => `=IF(ISNUMBER(${top});IFERROR(${top}/${bottom};"");"")`
const SPEND = 'Chi tiêu TB/Khách hàng'
const divide = (top: string, bottom: string) => (row: (label: string) => string): string => quotient(row(top), row(bottom))

const METRICS: readonly Metric[] = [
  { label: REVENUE, header: 'Doanh thu' },
  { label: PER_DAY },
  { label: GUESTS, header: 'Tổng khách' },
  { label: BILLS, header: 'Tổng bill' },
  { label: SPEND, formula: divide(REVENUE, GUESTS) },
  { label: 'Bill MKT (wk/hl/page)', header: 'Bill MKT', base: 'bills' },
  { label: 'Doanh thu MKT (wk/hl/page)', header: 'Doanh thu MKT', base: 'revenue' },
  { label: 'Bill CĐT', header: 'Bill CĐT', base: 'bills' },
  { label: 'Doanh thu CĐT', header: 'Doanh thu CĐT', base: 'revenue' },
  { label: 'Bill NV', header: 'Bill NV', base: 'bills' },
  { label: 'Doanh thu NV', header: 'Doanh thu NV', base: 'revenue' },
  { label: 'Số lượng khách mời', header: 'Khách mời' },
  { label: 'Khách Walkin', header: 'Walkin', base: 'guests' },
  { label: 'Khách Booking/hotline', header: 'Booking', base: 'guests' },
  { label: 'Khách chủ đầu tư', header: 'CĐT', base: 'guests' },
  { label: 'Khách của nhân sự', header: 'Nhân sự', base: 'guests' },
  { label: 'Khách sớm', header: 'Khách sớm', base: 'guests' },
  { label: 'Khách muộn', header: 'Khách muộn', base: 'guests' },
  { label: 'Khách quen (O)', header: 'Khách quen (O)', base: 'guests' },
  { label: 'Khách lạ (N)', header: 'Khách lạ (N)', base: 'guests' },
  { label: 'Khách NNN', oldLabel: 'Khách Foreigner', header: 'Khách NNN', base: 'guests' },
  { label: 'NNN Á', oldLabel: 'Khách Á', header: 'NNN Á', base: 'guests' },
  { label: 'NNN Âu', oldLabel: 'Khách Âu', header: 'NNN Âu', base: 'guests' },
  { label: 'NNN Nga', oldLabel: 'Khách Nga', header: 'NNN Nga', base: 'guests' },
  { label: FOREIGN_REVENUE, oldLabel: 'Doanh thu Foreigner', header: 'Doanh thu NNN', base: 'revenue' },
  { label: 'Chi tiêu TB NNN', oldLabel: 'Chi tiêu TB Foreigner', formula: divide(FOREIGN_REVENUE, 'Khách NNN') },
  { label: 'Local', oldLabel: 'Khách local', header: 'Local', base: 'guests' },
  { label: LOCAL_REVENUE, base: 'revenue', sumVenues: true },
  { label: 'Review', header: 'Review' },
]

const METRIC_FIRST_ROW = 3
const rowOf = (label: string): number => METRIC_FIRST_ROW + METRICS.findIndex((metric) => metric.label === label)

/**
 * Tiền và khách của những ngày có cả hai số. Lấy tổng chia tổng thì đêm iPOS chưa ghi khách làm chi tiêu mỗi khách cao vọt.
 */
function pairedDays(tab: string, letters: Letters): { revenue: string; guests: string } {
  const [revenue, guests] = ['Doanh thu', 'Tổng khách'].map((header) => {
    const letter = letters(header)
    return `${quoted(tab)}!${letter}2:${letter}${LAST_DAY_ROW}`
  }) as [string, string]
  const both = [revenue, guests].map((range) => `ISNUMBER(${range})*(${range}>0)`).join('*')
  return { revenue: `SUMPRODUCT(${both};${revenue})`, guests: `SUMPRODUCT(${both};${guests})` }
}

/** Ô "Chi tiêu TB/Khách hàng" của từng quán rồi ô Tổng. `cell` cho địa chỉ ô của một hạng mục ở cột thứ mấy trong khối. */
function spendFormulas(
  month: string, venues: readonly ReportVenue[], cell: BlockCell,
  lettersOf: (tab: string) => Letters,
): string[] {
  const parts = venues.map((venue, offset) => {
    const [revenue, guests] = [cell(offset, REVENUE), cell(offset, GUESTS)]
    if (!venue.ipos) return { formula: quotient(revenue, guests), revenue, guests: `IF(ISNUMBER(${revenue});N(${guests});0)` }
    const tab = tabName(month, venue)
    const paired = pairedDays(tab, lettersOf(tab))
    return { formula: `=IF(ISNUMBER(${revenue});IFERROR(${paired.revenue}/${paired.guests};"");"")`, ...paired }
  })
  const total = cell(venues.length, REVENUE)
  const sum = (key: 'revenue' | 'guests') => `SUM(${parts.map((part) => part[key]).join(';')})`
  return [
    ...parts.map((part) => part.formula),
    venues.some((venue) => venue.ipos)
      ? `=IF(ISNUMBER(${total});IFERROR(${sum('revenue')}/${sum('guests')};"");"")` : quotient(total, cell(venues.length, GUESTS)),
  ]
}

/**
 * Doanh thu (hoặc số bill) của những đêm đã chia được nguồn, tức đêm lấy số app. iPOS không cho biết bill nào của MKT, CĐT, NV hay
 * khách NNN; chia cho cả tiền iPOS thì mọi tỉ trọng tụt xuống mà không ai bán kém đi.
 */
function classifiedPart(base: 'revenue' | 'bills', tab: string, letters: Letters): string {
  const range = (header: string) => `${quoted(tab)}!${letters(header)}2:${letters(header)}${LAST_DAY_ROW}`
  return `SUMPRODUCT(ISNUMBER(${range('Bill MKT')})*1;${range(base === 'revenue' ? 'Doanh thu' : 'Tổng bill')})`
}

/** Địa chỉ ô của một hạng mục ở cột thứ mấy trong khối tháng. */
type BlockCell = (offset: number, label: string) => string

function shareFormula(
  metric: Metric, month: string, venues: readonly ReportVenue[], cell: BlockCell, lettersOf: (tab: string) => Letters,
): string {
  const { base, label } = metric
  if (!base) return ''
  const top = cell(venues.length, label)
  if (base === 'guests' || !venues.some((venue) => venue.ipos)) return quotient(top, cell(venues.length, BASE_LABEL[base]))
  const parts = venues.map((venue, offset) => {
    const tab = tabName(month, venue)
    return venue.ipos ? classifiedPart(base, tab, lettersOf(tab)) : cell(offset, BASE_LABEL[base])
  })
  return quotient(top, `SUM(${parts.join(';')})`)
}

function localRevenueFormula(
  month: string, venue: ReportVenue, offset: number, cell: BlockCell, lettersOf: (tab: string) => Letters,
): string {
  const foreign = cell(offset, FOREIGN_REVENUE)
  const tab = tabName(month, venue)
  const all = venue.ipos ? classifiedPart('revenue', tab, lettersOf(tab)) : cell(offset, REVENUE)
  return `=IF(ISNUMBER(${foreign});${all}-${foreign};"")`
}

/** Dựng tab Tổng hợp. Múi giờ và tự tính lại mỗi phút là để ô "Cập nhật lúc" đổi đỏ đúng lúc. */
export function summaryTabRequests(sheetId: number): object[] {
  return [
    { updateSpreadsheetProperties: {
      properties: { timeZone: 'Asia/Ho_Chi_Minh', autoRecalc: 'MINUTE' }, fields: 'timeZone,autoRecalc',
    } },
    { addSheet: { properties: {
      sheetId, title: SUMMARY_TAB, index: 0,
      gridProperties: { rowCount: 60, columnCount: 26, frozenRowCount: 2, frozenColumnCount: 1 },
    } } },
    writeRows(sheetId, 0, 0, [
      [cellData('', { ...HEADER_FORMAT, numberFormat: { type: 'DATE_TIME', pattern: '"Cập nhật lúc "dd/mm/yyyy hh:mm' } })],
      [cellData('Hạng mục', HEADER_FORMAT)],
      ...METRICS.map((metric) => [cellData(metric.label)]),
    ]),
    { updateDimensionProperties: {
      range: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 },
      properties: { pixelSize: 290 }, fields: 'pixelSize',
    } },
    { addConditionalFormatRule: { index: 0, rule: {
      ranges: [{ sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 1 }],
      booleanRule: {
        condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: '=NOW()-$A$1>1/24' }] },
        format: { backgroundColor: ALERT },
      },
    } } },
  ]
}

const monthTitle = (month: string): string => `Tháng ${Number(month.slice(5, 7))}/${month.slice(0, 4)}`

function monthOfTitle(title: unknown): string | null {
  const [, month = '', year = ''] = /^Tháng (\d{1,2})\/(\d{4})$/.exec(textOf(title)) ?? []
  return year ? `${year}-${month.padStart(2, '0')}` : null
}

/** Cột để đặt khối của `month`: trước khối đầu tiên của tháng lớn hơn, không có thì sau ô cuối. `head` là hàng 1 của Tổng hợp. */
export function summaryInsertColumn(head: readonly unknown[], month: string): number {
  const later = head.findIndex((title) => (monthOfTitle(title) ?? '') > month)
  return later < 0 ? Math.max(1, head.length) : later
}

/** Khối một tháng trong Tổng hợp: mỗi quán một cột, rồi Tổng và Tỉ trọng. */
export function summaryMonthRequests(
  sheetId: number, startColumn: number, month: string, venues: readonly ReportVenue[],
): object[] {
  const width = venues.length + 2
  const totalColumn = startColumn + venues.length
  const daysOf = (venue: ReportVenue): string => {
    const letter = letterOf('Doanh thu')
    return `COUNT(${quoted(tabName(month, venue))}!${letter}2:${letter}${LAST_DAY_ROW})`
  }
  const number = { numberFormat: { type: 'NUMBER', pattern: '#,##0' } }
  const cell: BlockCell = (offset, label) => `${columnLetter(startColumn + offset)}${rowOf(label)}`
  const spend = spendFormulas(month, venues, cell, () => letterOf)
  const rows = METRICS.map((metric, index) => {
    const sheetRow = METRIC_FIRST_ROW + index
    const inColumn = (column: number) => (label: string): string => `${columnLetter(column)}${rowOf(label)}`
    const revenueCell = (column: number): string => inColumn(column)(REVENUE)
    const venueCells = venues.map((venue, offset) => {
      const column = startColumn + offset
      if (metric.label === SPEND) return spend[offset] ?? ''
      if (metric.label === PER_DAY) return quotient(revenueCell(column), daysOf(venue))
      if (metric.label === LOCAL_REVENUE) return localRevenueFormula(month, venue, offset, cell, () => letterOf)
      if (metric.formula) return metric.formula(inColumn(column))
      return `=${quoted(tabName(month, venue))}!${letterOf(metric.header ?? '')}${TOTAL_ROW}`
    })
    const range = `${columnLetter(startColumn)}${sheetRow}:${columnLetter(totalColumn - 1)}${sheetRow}`
    const total = metric.label === SPEND ? spend[venues.length] ?? '' : metric.label === PER_DAY
      ? quotient(revenueCell(totalColumn), `MAX(${venues.map(daysOf).join(';')})`)
      : metric.header || metric.sumVenues ? `=IF(COUNT(${range})=0;"";SUM(${range}))` : metric.formula?.(inColumn(totalColumn)) ?? ''
    const share = shareFormula(metric, month, venues, cell, () => letterOf)
    return [
      ...[...venueCells, total].map((value) => cellData(value, number)),
      cellData(share, { numberFormat: { type: 'PERCENT', pattern: '0.0%' } }),
    ]
  })
  const title = monthTitle(month)
  return [writeRows(sheetId, 0, startColumn, [
    Array.from({ length: width }, () => cellData(title, HEADER_FORMAT)),
    [...venues.map((venue) => venue.name), 'Tổng', 'Tỉ trọng'].map((name) => cellData(name, HEADER_FORMAT)),
    ...rows,
  ])]
}

/** Ghi một ô công thức, giữ nguyên định dạng đang có. */
const formulaCell = (sheetId: number, rowIndex: number, columnIndex: number, formula: string): object => ({
  updateCells: { start: { sheetId, rowIndex, columnIndex }, rows: [{ values: [cellData(formula)] }], fields: 'userEnteredValue' },
})

export const WEEK_LABEL_CELL = `A${WEEK_HEADER_ROW + 1}:A${WEEK_HEADER_ROW + 1}`

/** Tháng của một tab do hệ thống dựng: "T11.2026 MID9" ra "2026-11". */
export const monthOfTab = (tab: string): string => `${tab.slice(4, 8)}-${tab.slice(1, 3)}`

interface TabHead { tab: string; headers: unknown[] | undefined }

/**
 * Ghi lại dòng tuần đầu của một tab đã dựng, để tuần vắt tháng lấy được ngày của tab tháng trước vừa dựng thêm. Các tuần khác nằm
 * gọn trong tab nên không cần. Ném lỗi khi dòng đó không còn là tuần đầu.
 */
export function firstWeekRequests(sheetId: number, { tab, headers }: TabHead, label: unknown, previous: TabHead): object[] {
  const [week] = weeksOf(monthOfTab(tab))
  if (!week?.previousRows) return []
  if (textOf(label) !== week.label) {
    throw new Error(`Tab "${tab}": dòng ${WEEK_HEADER_ROW + 1} không còn là tuần ${week.label}, chưa làm mới công thức tuần.`)
  }
  const [own, before] = [headerLetters(tab, headers), headerLetters(previous.tab, previous.headers)]
  const names = cellsOf(headers)
  const { rows, previousRows } = week
  return COLUMNS.flatMap((column) => {
    // Cột nhập tay có thể đã bị người dùng xoá; cột tự động mà mất thì `headerLetters` báo lỗi.
    if (column.text || (!column.key && !names.includes(column.header))) return []
    const [letter, old] = [own(column.header), before(column.header)]
    return [formulaCell(sheetId, WEEK_HEADER_ROW, names.findIndex((_, index) => columnLetter(index) === letter), sumOf([
      `${quoted(previous.tab)}!${old}${previousRows[0]}:${old}${previousRows[1]}`, `${letter}${rows[0]}:${letter}${rows[1]}`,
    ]))]
  })
}

/** Trong khối của một tháng đã dựng, ghi lại các ô mà số iPOS làm đổi công thức: chi tiêu mỗi khách, doanh thu Local, tỉ trọng doanh thu và bill. */
export function iposFormulaRequests(
  sheetId: number, month: string, venues: readonly ReportVenue[],
  { head, names, labels }: { head: unknown[]; names: unknown[]; labels: unknown[][] }, lettersOf: (tab: string) => Letters,
): object[] {
  const inBlock = head.flatMap((title, index) => (monthOfTitle(title) === month ? [index] : []))
  const columns = [...venues.map((venue) => venue.name), 'Tổng', 'Tỉ trọng'].map((name) => {
    const at = inBlock.find((index) => textOf(names[index]) === name)
    if (at === undefined) throw new Error(`Tổng hợp, ${monthTitle(month)}: không thấy cột "${name}", chưa làm mới công thức.`)
    return at
  })
  const rowFor = (label: string): number => {
    const at = labels.findIndex(([cell]) => textOf(cell) === label)
    if (at < 0) throw new Error(`Tổng hợp: không thấy hạng mục "${label}", chưa làm mới công thức.`)
    return at
  }
  const cell: BlockCell = (offset, label) => `${columnLetter(columns[offset] ?? 0)}${rowFor(label) + 1}`
  const formulas = spendFormulas(month, venues, cell, lettersOf)
  const has = (label: string) => labels.some(([name]) => textOf(name) === label)
  // Dòng người dùng đã xoá thì không có gì để làm mới.
  const shares = !venues.some((venue) => venue.ipos) ? [] : METRICS
    .filter(({ base, label }) => (base === 'revenue' || base === 'bills') && has(label))
    .map((metric) => formulaCell(
      sheetId, rowFor(metric.label), columns[venues.length + 1] ?? 0, shareFormula(metric, month, venues, cell, lettersOf)))
  const locals = !has(LOCAL_REVENUE) || !has(FOREIGN_REVENUE) ? [] : venues.flatMap((venue, offset) => (venue.ipos
    ? [formulaCell(sheetId, rowFor(LOCAL_REVENUE), columns[offset] ?? 0, localRevenueFormula(month, venue, offset, cell, lettersOf))] : []))
  return [...shares, ...locals, ...formulas.flatMap((formula, offset) => (
    offset < venues.length && !venues[offset]?.ipos ? [] : [formulaCell(sheetId, rowFor(SPEND), columns[offset] ?? 0, formula)]))]
}

/** Tháng của mọi khối trong Tổng hợp. */
export const summaryMonths = (head: readonly unknown[]): string[] =>
  [...new Set(head.map(monthOfTitle))].filter((month) => month !== null)

/** Vùng đọc trước khi ghi: tiêu đề và cột ngày. */
export const readRange = (tab: string): string => `${quoted(tab)}!A1:AZ${LAST_DAY_ROW}`

export interface ValueRange {
  range: string
  values: Cell[][]
}

/** Ô chữ của sheet; số, ô trống ra chuỗi rỗng. */
const textOf = (cell: unknown): string => (typeof cell === 'string' ? cell.trim() : '')

function cellsOf(row: unknown[] | undefined): string[] {
  return (row ?? []).map((value) => String(value).trim())
}

/**
 * Các ô tiêu đề còn chữ cũ, đổi tại chỗ: không dời cột, công thức và ô nhập tay giữ nguyên. Tab đã có sẵn cột mang
 * tên mới thì bỏ qua cột đó, vì đổi nữa sẽ thành hai cột trùng tên.
 */
export function renamedHeaders(tab: string, headerRow: unknown[] | undefined): ValueRange[] {
  const headers = cellsOf(headerRow)
  return COLUMNS.flatMap(({ header, oldHeader }) => {
    const at = oldHeader ? headers.indexOf(oldHeader) : -1
    if (at < 0 || headers.includes(header)) return []
    return [{ range: `${quoted(tab)}!${columnLetter(at)}1`, values: [[header]] }]
  })
}

/** Như `renamedHeaders`, cho cột Hạng mục (cột A) của Tổng hợp. */
export function renamedSummaryLabels(labelColumn: unknown[][]): ValueRange[] {
  return labelColumn.flatMap((row, index) => {
    const current = typeof row[0] === 'string' ? row[0].trim() : ''
    const metric = METRICS.find(({ oldLabel }) => oldLabel === current)
    return metric ? [{ range: `${quoted(SUMMARY_TAB)}!A${index + 1}`, values: [[metric.label]] }] : []
  })
}

/** Tab tháng do hệ thống dựng, kể cả tháng không ghi trong lần chạy này. */
export function isMonthTab(title: string, venues: readonly ReportVenue[]): boolean {
  return venues.some((venue) => /^T\d{2}\.\d{4} /.test(title) && title.slice(9) === venue.name)
}

/**
 * Các vùng cần ghi, tìm cột theo tiêu đề đang có trên sheet. Ném lỗi khi thiếu cột hoặc cột Date bị xê dịch: ghi tiếp
 * lúc đó là ghi lệch số, hoặc để số ngày này nằm cạnh Review của ngày khác. Nhận cả tiêu đề cũ (`oldHeader`).
 */
export function valueRanges(tab: string, current: unknown[][], rows: readonly DailyRow[]): ValueRange[] {
  const headers = cellsOf(current[0])
  const dateIndex = headers.indexOf('Date')
  rows.forEach((row, index) => {
    const shown = dateIndex < 0 ? '' : current[index + 1]?.[dateIndex] ?? ''
    if (shown !== '' && shown !== sheetSerial(row.businessDate)) {
      throw new Error(`Tab "${tab}": dòng ${index + 2} không còn là ngày ${row.businessDate}, có thể đã bị chèn hoặc sắp xếp lại.`)
    }
  })
  return COLUMNS.flatMap(({ header, oldHeader, key }) => {
    if (!key) return []
    const found = headers.flatMap((name, index) => (name === header || name === oldHeader ? [index] : []))
    const [at] = found
    if (at === undefined) throw new Error(`Tab "${tab}": không thấy cột "${header}".`)
    if (found.length > 1) throw new Error(`Tab "${tab}": cột "${header}" bị lặp.`)
    const letter = columnLetter(at)
    return [{
      range: `${quoted(tab)}!${letter}2:${letter}${rows.length + 1}`,
      // "" xoá ô cũ; null thì Google giữ nguyên số cũ.
      values: rows.map((row) => [key === 'businessDate' ? sheetSerial(row.businessDate) : row[key] ?? '']),
    }]
  })
}

/** Giờ Việt Nam dạng số của Google Sheets, cho ô "Cập nhật lúc". */
export function stampRange(now: Date): ValueRange {
  return { range: `${quoted(SUMMARY_TAB)}!A1`, values: [[(now.getTime() + 7 * 3_600_000) / 86_400_000 + 25_569]] }
}
