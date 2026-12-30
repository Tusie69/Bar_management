import type { ShiftReport } from './shift-report.js'

/** Giới hạn của `sendMessage`. */
const ZALO_TEXT_LIMIT = 2000
/** Không có dữ liệu, khác với số 0. */
const NO_DATA = '–'

const number = (value: number) => value.toLocaleString('vi-VN')
const vnd = (value: number) => `${number(value)}đ`
const countOf = (value: number | null) => value === null ? NO_DATA : number(value)
const moneyOf = (value: number | null) => value === null ? NO_DATA : vnd(value)
const averageOf = (total: number | null, guests: number | null) =>
  total === null || !guests ? NO_DATA : vnd(Math.round(total / guests))

/** Tên dòng và thứ tự theo mẫu quán đưa ngày 26/12/2026; tên gọi Local / NNN chốt 27/12/2026. */
function formLines({ daily }: ShiftReport): string[] {
  const localRevenue = daily.revenue === null ? null : daily.revenue - (daily.foreignRevenue ?? 0)
  const rows: [string, string][] = [
    // 0đ đọc như quán không bán được gì, trong khi thường là quán thu ngoài app.
    ['Tổng doanh thu', daily.revenue === null ? 'Chưa có bill trên app' : vnd(daily.revenue)],
    ['Tổng khách thực tế', countOf(daily.guests)],
    ['Tổng Bill thực tế', countOf(daily.bills)],
    ['Chi tiêu TB/Khách hàng', averageOf(daily.revenue, daily.guests)],
    ['Bill MKT (wk/hl/page)', countOf(daily.marketingBills)],
    ['Doanh thu MKT (wk/hl/page)', moneyOf(daily.marketingRevenue)],
    ['Bill CĐT', countOf(daily.shareholderBills)],
    ['Doanh thu CĐT', moneyOf(daily.shareholderRevenue)],
    ['Bill NV', countOf(daily.staffBills)],
    ['Doanh thu NV', moneyOf(daily.staffRevenue)],
    ['Khách sớm', countOf(daily.earlyGuests)],
    ['Khách muộn', countOf(daily.lateGuests)],
    ['Khách quen (O)', countOf(daily.returningGuests)],
    ['Khách lạ (N)', countOf(daily.newGuests)],
    // NNN Á gồm cả khách Á chưa tách nước của dữ liệu cũ.
    ['Khách NNN', countOf(daily.foreignGuests)],
    ['NNN Âu', countOf(daily.europeanGuests)],
    ['NNN Nga', countOf(daily.russianGuests)],
    ['NNN Á', countOf(daily.asianGuests)],
    ['Doanh thu NNN', moneyOf(daily.foreignRevenue)],
    ['Chi tiêu TB NNN', averageOf(daily.foreignRevenue, daily.foreignGuests)],
    ['Local', countOf(daily.localGuests)],
    ['Doanh thu Local (gồm khách chưa phân loại)', moneyOf(localRevenue)],
    // App không có số này; người đọc nhập tay ở Google Sheet.
    ['Review', NO_DATA],
  ]
  return rows.map(([label, value]) => `${label}: ${value}`)
}

function notes(report: ShiftReport): string[] {
  const lines: string[] = []
  if (report.unpaid.count) lines.push(`${report.unpaid.count} bill chưa thu (${vnd(report.unpaid.amountVnd)})`)
  if (report.unbilled.count) {
    lines.push(`${report.unbilled.count} bàn còn món chưa lên bill (khoảng ${vnd(report.unbilled.amountVnd)})`)
  }
  if (report.voided.count) lines.push(`${report.voided.count} bill huỷ sau khi thu (${vnd(report.voided.amountVnd)})`)
  if (report.refunded.count) lines.push(`${report.refunded.count} lần hoàn món sau khi thu (${vnd(report.refunded.amountVnd)})`)
  if (report.mismatchedBills) lines.push(`${report.mismatchedBills} bill lệch tiền thu`)
  if (report.unclassifiedGuests > 0) lines.push(`${number(report.unclassifiedGuests)} khách chưa phân loại`)
  return lines
}

export function buildMessage(
  venueName: string, report: ShiftReport, options: { resend: boolean; sheetLink: string | null },
): string {
  const [, month = '', day = ''] = report.daily.businessDate.split('-')
  const lines = [`${options.resend ? '(Gửi lại) ' : ''}BÁO CÁO CA ${day}/${month} - ${venueName}`, ...formLines(report)]
  const warnings = notes(report)
  if (warnings.length) lines.push(`Lưu ý: ${warnings.join('; ')}`)
  if (options.sheetLink) lines.push(`Chi tiết: ${options.sheetLink}`)
  const text = lines.join('\n')
  if (text.length > ZALO_TEXT_LIMIT) throw new Error('Tin báo cáo dài hơn giới hạn của Zalo.')
  return text
}
