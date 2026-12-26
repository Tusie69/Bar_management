/**
 * 14/12/2026 — một thông báo Hoàn tác của sơ đồ tại một thời điểm.
 *
 * Máy chủ chỉ hoàn tác lần lượt từ thao tác mới nhất của máy (nút ↶ lùi nhiều bước, 15/12/2026), nên Hoàn
 * tác trên thông báo cũ thường bị từ chối: có thao tác mới thì thông báo cũ ẩn. Check-in chạm đúp đang chờ gửi (5 giây) thì gửi ngay —
 * làm thao tác khác coi như Lễ tân đã chấp nhận check-in kia.
 */
import { toast } from "sonner"
import { deferredCheckIns } from "./deferred-check-in"

export const FLOOR_UNDO_MS = 6000
/** Trả bàn qua vùng hủy là thao tác nặng nhất: Hoàn tác giữ lâu hơn. */
export const END_VISIT_UNDO_MS = 10000

let shownId: string | null = null
let count = 0

function hideFloorUndo(): void {
  if (shownId === null) return
  toast.dismiss(shownId)
  shownId = null
}

/**
 * Ẩn thông báo đang hiện và cấp id cho thông báo mới. 15/12/2026: mỗi thông báo một id. Trước đây dùng
 * lại một id; sonner gỡ thông báo cũ mất vài khung hình + 200 ms, nên thông báo mới tạo trong lúc đó
 * (máy chủ trả lời nhanh) bị gỡ theo và Lễ tân không thấy nút Hoàn tác.
 */
export function nextFloorUndoId(): string {
  hideFloorUndo()
  count += 1
  shownId = `floor-undo-${count}`
  return shownId
}

const actionListeners = new Set<() => void>()

/** Việc phải gửi luôn khi nhân viên bắt đầu thao tác khác trên sơ đồ (đơn gọi món đang chờ 5 giây). */
export function onFloorAction(listener: () => void): () => void {
  actionListeners.add(listener)
  return () => void actionListeners.delete(listener)
}

/** Gọi trước mỗi thao tác chạy ngay trên sơ đồ (kéo thả, chạm đúp, thả vào vùng hủy). */
export function beginFloorAction(): void {
  deferredCheckIns.flushAll()
  for (const listener of actionListeners) listener()
  hideFloorUndo()
}

export function showFloorUndo(message: string, opts: { onUndo?: () => void; durationMs?: number } = {}): void {
  toast.success(message, {
    id: nextFloorUndoId(),
    duration: opts.durationMs ?? FLOOR_UNDO_MS,
    action: opts.onUndo ? { label: "Hoàn tác", onClick: opts.onUndo } : undefined,
  })
}
