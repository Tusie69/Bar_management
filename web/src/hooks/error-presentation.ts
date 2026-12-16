/**
 * Lỗi máy chủ hiện thế nào (16/12/2026).
 *
 * Trước đây mọi 409 mở hộp "Dữ liệu vừa thay đổi" với nút "Đã hiểu, xem dữ liệu mới", kể cả khi
 * máy chủ chỉ từ chối theo luật (ghép bàn khác khu, ghép hai booking…). Không có dữ liệu nào vừa
 * đổi, tải lại cũng không giúp gì, mà lễ tân thì tưởng hệ thống hỏng.
 *
 * Giờ chỉ mở hộp xung đột khi dữ liệu thật sự vừa đổi trên máy khác (danh sách dưới). Mọi lỗi
 * còn lại, kể cả mã mới chưa có ở đây, là một thông báo ngắn.
 */

/** Dữ liệu vừa đổi trên máy khác: mở hộp xung đột, đóng hộp thì tải lại dữ liệu. */
const DATA_CONFLICT_TITLE: Record<string, string> = {
  VERSION_CONFLICT: "Dữ liệu vừa thay đổi",
  TABLE_GROUP_CONFLICT: "Dữ liệu vừa thay đổi",
  GROUP_STATE_CHANGED: "Dữ liệu vừa thay đổi",
  GROUP_STATE_INCONSISTENT: "Dữ liệu vừa thay đổi",
  CONCURRENT_UPDATE_RETRY: "Dữ liệu vừa thay đổi",
  RESOURCE_CONFLICT: "Dữ liệu vừa thay đổi",
  ALLOCATION_MOVE_CONFLICT: "Dữ liệu vừa thay đổi",
  ALLOCATION_RELEASE_CONFLICT: "Dữ liệu vừa thay đổi",
  BOOKING_HOLD_CONFLICT: "Dữ liệu vừa thay đổi",
  TURN_ORDINAL_CONFLICT: "Dữ liệu vừa thay đổi",
  DUPLICATE_PAIR_CHANGED: "Dữ liệu vừa thay đổi",
  BILL_TOTAL_CHANGED: "Dữ liệu vừa thay đổi",
  TABLE_CONFLICT: "Bàn không còn trống",
  TABLE_ALREADY_OCCUPIED: "Bàn không còn trống",
  ENTRY_ALREADY_CLAIMED: "Người khác đang liên hệ",
  UNDO_CONFLICT_MODIFIED: "Không thể hoàn tác",
}

/** Luật từ chối có tiêu đề riêng; thông báo ngắn hiện tiêu đề này, câu chi tiết bên dưới. */
const RULE_TITLE: Record<string, string> = {
  TABLE_GROUP_MULTIPLE_CLAIMS: "Không ghép được hai booking",
  TABLE_GROUP_MIXED_STATE: "Không ghép bàn trống với bàn đang có khách",
  TABLE_ALREADY_GROUPED: "Bàn đã thuộc cụm khác",
  // Backend trả GROUP_SYMBOL_UNAVAILABLE, mock trả NO_SYMBOL_AVAILABLE.
  NO_SYMBOL_AVAILABLE: "Hết ký hiệu ghép bàn",
  GROUP_SYMBOL_UNAVAILABLE: "Hết ký hiệu ghép bàn",
}

export type ErrorPresentation = { kind: "dialog"; title: string } | { kind: "toast"; title?: string }

export function errorPresentation(code: string, _status: number): ErrorPresentation {
  const conflictTitle = DATA_CONFLICT_TITLE[code] ?? (code.endsWith("_VERSION_CONFLICT") ? "Dữ liệu vừa thay đổi" : undefined)
  if (conflictTitle) return { kind: "dialog", title: conflictTitle }
  const title = RULE_TITLE[code]
  return title ? { kind: "toast", title } : { kind: "toast" }
}
