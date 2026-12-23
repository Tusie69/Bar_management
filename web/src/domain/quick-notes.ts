/**
 * Ghi chú nhanh theo QUẦY NHẬN ở màn gọi món, theo mockup P8.
 *
 * Bấm một nút là BẬT/TẮT một mẩu ghi chú, không phải ghi đè ô chữ: nhân viên vẫn gõ thêm được "cho chị kia ngồi trong"
 * bên cạnh "Ít đá". Quán đổi bộ này ở trang Cấu hình (207); bộ dưới đây dùng khi quán chưa đổi.
 */
export interface QuickNotes {
  BAR: readonly string[]
  KITCHEN: readonly string[]
}

export const DEFAULT_QUICK_NOTES: QuickNotes = {
  BAR: ["Ít đá", "Không đá", "Ít ngọt", "Thêm chanh"],
  KITCHEN: ["Ít cay", "Không hành", "Ít mặn", "Mang ra sau"],
}
