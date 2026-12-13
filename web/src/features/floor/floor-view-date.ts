import type { BusinessDate } from "@/lib/time"
import { useUi } from "@/state/ui"

/**
 * 13/12/2026 — ngày Lễ tân đang xem trên sơ đồ, khi xem theo ngày. Đang xem trực tiếp thì undefined (hôm nay).
 *
 * Mỗi ngày một sơ đồ cụm: ghép, thêm, bỏ bàn hay tách cụm gửi kèm ngày này và chỉ sửa sơ đồ của ngày đó;
 * các ngày khác vẫn giữ cụm mặc định.
 */
export function floorViewBusinessDate(): BusinessDate | undefined {
  const ui = useUi.getState()
  return ui.floorMode === "live" ? undefined : ui.availDate
}

/** `{ businessDate }` của ngày đang xem để trộn vào lời gọi API cụm bàn; xem trực tiếp thì rỗng. */
export function floorViewDay(): { businessDate?: BusinessDate } {
  const businessDate = floorViewBusinessDate()
  return businessDate ? { businessDate } : {}
}
