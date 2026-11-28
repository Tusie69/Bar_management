/**
 * Admin · Báo cáo và Đối soát — phần logic thuần, dùng chung cho cả hai màn.
 *
 * Hai màn này là màn TIỀN, nên quy ước trình bày quan trọng ngang công thức:
 * một tỷ lệ chưa tính được phải hiện thành gạch ngang, không phải `0%`, và một
 * khoản lệch phải mang dấu. Gom vào đây để hai màn không trôi khỏi nhau.
 */
import { addDays, type BusinessDate } from "@/lib/time"
import { formatVnd } from "@/services/payment"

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
export function rangeOf(key: ReportRangeKey, today: BusinessDate): { from: BusinessDate; to: BusinessDate } {
  if (key === "today") return { from: today, to: today }
  const days = Number(key)
  return { from: addDays(today, -days), to: addDays(today, -1) }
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

export type ReconciliationHealth = "balanced" | "short" | "over"

/**
 * Trạng thái của một ca theo con số lệch.
 *
 * `short` (thu thiếu) là cái nguy hiểm: có bill ghi đã thu mà không có giao
 * dịch nào. `over` thường là giao dịch gắn nhầm ngày kinh doanh. Cả hai đều
 * phải tìm ra, nên không cái nào được hiện màu "ổn".
 */
export function reconciliationHealth(differenceVnd: number): ReconciliationHealth {
  if (differenceVnd === 0) return "balanced"
  return differenceVnd < 0 ? "short" : "over"
}

export const RECONCILIATION_HEALTH_TEXT: Record<ReconciliationHealth, string> = {
  balanced: "Khớp",
  short: "Thu thiếu so với bill",
  over: "Thu thừa so với bill",
}

export const PAYMENT_METHOD_LABEL: Record<"CASH" | "BANK_TRANSFER", string> = {
  CASH: "Tiền mặt",
  BANK_TRANSFER: "Chuyển khoản",
}
