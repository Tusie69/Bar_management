import { VENUES, currentBusinessDate } from '../sheet-report/settings.js'

export interface ZaloReportConfig {
  tokenFile: string
  /** Mã nhóm theo `venueId`. Quán không có ở đây thì không gửi. */
  chats: ReadonlyMap<number, string>
  /** Giờ gửi, giờ Việt Nam. */
  sendAt: string
  sheetLink: string | null
}

const DEFAULT_SEND_AT = '05:10'
/** Từ giờ gửi, còn thử lại trong bấy nhiêu phút: 05:10 thì tới 09:00. */
const RETRY_MINUTES = 230

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))

/** `null` khi chưa bật. Khai một nửa hoặc khai sai là lỗi cấu hình, không được lặng lẽ bỏ qua. */
export function readZaloReportConfig(source: NodeJS.ProcessEnv): ZaloReportConfig | null {
  const tokenFile = source.ZALO_REPORT_TOKEN_FILE?.trim() ?? ''
  const rawChats = source.ZALO_REPORT_CHATS?.trim() ?? ''
  if (!tokenFile && !rawChats) return null
  if (!tokenFile || !rawChats) throw new Error('Phải khai đủ cả ZALO_REPORT_TOKEN_FILE và ZALO_REPORT_CHATS.')

  const chats = new Map<number, string>()
  for (const item of rawChats.split(',').map((part) => part.trim()).filter(Boolean)) {
    const [, id = '', chatId = ''] = /^(\d+):(\S+)$/.exec(item) ?? []
    if (!VENUES.some((venue) => String(venue.venueId) === id) || !chatId || chats.has(Number(id))) {
      throw new Error('ZALO_REPORT_CHATS phải có dạng 1:mã-nhóm,11:mã-nhóm,12:mã-nhóm, mỗi quán một lần.')
    }
    // Hai quán chung một nhóm nghĩa là nhóm của quán này đọc được doanh thu quán kia: gần như chắc chắn là chép nhầm.
    if ([...chats.values()].includes(chatId)) throw new Error('ZALO_REPORT_CHATS có hai quán khai trùng một nhóm.')
    chats.set(Number(id), chatId)
  }

  const sendAt = source.ZALO_REPORT_SEND_AT?.trim() || DEFAULT_SEND_AT
  // Trước 05:05 thì ca chưa chốt xong; sau 20:00 thì thời gian thử lại tràn qua nửa đêm.
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(sendAt) || sendAt < '05:05' || sendAt > '20:00') {
    throw new Error('ZALO_REPORT_SEND_AT phải là giờ từ 05:05 đến 20:00, ví dụ 05:10.')
  }
  const sheetLink = source.ZALO_REPORT_SHEET_LINK?.trim() || null
  if (sheetLink && !/^https:\/\/docs\.google\.com\/spreadsheets\/\S{1,300}$/.test(sheetLink)) {
    throw new Error('ZALO_REPORT_SHEET_LINK phải là đường dẫn https://docs.google.com/spreadsheets/...')
  }
  return { tokenFile, chats, sendAt, sheetLink }
}

/** Ngày kinh doanh vừa chốt. */
export function closedBusinessDate(now: Date): string {
  return currentBusinessDate(new Date(now.getTime() - 86_400_000))
}

/** Đang trong khoảng được gửi và thử lại của hôm nay. */
export function isSendingTime(now: Date, sendAt: string): boolean {
  const local = new Date(now.getTime() + 7 * 3_600_000).toISOString().slice(11, 16)
  const elapsed = minutesOf(local) - minutesOf(sendAt)
  return elapsed >= 0 && elapsed <= RETRY_MINUTES
}
