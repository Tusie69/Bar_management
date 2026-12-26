/** Các cử chỉ trên máy Phục vụ, cho trang "Thao tác" của chú giải. Chỉ liệt kê cử chỉ mà vai này dùng được. */
import type { GestureRow } from "@/features/floor/gesture-rows"

export function waiterGestureRows({
  canOrder,
  canMove,
  canGroup,
  canCombine,
}: {
  canOrder: boolean
  canMove: boolean
  canGroup: boolean
  canCombine: boolean
}): GestureRow[] {
  const rows: GestureRow[] = [{ title: "Chạm bàn", text: "Mở cửa sổ của bàn đó." }]
  if (canOrder)
    rows.push(
      { title: "Chạm đúp bàn có khách", text: "Vào thẳng Gọi món." },
      { title: "Giữ nút Ly, Chai hoặc dấu cộng", text: "Chọn nhanh số lượng cần thêm." },
      { title: "Hoàn tác sau khi gửi", text: "Trong 5 giây, đơn chưa xuống quầy và món quay lại giỏ." },
    )
  if (canMove) rows.push({ title: "Giữ bàn có khách rồi kéo", text: "Thả lên bàn trống để đổi bàn." })
  if (canGroup || canCombine)
    rows.push({ title: "Giữ bàn trống rồi kéo", text: "Thả lên bàn khác để ghép. Kéo ra ngoài cụm để tách." })
  if (canGroup) rows.push({ title: "Bấm Ghép bàn rồi rê", text: "Chọn mọi bàn ngón tay đi qua." })
  return rows
}
