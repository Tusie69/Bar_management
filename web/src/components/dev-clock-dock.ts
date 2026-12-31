/**
 * Chỗ đậu của nút Đồng hồ Dev, tính theo tỉ lệ 0–1 trong khung màn hình (0 = trái/trên, 1 = phải/dưới) nên xoay
 * máy hay đổi cỡ cửa sổ thì nút vẫn nằm đúng mép. Khi đậu, ít nhất một trục luôn là 0 hoặc 1.
 */
export interface DevClockDock {
  x: number
  y: number
}

/** Góc dưới trái: dưới tường, bên trái chữ LỐI VÀO, không che sơ đồ bàn. */
export const DEFAULT_DOCK: DevClockDock = { x: 0, y: 1 }

const STORAGE_KEY = "21gam.dev-clock.dock"

const clamp = (value: number) => Math.min(1, Math.max(0, value))

/** Vị trí khi ngón tay đã đi `dx`, `dy` px. `free` là quãng px nút còn chạy được trên mỗi trục. */
export function moveDock(from: DevClockDock, dx: number, dy: number, free: { width: number; height: number }) {
  return {
    x: free.width > 0 ? clamp(from.x + dx / free.width) : from.x,
    y: free.height > 0 ? clamp(from.y + dy / free.height) : from.y,
  }
}

/** Thả tay: dính vào mép gần nhất tính theo px, giữ nguyên trục còn lại (như AssistiveTouch). */
export function snapDock(dock: DevClockDock, free: { width: number; height: number }): DevClockDock {
  const toX = Math.min(dock.x, 1 - dock.x) * free.width
  const toY = Math.min(dock.y, 1 - dock.y) * free.height
  return toX <= toY ? { x: dock.x < 0.5 ? 0 : 1, y: dock.y } : { x: dock.x, y: dock.y < 0.5 ? 0 : 1 }
}

const isRatio = (value: unknown): value is number => typeof value === "number" && value >= 0 && value <= 1

export function parseDock(raw: string | null): DevClockDock {
  try {
    const value = JSON.parse(raw ?? "null") as Partial<DevClockDock> | null
    if (value && isRatio(value.x) && isRatio(value.y)) return { x: value.x, y: value.y }
  } catch {
    // Giá trị hỏng: dùng chỗ mặc định.
  }
  return DEFAULT_DOCK
}

export function loadDock(): DevClockDock {
  try {
    return parseDock(window.localStorage.getItem(STORAGE_KEY))
  } catch {
    return DEFAULT_DOCK
  }
}

export function saveDock(dock: DevClockDock) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(dock))
  } catch {
    // Trình duyệt chặn lưu trữ: nút vẫn kéo được, chỉ không nhớ chỗ.
  }
}
