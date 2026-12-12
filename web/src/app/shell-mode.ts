import type { RoleCode } from "@/domain/enums"

/**
 * NA-38: Receptionist uses the MobileApp reception experience at ALL viewport widths.
 * Every other role keeps the 768px mobile/desktop shell split.
 */
export function shouldUseMobileShell(role: RoleCode, isMobile: boolean): boolean {
  return role === "RECEPTIONIST" || isMobile
}

/**
 * NA-53: những URL một phiên Lễ tân được mở. Mọi URL khác đưa về sơ đồ bàn, vì
 * Lễ tân không có dữ liệu để đọc ở màn của vai khác.
 *
 * `/guests` nằm trong danh sách này từ NA-53: màn tra cứu khách (tên, SĐT đầy
 * đủ, lịch sử đặt/đến mọi ngày) dựng riêng cho Lễ tân. Thiếu nó thì chính vai
 * được cấp `customer.directory.lookup` lại là vai duy nhất không vào được màn
 * đó — mở `/guests` sẽ bị đẩy về `/floor`.
 */
export const RECEPTIONIST_PATHS: ReadonlySet<string> = new Set([
  "/floor",
  "/cancel-payment",
  "/guests",
  "/shareholders",
])

export function receptionistCanOpen(pathname: string): boolean {
  return RECEPTIONIST_PATHS.has(pathname)
}
