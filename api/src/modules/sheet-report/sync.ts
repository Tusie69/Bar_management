import type { DailyRow } from './daily-rows.js'
import type { SheetsClient } from './google-sheets.js'
import {
  monthDates, monthTabRequests, previousMonth, readRange, stampRange, SUMMARY_TAB, summaryMonthRequests,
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
  const current = tabs.length ? await client.readValues(tabs.map(readRange)) : []
  const data: ValueRange[] = []
  tabs.forEach((tab, index) => {
    try {
      data.push(...valueRanges(tab, current[index] ?? [], loaded.get(tab) ?? []))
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
