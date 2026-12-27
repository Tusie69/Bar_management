import type { DailyRow } from './daily-rows.js'
import type { SheetsClient } from './google-sheets.js'
import {
  isMonthTab, monthDates, monthTabRequests, previousMonth, readRange, renamedHeaders, renamedSummaryLabels, stampRange, SUMMARY_TAB, summaryMonthRequests,
  summaryTabRequests, tabName, valueRanges, type ReportVenue, type ValueRange,
} from './sheet-layout.js'

export interface SyncInput {
  venues: readonly ReportVenue[]
  /** "YYYY-MM", tăng dần. */
  months: readonly string[]
  /** Tháng đang chạy: luôn có tab. Tháng khác chỉ dựng tab khi có dữ liệu. */
  currentMonth: string
  now: Date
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

const message = (error: unknown): string => error instanceof Error ? error.message : String(error)
const hasData = (row: DailyRow): boolean => row.guests !== null || row.revenue !== null || row.check !== ''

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
  const titles = new Set(sheets.map((sheet) => sheet.title))
  let nextId = Math.max(0, ...sheets.map((sheet) => sheet.sheetId)) + 1
  let summary = sheets.find((sheet) => sheet.title === SUMMARY_TAB)
  if (!summary) {
    summary = { sheetId: nextId, title: SUMMARY_TAB, columnCount: 26 }
    nextId += 1
    await client.batchUpdate(summaryTabRequests(summary.sheetId))
  }

  for (const month of input.months) {
    const missing = input.venues.filter((venue) => !titles.has(tabName(month, venue)))
    if (!missing.length || !activeMonths.has(month)) continue
    const requests: object[] = []
    for (const venue of missing) {
      const previous = tabName(previousMonth(month), venue)
      requests.push(...monthTabRequests(
        nextId, tabName(month, venue), month, titles.has(previous) ? previous : undefined))
      nextId += 1
    }
    // Khối Tổng hợp đi cùng lô với tab tháng. Chỉ thiếu vài tab nghĩa là có người xoá tab: khối cũ đã có sẵn.
    if (missing.length === input.venues.length) {
      const [head] = await client.readValues([`'${SUMMARY_TAB}'!1:1`])
      const start = Math.max(1, head?.[0]?.length ?? 0)
      const needed = start + input.venues.length + 2 - summary.columnCount
      if (needed > 0) {
        requests.push({ appendDimension: { sheetId: summary.sheetId, dimension: 'COLUMNS', length: needed } })
        summary.columnCount += needed
      }
      requests.push(...summaryMonthRequests(summary.sheetId, start, month, input.venues))
    }
    await client.batchUpdate(requests)
    for (const venue of missing) titles.add(tabName(month, venue))
  }

  const tabs = [...loaded.keys()].filter((tab) => titles.has(tab))
  // Tab của tháng khác chỉ đọc hàng tiêu đề, để đổi nốt tên cột cũ.
  const otherTabs = [...titles].filter((title) => isMonthTab(title, input.venues) && !tabs.includes(title))
  const current = await client.readValues([
    `'${SUMMARY_TAB}'!A1:A60`, ...tabs.map(readRange), ...otherTabs.map((tab) => `'${tab.replaceAll("'", "''")}'!1:1`),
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
