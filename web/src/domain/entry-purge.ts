import type { BusinessDate } from "@/lib/time"

/** 22/12/2026: xóa hẳn một lượt nhập nhầm; dùng chung cho điện thoại, máy tính và hai bản API. */
export interface PurgeEntryInput {
  id: number
  /** Phiên bản của booking (`purgeBooking`) hoặc của lượt khách (`purgeVisit`). */
  version: number
}

export interface PurgeTarget extends PurgeEntryInput {
  kind: "booking" | "visit"
}

/**
 * Ngày nào thì được xóa hẳn (Hưng chốt 25/12/2026: bấm Hủy booking hay Nhả bàn đều phải có lựa chọn này).
 * Booking: ngày đang chạy và các ngày sau. Khách đang ngồi: chỉ ngày đang chạy. Ngày đã qua thì không, vì báo cáo đã chốt.
 */
export function canPurgeOnDate(
  kind: PurgeTarget["kind"],
  businessDate: BusinessDate | undefined,
  today: BusinessDate,
): boolean {
  if (businessDate === undefined) return false
  return kind === "booking" ? businessDate >= today : businessDate === today
}

export const PURGE_ENTRY_TEXT = {
  button: "Xóa hẳn (nhập nhầm)",
  title: "Xóa hẳn lượt nhập nhầm?",
  body: "Xóa hẳn, không khôi phục được. Tên, SĐT và lượt nhập này biến mất, không tính vào Bàn Huỷ hay báo cáo.",
  confirm: "Xóa hẳn",
  done: "Đã xóa hẳn lượt nhập nhầm.",
} as const
