import { AppError } from '../../errors/app-error.js'

/** Khách Á theo nước (27/12/2026, migration 0105). Á khác = `asian` trừ bốn số này. */
export interface AsianDetail {
  chinese: number
  indian: number
  japanese: number
  korean: number
}

/**
 * Yêu cầu 22/12/2026 — số khách theo tệp (migration 0073). Đi cùng `party_size` / `guest_count` của booking, lượt
 * khách và mục chờ; `null` là chưa phân loại (dữ liệu cũ, client cũ).
 */
export interface GuestMix {
  local: number
  russian: number
  european: number
  /** TỔNG khách Á, gồm cả phần đã tách nước. */
  asian: number
  /** Khách NNN chưa rõ thuộc tệp nào; chỉ còn ở dữ liệu cũ. */
  foreignUnknown: number
  /** Vắng = không có khách Á, hoặc có mà chưa tách nước. */
  asianDetail?: AsianDetail
}

type GroupKey = Exclude<keyof GuestMix, 'asianDetail'>

const COLUMN_OF = {
  local: 'guests_local',
  russian: 'guests_russian',
  european: 'guests_european',
  asian: 'guests_asian',
  foreignUnknown: 'guests_foreign_unknown',
} as const satisfies Record<GroupKey, string>

const ASIAN_COLUMN_OF = {
  chinese: 'guests_chinese',
  indian: 'guests_indian',
  japanese: 'guests_japanese',
  korean: 'guests_korean',
} as const satisfies Record<keyof AsianDetail, string>

type GroupColumn = (typeof COLUMN_OF)[GroupKey]
type AsianColumn = (typeof ASIAN_COLUMN_OF)[keyof AsianDetail]

export type GuestMixRow = Record<GroupColumn | AsianColumn, number | null>

/** Khách Á cộng qua nhiều lượt. Sáu số cộng lại bằng `asian`; `unsplit` là phần của các dòng chưa tách nước. */
export interface AsianCountries extends AsianDetail {
  other: number
  unsplit: number
}

/** Số khách theo tệp cộng qua nhiều lượt. Năm tệp và `unclassified` cộng lại bằng tổng khách của các lượt đó. */
export type GuestMixTotals = Omit<GuestMix, 'asianDetail'> & { unclassified: number; asianCountries: AsianCountries }

export type GuestMixTotalsRow = Record<
  GroupColumn | AsianColumn | 'guests_unclassified' | 'guests_asian_unsplit', number | string | null>

const KEYS = Object.keys(COLUMN_OF) as GroupKey[]
const ASIAN_KEYS = Object.keys(ASIAN_COLUMN_OF) as (keyof AsianDetail)[]
const COLUMNS: readonly string[] = [...Object.values(COLUMN_OF), ...Object.values(ASIAN_COLUMN_OF)]

/** Các cột cho danh sách cột của INSERT; giá trị theo cùng thứ tự ở `guestMixValues`. */
export const guestMixColumns = COLUMNS.join(', ')

/** Dấu `?` tương ứng `guestMixColumns`. */
export const guestMixPlaceholders = COLUMNS.map(() => '?').join(', ')

export const guestMixAssignments = COLUMNS.map((column) => `${column} = ?`).join(', ')

export function guestMixValues(mix: GuestMix | null | undefined): (number | null)[] {
  return [
    ...KEYS.map((key) => mix?.[key] ?? null),
    ...ASIAN_KEYS.map((key) => mix?.asianDetail?.[key] ?? null),
  ]
}

/**
 * Các cột cho SELECT, tên cột giữ nguyên để `guestMixFromRow` đọc. Khi số khách có thể đến từ hai bảng, `source` phải
 * chọn bảng theo DÒNG (vd. `IF(r.id IS NULL, w.x, r.x)`), không COALESCE từng cột: tệp của hai dòng không được trộn.
 */
export function guestMixSelect(source: (column: string) => string): string {
  return COLUMNS.map((column) => `${source(column)} AS ${column}`).join(', ')
}

/** Tổng từng tệp, từng nước Á và số khách chưa phân loại, đọc bằng `guestMixTotalsFromRow`. */
export function guestMixSumSelect(alias: string, guestsColumn: string): string {
  const asian = ASIAN_KEYS.map((key) => `${alias}.${ASIAN_COLUMN_OF[key]}`)
  // Cùng luật với `asianDetailOf`: NULL ở bất kỳ cột nào làm phép so ra NULL, tức là chưa tách.
  const split = `${asian.join(' + ')} <= ${alias}.guests_asian`
  return [
    ...Object.values(COLUMN_OF).map((column) => `SUM(${alias}.${column}) AS ${column}`),
    ...ASIAN_KEYS.map((key) => `SUM(IF(${split}, ${alias}.${ASIAN_COLUMN_OF[key]}, 0)) AS ${ASIAN_COLUMN_OF[key]}`),
    `SUM(IF(${split}, 0, COALESCE(${alias}.guests_asian, 0))) AS guests_asian_unsplit`,
    `SUM(IF(${alias}.guests_local IS NULL, ${alias}.${guestsColumn}, 0)) AS guests_unclassified`,
  ].join(', ')
}

export function guestMixTotal(mix: Omit<GuestMix, 'asianDetail'>): number {
  return KEYS.reduce((sum, key) => sum + mix[key], 0)
}

const asianDetailTotal = (detail: AsianDetail): number => ASIAN_KEYS.reduce((sum, key) => sum + detail[key], 0)

/** Không có khách Á thì không giữ chi tiết: bản cũ thêm khách Á sau đó sẽ đọc ra "chưa tách", không phải "Á khác". */
function withAsianDetail(mix: GuestMix, detail: AsianDetail | null): GuestMix {
  return detail && mix.asian > 0 && asianDetailTotal(detail) <= mix.asian ? { ...mix, asianDetail: detail } : mix
}

function parseCounts<Key extends string>(value: unknown, keys: readonly Key[]): Record<Key, number> {
  const source = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>
  const counts = {} as Record<Key, number>
  for (const key of keys) {
    const count = source[key]
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
      throw new AppError(400, 'INVALID_GUEST_MIX', 'Số khách theo quốc tịch phải là số nguyên từ 0 trở lên.')
    }
    counts[key] = count
  }
  return counts
}

/** Đọc `guestMix` client gửi. Không gửi là chưa phân loại; đã gửi thì phải đủ năm số và khớp số khách. */
export function parseGuestMix(value: unknown, partySize: number): GuestMix | null {
  if (value === undefined || value === null) return null
  const mix: GuestMix = parseCounts(value, KEYS)
  if (guestMixTotal(mix) !== partySize) {
    throw new AppError(400, 'INVALID_GUEST_MIX', 'Tổng khách theo quốc tịch phải bằng số khách.')
  }
  const sent = (value as Record<string, unknown>).asianDetail
  if (sent === undefined || sent === null) return mix
  const detail = parseCounts(sent, ASIAN_KEYS)
  if (asianDetailTotal(detail) > mix.asian) {
    throw new AppError(400, 'INVALID_GUEST_MIX', 'Khách Trung, Ấn, Nhật, Hàn cộng lại không được nhiều hơn tổng khách Á.')
  }
  return withAsianDetail(mix, detail)
}

export function guestMixFromRow(row: GuestMixRow): GuestMix | null {
  if (row.guests_local === null) return null
  const mix = Object.fromEntries(KEYS.map((key) => [key, Number(row[COLUMN_OF[key]])])) as unknown as GuestMix
  // Thiếu một nước, hoặc bốn nước cộng lại nhiều hơn tổng (bản cũ vừa sửa tổng): coi là chưa tách.
  if (ASIAN_KEYS.some((key) => row[ASIAN_COLUMN_OF[key]] == null)) return mix
  return withAsianDetail(
    mix, Object.fromEntries(ASIAN_KEYS.map((key) => [key, Number(row[ASIAN_COLUMN_OF[key]])])) as unknown as AsianDetail)
}

export function guestMixTotalsFromRow(row: GuestMixTotalsRow | undefined): GuestMixTotals {
  const count = (column: keyof GuestMixTotalsRow): number => Number(row?.[column] ?? 0)
  const mix = Object.fromEntries(KEYS.map((key) => [key, count(COLUMN_OF[key])])) as unknown as Record<GroupKey, number>
  const detail = Object.fromEntries(
    ASIAN_KEYS.map((key) => [key, count(ASIAN_COLUMN_OF[key])])) as unknown as AsianDetail
  const unsplit = count('guests_asian_unsplit')
  return {
    ...mix, unclassified: count('guests_unclassified'),
    asianCountries: { ...detail, other: mix.asian - asianDetailTotal(detail) - unsplit, unsplit },
  }
}

/** Cộng hai tổng, vd. báo cáo gộp nhiều quán. */
export function addGuestMixTotals(
  left: GuestMixTotals, right: GuestMixTotals, add: (a: number, b: number) => number = (a, b) => a + b,
): GuestMixTotals {
  const total = { ...left, asianCountries: { ...left.asianCountries } }
  for (const key of [...KEYS, 'unclassified'] as const) total[key] = add(left[key], right[key])
  for (const key of [...ASIAN_KEYS, 'other', 'unsplit'] as const) {
    total.asianCountries[key] = add(left.asianCountries[key], right.asianCountries[key])
  }
  return total
}

export function sameGuestMix(left: GuestMix | null, right: GuestMix | null): boolean {
  if (left === null || right === null) return left === right
  return guestMixValues(left).every((count, index) => count === guestMixValues(right)[index])
}

const ASIAN_LABELS: Record<keyof AsianCountries, string> = {
  chinese: 'Trung', indian: 'Ấn', japanese: 'Nhật', korean: 'Hàn', other: 'Á khác', unsplit: 'chưa tách nước',
}

/** ": Trung 2, Hàn 1" sau số NNN Á; trống khi chưa tách được nước nào. */
export function asianCountriesText(countries: Partial<AsianCountries>): string {
  if (!ASIAN_KEYS.some((key) => countries[key]) && !countries.other) return ''
  const parts = (Object.keys(ASIAN_LABELS) as (keyof AsianCountries)[])
    .flatMap((key) => (countries[key] ? [`${ASIAN_LABELS[key]} ${countries[key]}`] : []))
  return parts.length ? `: ${parts.join(', ')}` : ''
}

/**
 * Chữ in trong text Zalo: "Local 2, NNN Nga 2, NNN Á 1: Hàn 1". Chưa phân loại hoặc chỉ có khách Local thì để trống.
 * NNN Á đứng cuối vì phần chi tiết của nó cũng ngăn bằng dấu phẩy. Bản web: `web/src/domain/guest-mix.ts`.
 */
export function guestMixText(mix: GuestMix | null): string {
  if (mix === null || guestMixTotal(mix) === mix.local) return ''
  const detail = mix.asianDetail
  const asian = detail ? asianCountriesText({ ...detail, other: mix.asian - asianDetailTotal(detail) }) : ''
  return [
    mix.local ? `Local ${mix.local}` : '', mix.european ? `NNN Âu ${mix.european}` : '',
    mix.russian ? `NNN Nga ${mix.russian}` : '', mix.foreignUnknown ? `NNN chưa rõ ${mix.foreignUnknown}` : '',
    mix.asian ? `NNN Á ${mix.asian}${asian}` : '',
  ].filter(Boolean).join(', ')
}
