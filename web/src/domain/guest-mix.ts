import { guestMixEnabled } from "./guest-mix-venue"

/**
 * Đếm khách theo tệp (22/12/2026): Việt, Nga, Âu, Á và nước ngoài chưa rõ.
 *
 * Bản sao phía client của `api/src/modules/visits/guest-mix.ts`: đổi luật chữ hay luật tổng ở đó thì
 * đổi cả ở đây.
 */
export interface GuestMix {
  local: number
  russian: number
  european: number
  asian: number
  foreignUnknown: number
}

/** Tổng theo tệp của một ca hay một khoảng ngày, kèm số khách của các dòng chưa phân loại. */
export type GuestMixTotals = GuestMix & { unclassified: number }

export type ForeignGuestKey = Exclude<keyof GuestMix, "local">
export const FOREIGN_GUEST_KEYS: readonly ForeignGuestKey[] = ["russian", "european", "asian", "foreignUnknown"]
export const GUEST_MIX_KEYS: readonly (keyof GuestMix)[] = ["local", ...FOREIGN_GUEST_KEYS]

/** Nhãn trên màn hình. Chữ trong bản Zalo và dòng chi tiết dùng `TEXT_LABEL`. */
export const GUEST_MIX_LABEL: Record<keyof GuestMix, string> = {
  local: "Việt",
  russian: "Nga",
  european: "Âu",
  asian: "Á",
  foreignUnknown: "Chưa rõ",
}
const TEXT_LABEL: Record<keyof GuestMix, string> = { ...GUEST_MIX_LABEL, foreignUnknown: "nước ngoài" }

export const emptyGuestMix = (local: number): GuestMix => ({
  local,
  russian: 0,
  european: 0,
  asian: 0,
  foreignUnknown: 0,
})

export const guestMixTotal = (mix: GuestMix): number => GUEST_MIX_KEYS.reduce((sum, key) => sum + mix[key], 0)

export const foreignGuests = (mix: GuestMix): number => guestMixTotal(mix) - mix.local

export function sameGuestMix(left: GuestMix | null | undefined, right: GuestMix | null | undefined): boolean {
  if (!left || !right) return !left && !right
  return GUEST_MIX_KEYS.every((key) => left[key] === right[key])
}

/** "2 Việt, 3 Nga"; chưa phân loại hoặc toàn khách Việt thì không có gì để ghi thêm. */
export function guestMixText(mix: GuestMix | null | undefined): string {
  if (!guestMixEnabled || !mix || foreignGuests(mix) === 0) return ""
  return GUEST_MIX_KEYS.filter((key) => mix[key] > 0)
    .map((key) => `${mix[key]} ${TEXT_LABEL[key]}`)
    .join(", ")
}

/**
 * Việc 103: hai dòng khách Việt / nước ngoài ngay dưới Tổng khách của bản Zalo, bản port của `guestMixLines` phía máy chủ. Phần
 * không vào được hai dòng (chưa phân loại, hoặc Tổng khách có số Lễ tân tự điền) thì ghi ra. 21GAM không có dòng nào.
 */
export function guestMixStatistics(totals: GuestMixTotals | undefined, guests: number): string[] {
  if (!guestMixEnabled || !totals) return []
  const foreign = foreignGuests(totals)
  const groups = [`Nga ${totals.russian}`, `Châu Âu ${totals.european}`, `Châu Á ${totals.asian}`]
  if (totals.foreignUnknown > 0) groups.push(`Chưa rõ ${totals.foreignUnknown}`)
  const counted = totals.local + foreign + totals.unclassified
  return [
    `Tổng khách Việt: ${totals.local}`,
    `Tổng khách nước ngoài: ${foreign} (${groups.join(", ")})`,
    ...(totals.unclassified > 0 ? [`Khách chưa phân loại: ${totals.unclassified}`] : []),
    ...(counted === guests
      ? []
      : [`Lưu ý: hệ thống đếm ${counted} khách, Tổng khách ghi ${guests} vì có số Lễ tân tự điền`]),
  ]
}

/** Câu lỗi của máy chủ (`INVALID_GUEST_MIX`), hoặc null khi tệp hợp lệ. */
export function guestMixError(mix: GuestMix, partySize: number): string | null {
  if (GUEST_MIX_KEYS.some((key) => !Number.isInteger(mix[key]) || mix[key] < 0))
    return "Số khách theo tệp phải là số nguyên từ 0 trở lên."
  return guestMixTotal(mix) === partySize ? null : "Tổng khách theo tệp phải bằng số khách."
}

/** Số khách đang lưu của một booking, phiên hay mục chờ. */
export interface StoredGuests {
  partySize: number
  guestMix?: GuestMix | null
}

/** Số khách một form gửi đi. Vắng `guestMix` nghĩa là không đụng tới tệp đang lưu. */
export interface EditedGuests {
  partySize: number
  guestMix?: GuestMix
}

/** Bản ghi chưa phân loại mà không ai chạm vào thì không được tự thành "toàn khách Việt". */
export function editedGuests(stored: StoredGuests, mix: GuestMix | null): EditedGuests {
  if (!mix || sameGuestMix(mix, stored.guestMix)) return { partySize: stored.partySize }
  return { partySize: guestMixTotal(mix), guestMix: mix }
}

/** "5 khách (2 Việt, 3 Nga)" cho các chỗ hiện số khách trên một dòng. */
export function guestCountText(guests: StoredGuests): string {
  const mix = guestMixText(guests.guestMix)
  return `${guests.partySize} khách${mix ? ` (${mix})` : ""}`
}

/**
 * Đặt số khách của một nhóm, giữ tổng trong khoảng 1..max bằng cách chặn chính nhóm đó, không đụng
 * nhóm khác. Bản ghi cũ đã vượt max vẫn giảm được từng người.
 */
export function setGuestGroup(mix: GuestMix, key: keyof GuestMix, count: number, max: number): GuestMix {
  const others = guestMixTotal(mix) - mix[key]
  const lowest = others > 0 ? 0 : 1
  const highest = Math.max(max - others, mix[key])
  return { ...mix, [key]: Math.max(lowest, Math.min(count, highest)) }
}
