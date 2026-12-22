/** 22/12/2026: xóa hẳn một lượt nhập nhầm; dùng chung cho điện thoại, máy tính và hai bản API. */
export interface PurgeEntryInput {
  id: number
  /** Phiên bản của booking (`purgeBooking`) hoặc của lượt khách (`purgeVisit`). */
  version: number
}

export interface PurgeTarget extends PurgeEntryInput {
  kind: "booking" | "visit"
}

export const PURGE_ENTRY_TEXT = {
  button: "Xóa hẳn (nhập nhầm)",
  title: "Xóa hẳn lượt nhập nhầm?",
  body: "Xóa hẳn, không khôi phục được. Tên, SĐT và lượt nhập này biến mất, không tính vào Bàn Huỷ hay báo cáo.",
  confirm: "Xóa hẳn",
  done: "Đã xóa hẳn lượt nhập nhầm.",
} as const
