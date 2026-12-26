import type { PaymentMethod } from '../reports/report.repository.js'
import type { ShiftReport } from './shift-report.js'

/** Giới hạn của `sendMessage`. */
const ZALO_TEXT_LIMIT = 2000
const METHOD_LABELS: Record<PaymentMethod, string> = {
  CASH: 'Tiền mặt', BANK_TRANSFER: 'CK', CARD: 'Thẻ', CREDIT: 'Ghi nợ',
}

const number = (value: number) => value.toLocaleString('vi-VN')
const vnd = (value: number) => `${number(value)}đ`

function guestLine(report: ShiftReport): string {
  if (report.localGuests === null || report.foreignGuests === null) return `Khách: ${number(report.guests)}`
  return `Khách: ${number(report.guests)} (Việt ${number(report.localGuests)}, nước ngoài ${number(report.foreignGuests)})`
}

function notes(report: ShiftReport): string[] {
  const lines: string[] = []
  if (report.unpaid.count) lines.push(`${report.unpaid.count} bill chưa thu (${vnd(report.unpaid.amountVnd)})`)
  if (report.unbilled.count) {
    lines.push(`${report.unbilled.count} bàn còn món chưa lên bill (khoảng ${vnd(report.unbilled.amountVnd)})`)
  }
  if (report.voided.count) lines.push(`${report.voided.count} bill huỷ sau khi thu (${vnd(report.voided.amountVnd)})`)
  if (report.mismatchedBills) lines.push(`${report.mismatchedBills} bill lệch tiền thu`)
  if (report.unclassifiedGuests > 0) lines.push(`${number(report.unclassifiedGuests)} khách chưa phân loại`)
  return lines
}

export function buildMessage(
  venueName: string, report: ShiftReport, options: { resend: boolean; sheetLink: string | null },
): string {
  const [, month = '', day = ''] = report.businessDate.split('-')
  const lines = [`${options.resend ? '(Gửi lại) ' : ''}BÁO CÁO CA ${day}/${month} - ${venueName}`]
  // 0đ đọc như quán không bán được gì, trong khi thường là quán thu ngoài app.
  lines.push(report.bills
    ? `Doanh thu: ${vnd(report.revenueVnd)} (${number(report.bills)} bill)`
    : 'Doanh thu: Chưa có bill trên app')
  if (report.methods.length) {
    lines.push(report.methods.map((row) => `${METHOD_LABELS[row.method]} ${number(row.amountVnd)}`).join(' | '))
  }
  if (report.debtRepaidVnd) lines.push(`Khách trả nợ cũ: ${vnd(report.debtRepaidVnd)} (không tính vào doanh thu)`)
  if (report.drawerExpenseVnd !== null) lines.push(`Chi từ két: ${vnd(report.drawerExpenseVnd)}`)
  lines.push(guestLine(report))
  const warnings = notes(report)
  if (warnings.length) lines.push(`Lưu ý: ${warnings.join('; ')}`)
  if (options.sheetLink) lines.push(`Chi tiết: ${options.sheetLink}`)
  const text = lines.join('\n')
  if (text.length > ZALO_TEXT_LIMIT) throw new Error('Tin báo cáo dài hơn giới hạn của Zalo.')
  return text
}
