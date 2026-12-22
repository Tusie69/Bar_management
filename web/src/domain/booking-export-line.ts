/**
 * Dòng xác nhận cạnh nút Đặt bàn (13/12/2026): đọc lại booking đang nhập ĐÚNG như dòng của nó
 * trong "Xuất Text" gửi nhóm Zalo, để Lễ tân thấy trước text sẽ ra sao.
 *
 * Bản sao phía máy khách của `bookingDetails` + `icons` + `sourceLabel` trong
 * api/src/modules/bookings/booking-export.ts — đổi định dạng ở đó thì đổi cả ở đây.
 * Bỏ phần mã bàn đầu dòng và dấu ✅ (booking mới chưa tới).
 */
import type { BookingClassification, BookingSourceCode } from "./enums"
import { guestMixText, type GuestMix } from "./guest-mix"
import type { SessionNo } from "./models"

export interface BookingExportLineInput {
  name: string
  honorific: "MR" | "MS" | null
  party: number | null
  /** Khách theo tệp, in trong ngoặc sau số khách khi có khách nước ngoài. */
  guestMix?: GuestMix | null
  /** "HH:mm" */
  time: string
  source: BookingSourceCode | string
  platform: string
  classification: BookingClassification | string
  iconKeys: readonly string[]
  isBirthday: boolean
  sessionNo: SessionNo | number
  /** 20/12/2026: tag phụ (tên cổ đông / nhân viên) — in trong ngoặc nguồn, cổ đông IN HOA như text Zalo. */
  referrerLabels?: readonly string[]
}

const PHONE_LIKE = /(?:\+?84|0)(?:[\s().-]*\d){8,10}/g

const safeText = (value: string) =>
  value
    .replace(/[\r\n\t]+/g, " ")
    .replace(PHONE_LIKE, "[đã ẩn SĐT]")
    .replace(/\s{2,}/g, " ")
    .trim()

const SOURCE_SHORT: Record<string, string> = {
  HOTLINE: "hotline",
  FANPAGE: "FB",
  ZALO: "Zalo",
  SHAREHOLDER: "CĐ",
  STAFF: "NV",
  OTHER: "khác",
}


export function bookingExportLine(input: BookingExportLineInput): string {
  const base =
    input.source === "SOCIAL" ? safeText(input.platform || "Social") : (SOURCE_SHORT[input.source] ?? input.source)
  const labels = (input.referrerLabels ?? []).map(safeText).filter(Boolean)
  const shown = input.source === "SHAREHOLDER" ? labels.map((label) => label.toLocaleUpperCase("vi")) : labels
  const source = shown.length ? `${base}: ${shown.join(", ")}` : base
  const icons = [
    input.iconKeys.includes("star") ? "⭐️" : "",
    input.iconKeys.includes("shareholder") ? "💎" : "",
    input.classification === "RETURNING" ? "O" : "",
    input.classification === "NEW" ? "N" : "",
    input.iconKeys.includes("pin") ? "📌" : "",
    input.isBirthday ? "🎂" : "",
    input.iconKeys.includes("event") ? "📝" : "",
  ].filter(Boolean)
  const mix = guestMixText(input.guestMix)
  return [
    input.honorific === "MR" ? "Mr" : input.honorific === "MS" ? "Ms" : "",
    safeText(input.name),
    input.party === null ? "" : `${input.party}p${mix ? ` (${mix})` : ""}`,
    input.time.replace(":", "h"),
    `(${source})`,
    ...icons,
  ]
    .filter(Boolean)
    .join(" ")
}
