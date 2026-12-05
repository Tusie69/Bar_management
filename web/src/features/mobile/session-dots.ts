import type { SessionNo, TableSessionView } from "@/domain/models"

/**
 * Bấm số phiên cạnh dấu X trên cửa sổ bàn.
 * - "book" (đề xuất Lễ tân 05/12/2026): phiên trống → mở form Đặt bàn đã chọn sẵn bàn và phiên đó.
 * - "focus" (a Hưng sửa 05/12/2026): phiên khác đang có khách hoặc booking → cửa sổ bàn chuyển hẳn
 *   sang phiên đó, đủ thao tác như khi chạm ô bàn (ghép/tách, gọi khách, khách đã đến...).
 * - "open": dữ liệu cũ chưa mang chỗ giữ của phiên → chỉ mở được booking của phiên.
 * - null: phiên đang hiện, hoặc phiên trống trên bàn không nhận đặt (ngưng phục vụ, sơ cua, không có quyền).
 */
export function sessionDotAction(
  session: TableSessionView | undefined,
  shownSessionNo: SessionNo | undefined,
  canBookEmpty: boolean,
): "book" | "focus" | "open" | null {
  if (!session) return canBookEmpty ? "book" : null
  if (session.sessionNo === shownSessionNo) return null
  if (session.claim) return "focus"
  return session.reservationId ? "open" : null
}
