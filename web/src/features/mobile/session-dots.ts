import type { SessionNo, TableSessionView } from "@/domain/models"

/**
 * Đề xuất Lễ tân 05/12/2026 (a Hưng duyệt): bấm số phiên cạnh dấu X trên cửa sổ bàn.
 * - "book": phiên trống → mở form Đặt bàn đã chọn sẵn bàn và phiên đó.
 * - "open": phiên khác đã có booking → mở booking đó.
 * - null: phiên đang hiện, khách walk-in đang ngồi, hoặc bàn không nhận đặt (ngưng phục vụ, sơ cua, không có quyền).
 */
export function sessionDotAction(
  session: TableSessionView | undefined,
  shownSessionNo: SessionNo | undefined,
  canBookEmpty: boolean,
): "book" | "open" | null {
  if (!session) return canBookEmpty ? "book" : null
  if (session.sessionNo === shownSessionNo) return null
  return session.reservationId ? "open" : null
}
