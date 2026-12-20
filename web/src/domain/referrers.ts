/**
 * Tag phụ của nguồn đặt bàn (Hưng chốt 20/12/2026; máy chủ: migration 0068, `modules/referrers`).
 *
 * - Nguồn Cổ đông: bắt buộc chọn ít nhất một cổ đông, chọn được nhiều người. Booking tự thành ⭐ Bàn sếp.
 * - Nguồn Nhân sự: chọn tối đa một nhân viên, nhãn "Tên - Vai" (vd. "Bằng - PV").
 * - Nguồn khác: không có tag phụ.
 */
import type { BookingSourceCode } from "./enums"
import type { BookingReferrer, ClaimView, FloorGroup, FloorTableState, ReferrerKind, ReferrerView, StaffRole } from "./models"

export const SHAREHOLDER_SOURCE: BookingSourceCode = "SHAREHOLDER"
export const STAFF_SOURCE: BookingSourceCode = "STAFF"

export const STAFF_ROLES: ReadonlyArray<{ value: StaffRole; tag: string; label: string }> = [
  { value: "LT", tag: "LT", label: "Lễ tân" },
  { value: "PV", tag: "PV", label: "Phục vụ" },
  { value: "BAR", tag: "Bar", label: "Bar" },
  { value: "TN", tag: "TN", label: "Thu ngân" },
  { value: "KHO", tag: "Kho", label: "Kho" },
  { value: "QL", tag: "QL", label: "Quản lý" },
]

/** Sáu cổ đông cố định của mỗi quán (cùng thứ tự với máy chủ). */
export const DEFAULT_SHAREHOLDERS: readonly string[] = ["Mr Việt", "Mr Bình", "Mr Luân", "Mr Lee Kung", "Mr Quang", "Mr Nam"]

export const MAX_REFERRER_NAME_LENGTH = 60

export function referrerLabel(kind: ReferrerKind, displayName: string, staffRole: StaffRole | null): string {
  if (kind === "STAFF" && staffRole) {
    return `${displayName} - ${STAFF_ROLES.find((role) => role.value === staffRole)?.tag ?? staffRole}`
  }
  return displayName
}

/** Loại tag phụ mà nguồn này nhận; `null` = nguồn không có tag phụ. */
export function referrerKindOf(source: BookingSourceCode | null | undefined): ReferrerKind | null {
  return source === SHAREHOLDER_SOURCE ? "SHAREHOLDER" : source === STAFF_SOURCE ? "STAFF" : null
}

/** Lỗi hiện dưới ô chọn tag phụ, cùng luật với máy chủ. `null` khi hợp lệ. */
export function validateReferrerSelection(source: BookingSourceCode, ids: readonly number[]): string | null {
  const kind = referrerKindOf(source)
  if (kind === "SHAREHOLDER" && ids.length === 0) return "Chọn ít nhất một cổ đông."
  if (kind === "STAFF" && ids.length > 1) return "Chỉ chọn một nhân viên."
  return null
}

/** Danh sách id gửi lên máy chủ: chỉ những tag đúng loại của nguồn, giữ thứ tự chọn. */
export function referrerIdsForSource(
  source: BookingSourceCode,
  ids: readonly number[],
  list: readonly ReferrerView[] | undefined,
): number[] {
  const kind = referrerKindOf(source)
  if (!kind) return []
  if (!list) return [...ids]
  const allowed = new Set(list.filter((item) => item.kind === kind).map((item) => item.id))
  return ids.filter((id) => allowed.has(id))
}

/**
 * Hưng chốt 20/12/2026: chọn nguồn Cổ đông thì tự chọn ⭐ Bàn sếp; rời nguồn Cổ đông thì bỏ ⭐ (Lễ tân bấm lại
 * nếu vẫn muốn). Gọi khi Lễ tân đổi nguồn.
 */
export function iconKeysForSourceChange(
  previous: BookingSourceCode,
  next: BookingSourceCode,
  iconKeys: readonly string[],
): string[] {
  if (next === SHAREHOLDER_SOURCE) return iconKeys.includes("star") ? [...iconKeys] : [...iconKeys, "star"]
  if (previous === SHAREHOLDER_SOURCE) return iconKeys.filter((key) => key !== "star")
  return [...iconKeys]
}

/** Khi nguồn là Cổ đông, ⭐ khoá bật: không cho bỏ. */
export function starLockedBySource(source: BookingSourceCode | null | undefined): boolean {
  return source === SHAREHOLDER_SOURCE
}

export function shareholderNames(referrers: readonly BookingReferrer[] | undefined): string[] {
  return (referrers ?? []).filter((item) => item.kind === "SHAREHOLDER").map((item) => item.label)
}

export function staffTag(referrers: readonly BookingReferrer[] | undefined): string | null {
  return (referrers ?? []).find((item) => item.kind === "STAFF")?.label ?? null
}

/** Chỗ giữ này có cổ đông không: nguồn Cổ đông (kể cả booking cũ chưa có tên) hoặc đã có tên cổ đông. */
export function claimHasShareholder(claim: ClaimView | null | undefined): boolean {
  if (!claim) return false
  return claim.sourceCode === SHAREHOLDER_SOURCE || shareholderNames(claim.referrers).length > 0
}

/** Không đếm bàn đã thanh toán (khách sắp về) — Hưng chốt 20/12/2026. */
function countable(claim: ClaimView): boolean {
  return claimHasShareholder(claim) && !claim.paid
}

function claimKey(claim: ClaimView): string {
  if (claim.reservationId !== null) return `r${claim.reservationId}`
  if (claim.visitId !== null) return `v${claim.visitId}`
  if (claim.waitlistEntryId !== null) return `w${claim.waitlistEntryId}`
  return `h${claim.holdId ?? "?"}`
}

export interface ShareholderSpotlight {
  /** Số bàn có cổ đông: một booking = một bàn, cụm bàn ghép tính là 1. */
  count: number
  /** Mọi ô bàn cần sáng lên (mọi bàn của cụm, mọi phiên đang sống có cổ đông). */
  tableIds: number[]
}

/**
 * Nút ⭐ trên sơ đồ (Hưng chốt 20/12/2026): đếm và làm sáng các bàn đang có cổ đông.
 *
 * Đếm theo CHỖ GIỮ (booking / lượt khách), không theo ô bàn: cụm bàn ghép cho một tốp là một bàn. Xét mọi phiên
 * đang sống của bàn (Đã đặt, Sắp tới, Trễ, Có khách), bỏ bàn đã thanh toán; booking huỷ không còn trên sơ đồ.
 */
export function shareholderSpotlight(
  states: ReadonlyMap<number, FloorTableState> | undefined,
  groups?: readonly FloorGroup[],
): ShareholderSpotlight {
  const units = new Map<string, Set<number>>()
  const add = (claim: ClaimView | null | undefined, tableId: number) => {
    if (!claim || !countable(claim)) return
    const key = claimKey(claim)
    const ids = units.get(key) ?? new Set<number>()
    ids.add(tableId)
    for (const id of claim.tableIds ?? []) ids.add(id)
    units.set(key, ids)
  }
  for (const [tableId, state] of states ?? []) {
    add(state.claim, tableId)
    for (const session of state.sessions ?? []) add(session.claim, tableId)
  }
  for (const group of groups ?? []) {
    if (group.claim && countable(group.claim)) {
      const ids = units.get(claimKey(group.claim)) ?? new Set<number>()
      for (const id of group.tableIds) ids.add(id)
      units.set(claimKey(group.claim), ids)
    }
  }
  const tableIds = new Set<number>()
  for (const ids of units.values()) for (const id of ids) tableIds.add(id)
  return { count: units.size, tableIds: [...tableIds].sort((a, b) => a - b) }
}
