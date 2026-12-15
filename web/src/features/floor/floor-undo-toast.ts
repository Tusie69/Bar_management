/**
 * 14/12/2026 — một thông báo Hoàn tác của sơ đồ tại một thời điểm.
 *
 * Máy chủ chỉ hoàn tác lần lượt từ thao tác mới nhất của máy (nút ↶ lùi nhiều bước, 15/12/2026), nên Hoàn
 * tác trên thông báo cũ thường bị từ chối: có thao tác mới thì thông báo cũ ẩn. Check-in chạm đúp đang chờ gửi (5 giây) thì gửi ngay —
 * làm thao tác khác coi như Lễ tân đã chấp nhận check-in kia.
 */
import { toast } from "sonner"
import { deferredCheckIns } from "./deferred-check-in"

export const FLOOR_UNDO_TOAST_ID = "floor-undo"
export const FLOOR_UNDO_MS = 6000
/** Trả bàn qua vùng hủy là thao tác nặng nhất: Hoàn tác giữ lâu hơn. */
export const END_VISIT_UNDO_MS = 10000

/** Gọi trước mỗi thao tác chạy ngay trên sơ đồ (kéo thả, chạm đúp, thả vào vùng hủy). */
export function beginFloorAction(): void {
  deferredCheckIns.flushAll()
  toast.dismiss(FLOOR_UNDO_TOAST_ID)
}

export function showFloorUndo(message: string, opts: { onUndo?: () => void; durationMs?: number } = {}): void {
  toast.success(message, {
    id: FLOOR_UNDO_TOAST_ID,
    duration: opts.durationMs ?? FLOOR_UNDO_MS,
    // sonner gộp vào thông báo cùng id còn đang hiện: ghi đè rõ để không giữ lại dòng phụ / nút cũ.
    description: undefined,
    action: opts.onUndo ? { label: "Hoàn tác", onClick: opts.onUndo } : undefined,
  })
}
