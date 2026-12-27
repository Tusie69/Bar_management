/**
 * Khu Social cho khách đứng (22/12/2026). Mỗi nhóm là một lượt khách riêng, có bill riêng, không giữ bàn nào.
 *
 * Bản sao phía client của `api/src/modules/social`: đổi nhãn khách lẻ ở đó thì đổi cả ở đây.
 */
import { guestCountText, type GuestMix } from "./guest-mix"
import type { BillRequestView } from "./models"

export type SocialPayment = "NONE" | "OPEN" | "PAID"

export interface SocialGroupView {
  visitId: number
  version: number
  socialNo: number
  /** Tên khách, hoặc `Khách lẻ #<số>` khi không có tên. */
  label: string
  guestName: string | null
  partySize: number
  startedAt: Date
  payment: SocialPayment
  /** Hai trường dưới vắng mặt trong dữ liệu của Phục vụ. */
  guestMix?: GuestMix | null
  phoneLast3?: string | null
  /** Hồ sơ khách đang gắn; null = chưa gắn. */
  customerId?: number | null
  /** Ngược lại, chỉ dữ liệu của Phục vụ mới có: nhóm đã báo tính tiền. */
  billRequest?: BillRequestView | null
}

export interface SocialView {
  tableId: number
  groupCount: number
  guestCount: number
  groups: SocialGroupView[]
}

export const socialLabel = (guestName: string | null, socialNo: number): string => guestName ?? `Khách lẻ #${socialNo}`

export const socialSummary = (social: Pick<SocialView, "groupCount" | "guestCount">): string =>
  `${social.groupCount} nhóm · ${social.guestCount} khách`

/** Các dòng của bong bóng khi trỏ vào nút Social. */
export function socialTooltipLines(groups: readonly SocialGroupView[], limit = 12): string[] {
  const lines = groups.slice(0, limit).map((group) => `${group.label} · ${guestCountText(group)}`)
  return groups.length > limit ? [...lines, `và ${groups.length - limit} nhóm nữa`] : lines
}

/** Nhãn tiền của một nhóm; chưa gọi món thì không có nhãn. */
export const SOCIAL_PAYMENT_LABEL: Record<SocialPayment, string | null> = {
  NONE: null,
  OPEN: "đang có bill",
  PAID: "đã trả",
}

/** Chỗ của một lượt khách: tên nhóm Social, hoặc các mã bàn. */
export interface VisitPlace {
  tableCodes?: readonly string[]
  socialLabel?: string | null
}

/** `Social · Nam` hoặc `A1 + A2`; rỗng khi không biết chỗ. */
export function visitPlaceText({ tableCodes, socialLabel: label }: VisitPlace): string {
  return label ? `Social · ${label}` : (tableCodes ?? []).join(" + ")
}

/** Như `visitPlaceText` nhưng có chữ "Bàn" trước mã bàn. */
export function visitPlaceName(place: VisitPlace): string {
  const text = visitPlaceText(place)
  return text && !place.socialLabel ? `Bàn ${text}` : text
}

/** Chỗ của một bill: `Social · Nam` (đã nằm sẵn trong `place`) hoặc `Bàn A1`. */
export const billPlaceName = (place: string, social: boolean | undefined): string => (social ? place : `Bàn ${place}`)
