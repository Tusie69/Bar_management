import type { ReportVenue } from '../sheet-report/sheet-layout.js'
import { claimDelivery, finishDelivery } from './deliveries.repository.js'
import { buildMessage } from './message.js'
import type { ZaloReportConfig } from './settings.js'
import { loadShiftReport } from './shift-report.js'
import type { ZaloBot } from './zalo-bot.js'

export interface SendResult { ok: boolean; text: string }

const EXPLAIN = {
  retry: 'Zalo chưa nhận, lần chạy sau sẽ thử lại',
  unknown: 'không rõ Zalo đã nhận chưa',
  rejected: 'Zalo từ chối, cần kiểm tra cấu hình',
} as const

/** Gửi báo cáo một ngày cho từng quán. Một quán hỏng không chặn quán khác. `null` không có trong kết quả: không có gì để làm. */
export async function sendReports(
  bot: ZaloBot, config: Pick<ZaloReportConfig, 'chats' | 'sheetLink'>, venues: readonly ReportVenue[],
  businessDate: string, options: { force?: boolean } = {},
): Promise<SendResult[]> {
  const results: SendResult[] = []
  for (const venue of venues) {
    const chatId = config.chats.get(venue.venueId)
    if (!chatId) continue
    const label = `${venue.name} ${businessDate}`
    try {
      // Tính số TRƯỚC khi giành quyền gửi: lỗi ở đây không được làm kẹt lượt gửi.
      const report = await loadShiftReport(venue, businessDate)
      if (!report) {
        if (options.force) results.push({ ok: false, text: `${label}: ngày này không có dữ liệu, không gửi.` })
        continue
      }
      const claim = await claimDelivery(venue, businessDate, options.force)
      if (!claim) {
        if (options.force) results.push({ ok: false, text: `${label}: đang có lần gửi khác chạy, thử lại sau ít phút.` })
        continue
      }
      const text = buildMessage(venue.name, report, { resend: claim.resend, sheetLink: config.sheetLink })
      const outcome = await bot.sendMessage(chatId, text)
      await finishDelivery(venue, businessDate, claim, outcome)
      results.push(outcome.kind === 'sent'
        ? { ok: true, text: `${label}: đã gửi.` }
        : { ok: false, text: `${label}: ${EXPLAIN[outcome.kind]} (mã ${outcome.code}).` })
    } catch (error) {
      results.push({ ok: false, text: `${label}: ${error instanceof Error ? error.message : 'lỗi không rõ'}` })
    }
  }
  return results
}
