/**
 * Cập nhật báo cáo Google Sheet một lần rồi thoát. Chạy theo `21gam-sheet-report.timer`, hoặc gọi tay:
 *   node dist/modules/sheet-report/sheet-report.cli.js [--all | --from YYYY-MM-DD [--to YYYY-MM-DD]] [--refresh-formulas]
 */
import { readFile } from 'node:fs/promises'

import '../../config/env.js'
import { committedReadPool, databasePool } from '../../database/pool.js'
import { applicationNow } from '../../time/application-clock.js'
import { firstBusinessDate, loadDailyRows, touchedMonths } from './daily-rows.js'
import { connectSheets, parseServiceAccountKey } from './google-sheets.js'
import { currentBusinessDate, readSheetReportConfig, resolveMonths, VENUES } from './settings.js'
import { syncReport } from './sync.js'

async function main(): Promise<void> {
  const config = readSheetReportConfig(process.env)
  if (!config) {
    console.log('Báo cáo Google Sheet chưa bật (thiếu SHEET_REPORT_ID và SHEET_REPORT_KEY_FILE).')
    return
  }
  const now = applicationNow()
  const { months, currentMonth, refreshFormulas } = await resolveMonths(
    process.argv.slice(2), now, () => firstBusinessDate(VENUES), () => touchedMonths(VENUES, now))
  const key = parseServiceAccountKey(await readFile(config.keyFile, 'utf8'))
  const client = await connectSheets(config.spreadsheetId, key)
  const result = await syncReport(client, {
    venues: VENUES, months, currentMonth, now, refreshFormulas,
    loadRows: (venue, from, to) => loadDailyRows(venue, from, to, currentBusinessDate(now), config.startDates.get(venue.venueId)),
  })
  console.log(`Đã cập nhật ${result.writtenTabs.length} tab: ${result.writtenTabs.join(', ')}`)
  for (const error of result.errors) console.error(error)
  if (result.errors.length) process.exitCode = 1
}

try {
  await main()
} catch (error) {
  console.error('Không cập nhật được báo cáo Google Sheet.', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await Promise.all([databasePool.end(), committedReadPool.end()])
}
