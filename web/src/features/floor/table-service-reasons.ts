/**
 * Lý do ngưng / mở lại phục vụ một bàn.
 *
 * Nằm riêng vì từ 05/12/2026 cả hai bảng chi tiết bàn đều dùng: bản máy tính
 * (`table-detail.tsx`) và bản điện thoại (`mobile/map.tsx`). Lễ tân làm việc trên
 * điện thoại, nên nếu chỉ bản máy tính mở lại được bàn thì quyết định "coi bàn 21
 * là bàn bình thường" chỉ đúng một nửa.
 */
export const TABLE_OOS_REASONS = [
  { value: "Bàn hỏng / bảo trì", label: "Bàn hỏng / bảo trì" },
  { value: "Sự cố khu vực / vệ sinh", label: "Sự cố khu vực / vệ sinh" },
  { value: "OTHER", label: "Khác" },
]

export const TABLE_ACTIVE_REASONS = [
  { value: "Đã khắc phục xong sự cố", label: "Đã khắc phục xong sự cố" },
  { value: "Bảo trì hoàn tất", label: "Bảo trì hoàn tất" },
  { value: "OTHER", label: "Lý do khác" },
]

/** Gộp lý do chọn sẵn với ghi chú thành một dòng cho nhật ký. */
export function formatServiceReason(reason: string | null, note: string): string {
  const trimmed = note.trim()
  if (reason === "OTHER") return trimmed
  return trimmed ? `${reason}: ${trimmed}` : (reason ?? "")
}
