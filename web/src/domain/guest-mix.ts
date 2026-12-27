import { guestMixEnabled } from "./guest-mix-venue"

/** Khách Á theo nước (27/12/2026). Á khác = `asian` trừ bốn số này. */
export interface AsianDetail {
  chinese: number
  indian: number
  japanese: number
  korean: number
}

/**
 * Đếm khách theo quốc tịch (22/12/2026, tách nước châu Á 27/12/2026).
 *
 * Bản sao phía client của `api/src/modules/visits/guest-mix.ts`: đổi luật chữ hay luật tổng ở đó thì
 * đổi cả ở đây.
 */
export interface GuestMix {
  local: number
  russian: number
  european: number
  /** TỔNG khách Á, gồm cả phần đã tách nước. */
  asian: number
  /** Khách NNN chưa rõ nước; chỉ còn ở dữ liệu cũ. */
  foreignUnknown: number
  /** Vắng = không có khách Á, hoặc có mà chưa tách nước. */
  asianDetail?: AsianDetail
}

export type GuestMixKey = Exclude<keyof GuestMix, "asianDetail">

/** Sáu số cộng lại bằng `asian`; `unsplit` là phần của các dòng chưa tách nước. */
export type AsianCountries = AsianDetail & { other: number; unsplit: number }

/** Tổng theo quốc tịch của một ca hay một khoảng ngày, kèm số khách của các dòng chưa phân loại. */
export type GuestMixTotals = Omit<GuestMix, "asianDetail"> & { unclassified: number; asianCountries: AsianCountries }

/** Thứ tự như trong báo cáo: Local, Âu, Nga, Á, rồi phần chưa rõ của dữ liệu cũ. */
export const GUEST_MIX_KEYS: readonly GuestMixKey[] = ["local", "european", "russian", "asian", "foreignUnknown"]
const ASIAN_KEYS: readonly (keyof AsianDetail)[] = ["chinese", "indian", "japanese", "korean"]

/** Tên cột trong báo cáo của Admin. */
export const GUEST_MIX_LABEL: Record<GuestMixKey, string> = {
  local: "Local",
  european: "NNN Âu",
  russian: "NNN Nga",
  asian: "NNN Á",
  foreignUnknown: "Chưa rõ",
}
export const ASIAN_COUNTRY_LABEL: Record<keyof AsianCountries, string> = {
  chinese: "Trung",
  indian: "Ấn",
  japanese: "Nhật",
  korean: "Hàn",
  other: "Á khác",
  unsplit: "chưa tách nước",
}
export const ASIAN_COUNTRY_KEYS = Object.keys(ASIAN_COUNTRY_LABEL) as (keyof AsianCountries)[]

/** Một ô trên form nhập. */
export type GuestGroup = "local" | "european" | "russian" | keyof AsianDetail | "otherAsian" | "foreignUnknown"

/** Đúng thứ tự trên form. "Chưa rõ" không có ở đây: chỉ hiện khi bản ghi cũ đang có. */
export const GUEST_GROUPS: readonly GuestGroup[] = [
  "local",
  "european",
  "russian",
  "chinese",
  "indian",
  "japanese",
  "korean",
  "otherAsian",
]
export const GUEST_GROUP_LABEL: Record<GuestGroup, string> = {
  local: "Việt",
  european: "Âu",
  russian: "Nga",
  chinese: "Trung",
  indian: "Ấn",
  japanese: "Nhật",
  korean: "Hàn",
  otherAsian: "Á khác",
  foreignUnknown: "Chưa rõ",
}

const isAsianCountry = (group: GuestGroup): group is keyof AsianDetail =>
  (ASIAN_KEYS as readonly string[]).includes(group)
const asianDetailTotal = (detail: AsianDetail): number => ASIAN_KEYS.reduce((sum, key) => sum + detail[key], 0)
const noAsianDetail = (): AsianDetail => ({ chinese: 0, indian: 0, japanese: 0, korean: 0 })

/** Bản ghi có khách Á nhưng chưa ghi là nước nào. */
export const asianUnsplit = (mix: GuestMix): boolean => mix.asian > 0 && !mix.asianDetail

export function guestGroupCount(mix: GuestMix, group: GuestGroup): number {
  if (isAsianCountry(group)) return mix.asianDetail?.[group] ?? 0
  if (group === "otherAsian") return mix.asian - (mix.asianDetail ? asianDetailTotal(mix.asianDetail) : 0)
  return mix[group]
}

/** Quán chia quốc tịch: mọi ô từ 0, Lễ tân tự chọn. Quán không chia: chỉ có tổng, nằm ở `local` và không gửi đi. */
export const newGuestMix = (count: number): GuestMix => emptyGuestMix(guestMixEnabled ? 0 : count)

/** Câu chặn gửi khi form còn chưa có khách nào. */
export const GUESTS_REQUIRED_TEXT = "Chọn số khách theo quốc tịch."

export const emptyGuestMix = (local: number): GuestMix => ({
  local,
  russian: 0,
  european: 0,
  asian: 0,
  foreignUnknown: 0,
})

export const guestMixTotal = (mix: Omit<GuestMix, "asianDetail">): number =>
  GUEST_MIX_KEYS.reduce((sum, key) => sum + mix[key], 0)

export const foreignGuests = (mix: Omit<GuestMix, "asianDetail">): number => guestMixTotal(mix) - mix.local

export function sameGuestMix(left: GuestMix | null | undefined, right: GuestMix | null | undefined): boolean {
  if (!left || !right) return !left && !right
  return (
    GUEST_MIX_KEYS.every((key) => left[key] === right[key]) &&
    ASIAN_KEYS.every((key) => (left.asianDetail?.[key] ?? null) === (right.asianDetail?.[key] ?? null))
  )
}

/** ": Trung 2, Hàn 1" sau số NNN Á; trống khi chưa tách được nước nào. */
export function asianCountriesText(countries: Partial<AsianCountries>): string {
  if (!ASIAN_KEYS.some((key) => countries[key]) && !countries.other) return ""
  return `: ${ASIAN_COUNTRY_KEYS.filter((key) => countries[key])
    .map((key) => `${ASIAN_COUNTRY_LABEL[key]} ${countries[key]}`)
    .join(", ")}`
}

/**
 * "Local 2, NNN Nga 2, NNN Á 1: Hàn 1"; chưa phân loại hoặc toàn khách Local thì không có gì để ghi thêm. NNN Á đứng cuối
 * vì phần chi tiết của nó cũng ngăn bằng dấu phẩy.
 */
export function guestMixText(mix: GuestMix | null | undefined): string {
  if (!guestMixEnabled || !mix || foreignGuests(mix) === 0) return ""
  const asian = mix.asianDetail
    ? asianCountriesText({ ...mix.asianDetail, other: guestGroupCount(mix, "otherAsian") })
    : ""
  return [
    mix.local ? `Local ${mix.local}` : "",
    mix.european ? `NNN Âu ${mix.european}` : "",
    mix.russian ? `NNN Nga ${mix.russian}` : "",
    mix.foreignUnknown ? `NNN chưa rõ ${mix.foreignUnknown}` : "",
    mix.asian ? `NNN Á ${mix.asian}${asian}` : "",
  ]
    .filter(Boolean)
    .join(", ")
}

/** Tổng rỗng để cộng dồn bằng `addToGuestTotals`. */
export const emptyGuestMixTotals = (): GuestMixTotals => ({
  ...emptyGuestMix(0),
  unclassified: 0,
  asianCountries: { ...noAsianDetail(), other: 0, unsplit: 0 },
})

/** Cộng một lượt vào tổng, cùng luật với `guestMixSumSelect` của máy chủ. */
export function addToGuestTotals(totals: GuestMixTotals, mix: GuestMix | null | undefined, guests: number): void {
  if (!mix) {
    totals.unclassified += guests
    return
  }
  for (const key of GUEST_MIX_KEYS) totals[key] += mix[key]
  for (const key of ASIAN_KEYS) totals.asianCountries[key] += guestGroupCount(mix, key)
  totals.asianCountries[asianUnsplit(mix) ? "unsplit" : "other"] += guestGroupCount(mix, "otherAsian")
}

/**
 * Việc 103: hai dòng khách Local / NNN ngay dưới Tổng khách của bản Zalo, bản port của `guestMixLines` phía máy chủ. Phần
 * không vào được hai dòng (chưa phân loại, hoặc Tổng khách có số Lễ tân tự điền) thì ghi ra. 21GAM không có dòng nào.
 */
export function guestMixStatistics(totals: GuestMixTotals | undefined, guests: number): string[] {
  if (!guestMixEnabled || !totals) return []
  const foreign = foreignGuests(totals)
  const groups = [
    `NNN Âu ${totals.european}`,
    `NNN Nga ${totals.russian}`,
    ...(totals.foreignUnknown > 0 ? [`Chưa rõ ${totals.foreignUnknown}`] : []),
    `NNN Á ${totals.asian}${asianCountriesText(totals.asianCountries)}`,
  ]
  const counted = totals.local + foreign + totals.unclassified
  return [
    `Tổng khách Local: ${totals.local}`,
    `Tổng khách NNN: ${foreign} (${groups.join(", ")})`,
    ...(totals.unclassified > 0 ? [`Khách chưa phân loại: ${totals.unclassified}`] : []),
    ...(counted === guests
      ? []
      : [`Lưu ý: hệ thống đếm ${counted} khách, Tổng khách ghi ${guests} vì có số Lễ tân tự điền`]),
  ]
}

/** Câu lỗi của máy chủ (`INVALID_GUEST_MIX`), hoặc null khi tệp hợp lệ. */
export function guestMixError(mix: GuestMix, partySize: number): string | null {
  if (GUEST_MIX_KEYS.some((key) => !Number.isInteger(mix[key]) || mix[key] < 0))
    return "Số khách theo quốc tịch phải là số nguyên từ 0 trở lên."
  return guestMixTotal(mix) === partySize ? null : "Tổng khách theo quốc tịch phải bằng số khách."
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

/**
 * Bản ghi chưa phân loại mà không ai chạm vào, hoặc mở ra rồi để mọi ô bằng 0, thì giữ nguyên: không được tự thành
 * "toàn khách Việt" và không chặn check-in.
 */
export function editedGuests(stored: StoredGuests, mix: GuestMix | null): EditedGuests {
  const untouched = guestMixEnabled && !stored.guestMix && !!mix && guestMixTotal(mix) === 0
  if (!mix || untouched || sameGuestMix(mix, stored.guestMix)) return { partySize: stored.partySize }
  return { partySize: guestMixTotal(mix), guestMix: mix }
}

/** "5 khách (Local 2, NNN Nga 3)" cho các chỗ hiện số khách trên một dòng. */
export function guestCountText(guests: StoredGuests): string {
  const mix = guestMixText(guests.guestMix)
  return `${guests.partySize} khách${mix ? ` (${mix})` : ""}`
}

/**
 * Đặt số khách của một ô, chặn chính ô đó để tổng không quá `max`, không đụng ô khác. Bản ghi cũ đã vượt max vẫn giảm
 * được từng người. Tổng về 0 được: form mới bắt đầu từ 0, nơi gửi mới chặn.
 *
 * Bản ghi chưa tách nước: sửa ô khác giữ nguyên là chưa tách. Chỉ khi thêm một nước cụ thể thì mới thành đã tách, phần
 * còn lại nằm ở "Á khác" ngay trên form.
 */
export function setGuestGroup(mix: GuestMix, group: GuestGroup, count: number, max: number): GuestMix {
  const current = guestGroupCount(mix, group)
  const highest = Math.max(max - (guestMixTotal(mix) - current), current)
  const next = Math.max(0, Math.min(count, highest))
  if (group !== "otherAsian" && !isAsianCountry(group)) return { ...mix, [group]: next }
  const { asianDetail, ...rest } = mix
  const asian = mix.asian + next - current
  if (asian === 0) return { ...rest, asian }
  if (asianUnsplit(mix) && (group === "otherAsian" || next === current)) return { ...rest, asian }
  const detail = asianDetail ?? noAsianDetail()
  return { ...rest, asian, asianDetail: isAsianCountry(group) ? { ...detail, [group]: next } : detail }
}
