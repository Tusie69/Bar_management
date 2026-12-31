import type { ReportVenue } from './sheet-layout.js'
import { defaultMonths, monthsBetween } from './sync.js'

/** Cùng ba quán với `adminScopes`; thứ tự này là thứ tự cột trong Tổng hợp. */
export const VENUES: readonly ReportVenue[] = [
  { organizationId: 1, venueId: 1, name: '21GAM' },
  { organizationId: 11, venueId: 11, name: 'MID9', ipos: true },
  { organizationId: 12, venueId: 12, name: 'Blank', ipos: true },
]

export interface SheetReportConfig {
  spreadsheetId: string
  keyFile: string
  /** Ngày bắt đầu lên sheet của từng quán (`venueId`); vắng mặt là từ ngày đầu có dữ liệu. */
  startDates: ReadonlyMap<number, string>
}

export function isDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
}

/** `null` khi chưa bật. Khai một nửa là lỗi cấu hình, không được lặng lẽ bỏ qua. */
export function readSheetReportConfig(source: NodeJS.ProcessEnv): SheetReportConfig | null {
  const spreadsheetId = source.SHEET_REPORT_ID?.trim() ?? ''
  const keyFile = source.SHEET_REPORT_KEY_FILE?.trim() ?? ''
  if (!spreadsheetId && !keyFile) return null
  if (!spreadsheetId || !keyFile) throw new Error('Phải khai đủ cả SHEET_REPORT_ID và SHEET_REPORT_KEY_FILE.')
  const startDates = new Map<number, string>()
  for (const item of (source.SHEET_REPORT_START_DATES ?? '').split(',').map((part) => part.trim()).filter(Boolean)) {
    const [id = '', date = ''] = item.split(':')
    if (!VENUES.some((venue) => String(venue.venueId) === id) || !isDate(date)) {
      throw new Error('SHEET_REPORT_START_DATES phải có dạng 1:2026-12-01,11:2026-12-01,12:2026-12-01.')
    }
    startDates.set(Number(id), date)
  }
  return { spreadsheetId, keyFile, startDates }
}

/** Ngày kinh doanh đang chạy: giờ Việt Nam, cắt lúc 05:00. */
export function currentBusinessDate(now: Date): string {
  return new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 10)
}

const REFRESH_FLAG = '--refresh-formulas'

/** `touched` là các tháng có số iPOS vừa đổi; chỉ lần chạy thường mới cần, vì `--all` và `--from` đã nói rõ tháng. */
export async function resolveMonths(
  allArgs: readonly string[], now: Date, firstDate: () => Promise<string | null>, touched: () => Promise<string[]> = () => Promise.resolve([]),
): Promise<{ months: string[]; currentMonth: string; refreshFormulas: boolean }> {
  const args = allArgs.filter((arg) => arg !== REFRESH_FLAG)
  const refreshFormulas = args.length < allArgs.length
  const today = currentBusinessDate(now)
  const currentMonth = today.slice(0, 7)
  if (!args.length) {
    return { months: [...new Set([...defaultMonths(today), ...await touched()])].sort(), currentMonth, refreshFormulas }
  }
  const usage = 'Cách dùng: --all, hoặc --from YYYY-MM-DD [--to YYYY-MM-DD]. Thêm --refresh-formulas để ghi lại công thức đã dựng.'
  if (args.length === 1 && args[0] === '--all') {
    return { months: monthsBetween(await firstDate() ?? today, today), currentMonth, refreshFormulas }
  }
  const [fromFlag, from = '', toFlag, to = today] = args
  if (fromFlag !== '--from' || !isDate(from) || (args.length !== 2 && (args.length !== 4 || toFlag !== '--to'))
    || !isDate(to) || from > to || to > today) {
    throw new Error(usage)
  }
  return { months: monthsBetween(from, to), currentMonth, refreshFormulas }
}
