import type { DailyRow } from './daily-rows.js'
import type { SheetInfo, SheetsClient } from './google-sheets.js'
import {
  checkRuleRequests, firstWeekRequests, headerLetters, isMonthTab, monthDates, monthOfTab, monthTabRequests, previousMonth, readRange, renamedHeaders, renamedSummaryLabels,
  iposFormulaRequests, stampRange, SUMMARY_TAB, summaryInsertColumn, summaryMonthRequests, summaryMonths, summaryTabRequests, tabName, valueRanges, WEEK_LABEL_CELL,
  type ReportVenue, type ValueRange,
} from './sheet-layout.js'

export interface SyncInput {
  venues: readonly ReportVenue[]
  /** "YYYY-MM", tăng dần. */
  months: readonly string[]
  /** Tháng đang chạy: luôn có tab. Tháng khác chỉ dựng tab khi có dữ liệu. */
  currentMonth: string
  now: Date
  /** Ghi lại công thức của các khối và tab đã dựng. Chỉ khi gọi tay: chạy mỗi 15 phút thì sẽ đè ô người khác sửa. */
  refreshFormulas?: boolean
  loadRows: (venue: ReportVenue, from: string, to: string) => Promise<DailyRow[]>
}

export interface SyncResult {
  writtenTabs: string[]
  errors: string[]
}

/** Đêm giao tháng tính theo ngày kinh doanh; tháng trước còn được ghi lại đến hết ngày 5 để bắt bill sửa muộn. */
export function defaultMonths(businessDate: string): string[] {
  const month = businessDate.slice(0, 7)
  return Number(businessDate.slice(8)) <= 5 ? [previousMonth(month), month] : [month]
}

export function monthsBetween(from: string, to: string): string[] {
  const months: string[] = []
  for (let month = to.slice(0, 7); month >= from.slice(0, 7); month = previousMonth(month)) months.unshift(month)
  return months
}

const rangeIn = (tab: string, cells: string): string => `'${tab.replaceAll("'", "''")}'!${cells}`
const message = (error: unknown): string => error instanceof Error ? error.message : String(error)
const hasData = (row: DailyRow): boolean => row.guests !== null || row.revenue !== null || row.check !== ''

/** Trả lại các lỗi gặp phải; phần nào lỗi thì để nguyên, phần còn lại vẫn làm. */
async function refreshFormulas(
  client: SheetsClient, venues: readonly ReportVenue[], ids: ReadonlyMap<string, number>, sheets: readonly SheetInfo[],
): Promise<string[]> {
  const tabs = [...ids.keys()].filter((title) => isMonthTab(title, venues))
  const [summary = [], labels = [], ...cells] = await client.readValues([
    rangeIn(SUMMARY_TAB, '1:2'), rangeIn(SUMMARY_TAB, 'A1:A60'),
    ...tabs.flatMap((tab) => [rangeIn(tab, '1:1'), rangeIn(tab, WEEK_LABEL_CELL)]),
  ])
  const headers = new Map(tabs.map((tab, index) => [tab, cells[index * 2]?.[0]]))
  const requests = sheets.filter(({ title }) => tabs.includes(title))
    .flatMap((sheet) => checkRuleRequests(sheet.sheetId, sheet.conditionalFormats ?? []))
  const errors: string[] = []
  const attempt = (build: () => object[]) => {
    try {
      requests.push(...build())
    } catch (error) {
      errors.push(message(error))
    }
  }
  tabs.forEach((tab, index) => {
    const previous = tabs.find((other) => other.slice(9) === tab.slice(9) && monthOfTab(other) === previousMonth(monthOfTab(tab)))
    if (!previous) return
    attempt(() => firstWeekRequests(
      ids.get(tab) ?? 0, { tab, headers: headers.get(tab) }, cells[index * 2 + 1]?.[0]?.[0],
      { tab: previous, headers: headers.get(previous) }))
  })
  const [head = [], names = []] = summary
  for (const month of summaryMonths(head)) {
    attempt(() => iposFormulaRequests(
      ids.get(SUMMARY_TAB) ?? 0, month, venues, { head, names, labels }, (tab) => headerLetters(tab, headers.get(tab))))
  }
  if (requests.length) await client.batchUpdate(requests)
  return errors
}

export async function syncReport(client: SheetsClient, input: SyncInput): Promise<SyncResult> {
  const result: SyncResult = { writtenTabs: [], errors: [] }
  const loaded = new Map<string, DailyRow[]>()
  const activeMonths = new Set([input.currentMonth])
  for (const venue of input.venues) {
    for (const month of input.months) {
      const tab = tabName(month, venue)
      try {
        const { from, to } = monthDates(month)
        const rows = await input.loadRows(venue, from, to)
        loaded.set(tab, rows)
        if (rows.some(hasData)) activeMonths.add(month)
      } catch (error) {
        result.errors.push(`${tab}: ${message(error)}`)
      }
    }
  }

  const sheets = await client.listSheets()
  const ids = new Map(sheets.map((sheet) => [sheet.title, sheet.sheetId]))
  let nextId = Math.max(0, ...sheets.map((sheet) => sheet.sheetId)) + 1
  let summary = sheets.find((sheet) => sheet.title === SUMMARY_TAB)
  if (!summary) {
    summary = { sheetId: nextId, title: SUMMARY_TAB, columnCount: 26 }
    nextId += 1
    ids.set(summary.title, summary.sheetId)
    await client.batchUpdate(summaryTabRequests(summary.sheetId))
  }

  for (const month of input.months) {
    const missing = input.venues.filter((venue) => !ids.has(tabName(month, venue)))
    if (!missing.length || !activeMonths.has(month)) continue
    const requests: object[] = []
    const created = new Map<string, number>()
    for (const venue of missing) {
      const previous = tabName(previousMonth(month), venue)
      requests.push(...monthTabRequests(
        nextId, tabName(month, venue), month, ids.has(previous) ? previous : undefined))
      created.set(tabName(month, venue), nextId)
      nextId += 1
    }
    // Khối Tổng hợp đi cùng lô với tab tháng. Chỉ thiếu vài tab nghĩa là có người xoá tab: khối cũ đã có sẵn.
    if (missing.length === input.venues.length) {
      const [rows] = await client.readValues([rangeIn(SUMMARY_TAB, '1:1')])
      const head = rows?.[0] ?? []
      const start = summaryInsertColumn(head, month)
      const width = input.venues.length + 2
      const needed = start + width - summary.columnCount
      if (start < head.length) {
        // Tháng cũ thêm sau: chèn cột mới để khối đang có, kể cả ô người khác gõ thêm, chỉ dời sang phải.
        requests.push({ insertDimension: {
          range: { sheetId: summary.sheetId, dimension: 'COLUMNS', startIndex: start, endIndex: start + width }, inheritFromBefore: false,
        } })
        summary.columnCount += width
      } else if (needed > 0) {
        requests.push({ appendDimension: { sheetId: summary.sheetId, dimension: 'COLUMNS', length: needed } })
        summary.columnCount += needed
      }
      requests.push(...summaryMonthRequests(summary.sheetId, start, month, input.venues))
    }
    await client.batchUpdate(requests)
    for (const [title, sheetId] of created) ids.set(title, sheetId)
  }
  if (input.refreshFormulas) result.errors.push(...await refreshFormulas(client, input.venues, ids, sheets))

  const tabs = [...loaded.keys()].filter((tab) => ids.has(tab))
  // Tab của tháng khác chỉ đọc hàng tiêu đề, để đổi nốt tên cột cũ.
  const otherTabs = [...ids.keys()].filter((title) => isMonthTab(title, input.venues) && !tabs.includes(title))
  const current = await client.readValues([
    `'${SUMMARY_TAB}'!A1:A60`, ...tabs.map(readRange), ...otherTabs.map((tab) => rangeIn(tab, '1:1')),
  ])
  const data: ValueRange[] = [
    ...renamedSummaryLabels(current[0] ?? []),
    ...otherTabs.flatMap((tab, index) => renamedHeaders(tab, current[1 + tabs.length + index]?.[0])),
  ]
  tabs.forEach((tab, index) => {
    try {
      const values = current[1 + index] ?? []
      // Tính số trước: tab sai bố cục thì không ghi gì vào đó, kể cả tiêu đề.
      const ranges = valueRanges(tab, values, loaded.get(tab) ?? [])
      data.push(...renamedHeaders(tab, values[0]), ...ranges)
      result.writtenTabs.push(tab)
    } catch (error) {
      result.errors.push(message(error))
    }
  })
  // Còn lỗi thì không đóng dấu giờ: ô "Cập nhật lúc" sẽ đổi đỏ thay vì báo mới trong khi có quán còn số cũ.
  if (!result.errors.length) data.push(stampRange(input.now))
  if (data.length) await client.writeValues(data)
  return result
}
