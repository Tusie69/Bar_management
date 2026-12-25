/**
 * Admin · Báo cáo và Đối soát — phần logic thuần, dùng chung cho cả hai màn.
 *
 * Hai màn này là màn TIỀN, nên quy ước trình bày quan trọng ngang công thức:
 * một tỷ lệ chưa tính được phải hiện thành gạch ngang, không phải `0%`, và một
 * khoản lệch phải mang dấu. Gom vào đây để hai màn không trôi khỏi nhau.
 */
import type { ReconciliationMethod, ReconciliationMismatchReason } from "@/services/contracts"
import { addDays, fmtBusinessDate, fmtDayMonth, type BusinessDate } from "@/lib/time"
import { formatCompactVnd, formatVnd } from "@/services/payment"

export type ReportRangeKey = "today" | "7" | "30"

export const REPORT_RANGES: readonly { key: ReportRangeKey; label: string }[] = [
  { key: "today", label: "Ca hôm nay" },
  { key: "7", label: "7 ngày" },
  { key: "30", label: "30 ngày" },
]

export function isReportRange(value: string | null): value is ReportRangeKey {
  return value === "today" || value === "7" || value === "30"
}

/**
 * Khoảng ngày của một lựa chọn.
 *
 * "7 ngày" là bảy ngày ĐÃ XONG, không tính ca hôm nay: trộn một ca mới mở vào
 * trung bình tuần làm mọi con số tụt xuống mỗi đầu buổi tối, và người đọc sẽ
 * tưởng quán đang ế.
 */
export function rangeOf(key: ReportRangeKey, today: BusinessDate): ReportDateRange {
  if (key === "today") return { from: today, to: today }
  const days = Number(key)
  return { from: addDays(today, -days), to: addDays(today, -1) }
}

export interface ReportDateRange {
  from: BusinessDate
  to: BusinessDate
}

/** Khớp `MAX_RANGE_DAYS` của `GET /reports/business`. */
const MAX_RANGE_DAYS = 366

/**
 * Vì sao khoảng ngày tự chọn chưa xem được; `null` là hợp lệ.
 *
 * Chỉ báo chứ không tự sửa ô còn lại: khi gõ năm bằng bàn phím, trình duyệt
 * phát ra "0002-…" trước khi đủ bốn số, và tự kéo ô kia theo sẽ xóa mất ngày
 * người ta vừa chọn.
 */
export function rangeProblem({ from, to }: ReportDateRange, today: BusinessDate): string | null {
  if (!from || !to) return "Chọn đủ ngày bắt đầu và ngày kết thúc."
  if (from > to) return "Ngày bắt đầu phải trước hoặc bằng ngày kết thúc."
  if (to > today) return "Khoảng ngày có ca chưa tới."
  if (from < addDays(to, 1 - MAX_RANGE_DAYS)) return `Mỗi lần xem tối đa ${MAX_RANGE_DAYS} ngày.`
  return null
}

/** Tiêu đề khoảng ngày. Có năm khi khoảng không nằm trọn trong năm nay. */
export function rangeTitle({ from, to }: ReportDateRange, today: BusinessDate): string {
  const thisYear = today.slice(0, 4)
  const withYear = from.slice(0, 4) !== thisYear || to.slice(0, 4) !== thisYear
  const year = (date: BusinessDate) => (withYear ? `/${date.slice(0, 4)}` : "")
  if (from === to) return `${fmtBusinessDate(from)}${year(from)}`
  return `${fmtDayMonth(from)}${year(from)} → ${fmtDayMonth(to)}${year(to)}`
}

/** Nhịp nhãn trục ngày, để khoảng dài không in chồng chữ lên nhau. */
export function chartLabelEvery(days: number): number {
  if (days <= 14) return 1
  return Math.max(3, Math.ceil(days / 10))
}

/** Tiền trên trục dọc biểu đồ: "2tr", "500k"; viết đủ số thì tràn khỏi lề trục. */
export function axisMoney(amountVnd: number): string {
  return amountVnd === 0 ? "0" : formatCompactVnd(amountVnd)
}

/** Tiền. Luôn có đơn vị, vì một màn có cả số đếm lẫn số tiền. */
export function money(amountVnd: number): string {
  return formatVnd(amountVnd)
}

/**
 * Tiền có dấu, cho con số lệch của đối soát. `+` được viết ra: "0" và "+0" đọc
 * khác nhau khi người ta đang dò xem thừa hay thiếu.
 */
export function signedMoney(amountVnd: number): string {
  if (amountVnd === 0) return formatVnd(0)
  return `${amountVnd > 0 ? "+" : "−"}${formatVnd(Math.abs(amountVnd))}`
}

/** Số đếm theo kiểu Việt Nam: 1.234. */
export function count(value: number): string {
  return value.toLocaleString("vi-VN")
}

/**
 * Tỷ lệ 0–1 thành phần trăm. `null` giữ nguyên là gạch ngang: "chưa tính được"
 * không phải "0%".
 */
export function percent(ratio: number | null): string {
  return ratio === null ? "—" : `${Math.round(ratio * 1000) / 10}%`
}

/** Số tiền hoặc gạch ngang khi chưa có mẫu số. */
export function moneyOrDash(amountVnd: number | null): string {
  return amountVnd === null ? "—" : money(amountVnd)
}

export type ReconciliationHealth = "balanced" | "short" | "over" | "offset"

/**
 * Trạng thái của một ca theo con số lệch.
 *
 * `short` (thu thiếu) là cái nguy hiểm: có bill ghi đã thu mà không có giao
 * dịch nào. `over` thường là giao dịch gắn nhầm ngày kinh doanh. Cả hai đều
 * phải tìm ra, nên không cái nào được hiện màu "ổn".
 */
export function reconciliationHealth(differenceVnd: number, mismatchCount: number): ReconciliationHealth {
  // Hai bill lệch ngược chiều bù nhau: tổng bằng 0 nhưng ca chưa khớp.
  if (differenceVnd === 0) return mismatchCount > 0 ? "offset" : "balanced"
  return differenceVnd < 0 ? "short" : "over"
}

export const RECONCILIATION_HEALTH_TEXT: Record<ReconciliationHealth, string> = {
  balanced: "Khớp",
  short: "Thu thiếu so với bill",
  over: "Thu thừa so với bill",
  offset: "Có bill lệch nhưng tổng bù nhau",
}

export const PAYMENT_METHOD_LABEL: Record<ReconciliationMethod, string> = {
  CASH: "Tiền mặt",
  BANK_TRANSFER: "Chuyển khoản",
  CARD: "Thẻ",
  CREDIT: "Ghi nợ (chưa có tiền)",
}

export const MISMATCH_REASON_TEXT: Record<ReconciliationMismatchReason, string> = {
  MISSING_PAYMENT: "Ghi đã thu nhưng không có giao dịch",
  BILL_NOT_PAID: "Có giao dịch nhưng bill chưa ghi đã thu",
  DATE_MISMATCH: "Giao dịch ghi khác ngày với bill",
  AMOUNT_MISMATCH: "Số tiền giao dịch khác số tiền bill",
}

/** Tên bàn để đi đòi: nhóm Social đọc theo tên nhóm, lượt không còn bàn thì đọc theo mã lượt. */
export function placeLabel(place: {
  visitId: number
  tableCodes: string[]
  socialLabel: string | null
  visitClosed: boolean
}): string {
  const name = place.socialLabel ?? (place.tableCodes.length ? place.tableCodes.join(", ") : `Lượt #${place.visitId}`)
  return place.visitClosed ? `${name} (đã đóng bàn)` : name
}
