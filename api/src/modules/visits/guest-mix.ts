import { AppError } from '../../errors/app-error.js'

/**
 * Yêu cầu 22/12/2026 — số khách theo tệp (migration 0073). Đi cùng `party_size` / `guest_count` của booking, lượt
 * khách và mục chờ; `null` là chưa phân loại (dữ liệu cũ, client cũ).
 */
export interface GuestMix {
  local: number
  russian: number
  european: number
  asian: number
  /** Khách nước ngoài chưa rõ thuộc tệp nào. */
  foreignUnknown: number
}

export interface GuestMixRow {
  guests_local: number | null
  guests_russian: number | null
  guests_european: number | null
  guests_asian: number | null
  guests_foreign_unknown: number | null
}

/** Số khách theo tệp cộng qua nhiều lượt. Sáu số cộng lại bằng tổng khách của các lượt đó. */
export type GuestMixTotals = GuestMix & { unclassified: number }

export type GuestMixTotalsRow = Record<keyof GuestMixRow | 'guests_unclassified', number | string | null>

const COLUMN_OF = {
  local: 'guests_local',
  russian: 'guests_russian',
  european: 'guests_european',
  asian: 'guests_asian',
  foreignUnknown: 'guests_foreign_unknown',
} as const satisfies Record<keyof GuestMix, keyof GuestMixRow>

const KEYS = Object.keys(COLUMN_OF) as (keyof GuestMix)[]
const COLUMNS = Object.values(COLUMN_OF)

/** Năm cột cho danh sách cột của INSERT; giá trị theo cùng thứ tự ở `guestMixValues`. */
export const guestMixColumns = COLUMNS.join(', ')

export const guestMixAssignments = COLUMNS.map((column) => `${column} = ?`).join(', ')

export function guestMixValues(mix: GuestMix | null | undefined): (number | null)[] {
  return KEYS.map((key) => mix?.[key] ?? null)
}

/**
 * Năm cột cho SELECT, tên cột giữ nguyên để `guestMixFromRow` đọc. Khi số khách có thể đến từ hai bảng, `source` phải
 * chọn bảng theo DÒNG (vd. `IF(r.id IS NULL, w.x, r.x)`), không COALESCE từng cột: tệp của hai dòng không được trộn.
 */
export function guestMixSelect(source: (column: string) => string): string {
  return COLUMNS.map((column) => `${source(column)} AS ${column}`).join(', ')
}

/** Tổng từng tệp và số khách chưa phân loại, đọc bằng `guestMixTotalsFromRow`. */
export function guestMixSumSelect(alias: string, guestsColumn: string): string {
  return `${guestMixSelect((column) => `SUM(${alias}.${column})`)},
    SUM(IF(${alias}.guests_local IS NULL, ${alias}.${guestsColumn}, 0)) AS guests_unclassified`
}

export function guestMixTotal(mix: GuestMix): number {
  return KEYS.reduce((sum, key) => sum + mix[key], 0)
}

/** Đọc `guestMix` client gửi. Không gửi là chưa phân loại; đã gửi thì phải đủ năm số và khớp số khách. */
export function parseGuestMix(value: unknown, partySize: number): GuestMix | null {
  if (value === undefined || value === null) return null
  const source = value as Record<string, unknown>
  const mix = {} as GuestMix
  for (const key of KEYS) {
    const count = source[key]
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
      throw new AppError(400, 'INVALID_GUEST_MIX', 'Số khách theo tệp phải là số nguyên từ 0 trở lên.')
    }
    mix[key] = count
  }
  if (guestMixTotal(mix) !== partySize) {
    throw new AppError(400, 'INVALID_GUEST_MIX', 'Tổng khách theo tệp phải bằng số khách.')
  }
  return mix
}

export function guestMixFromRow(row: GuestMixRow): GuestMix | null {
  if (row.guests_local === null) return null
  return Object.fromEntries(KEYS.map((key) => [key, Number(row[COLUMN_OF[key]])])) as unknown as GuestMix
}

export function guestMixTotalsFromRow(row: GuestMixTotalsRow | undefined): GuestMixTotals {
  const mix = Object.fromEntries(KEYS.map((key) => [key, Number(row?.[COLUMN_OF[key]] ?? 0)])) as unknown as GuestMix
  return { ...mix, unclassified: Number(row?.guests_unclassified ?? 0) }
}

export function sameGuestMix(left: GuestMix | null, right: GuestMix | null): boolean {
  if (left === null || right === null) return left === right
  return KEYS.every((key) => left[key] === right[key])
}

const LABELS: Record<keyof GuestMix, string> = {
  local: 'Việt', russian: 'Nga', european: 'Âu', asian: 'Á', foreignUnknown: 'nước ngoài',
}

/** Chữ in trong text Zalo: "2 Việt, 2 Nga, 1 Á". Chưa phân loại hoặc chỉ có khách Việt thì để trống. */
export function guestMixText(mix: GuestMix | null): string {
  if (mix === null || guestMixTotal(mix) === mix.local) return ''
  return KEYS.filter((key) => mix[key] > 0).map((key) => `${mix[key]} ${LABELS[key]}`).join(', ')
}
