/**
 * 17/12/2026 — thùng rác khi kéo bàn.
 *
 * Trước đây kéo bàn để huỷ / tách / trả bàn phải thả vào một khu cố định trên sơ đồ (khung khách
 * quầy bar ở cơ sở 1, ô "Kéo vào để huỷ" ở MID9, Bếp mở ở Blank). Giờ cả ba cơ sở dùng chung một
 * thùng rác chỉ hiện lúc kéo, đặt vào chỗ trống trên màn:
 *
 * 1. Ưu tiên dải dưới, càng sát góc càng tốt.
 * 2. Dải dưới không còn chỗ trống thì lên dải trên.
 * 3. Không đâu trống hẳn thì để ở dải trên, chỗ đè ít nhất.
 *
 * Mọi toạ độ là pixel màn hình, gốc ở góc trên trái của khung sơ đồ đang thấy.
 */

export interface PlainRect {
  x: number
  y: number
  w: number
  h: number
}

/** Cạnh thùng rác (px): đủ cho cả đầu ngón tay cái, theo yêu cầu 17/12/2026. */
export const TRASH_SIZE = 64
/** Khoảng cách tối thiểu tới mép khung và tới vật cản. */
export const TRASH_MARGIN = 8
/** Bước dò chỗ trống. */
const STEP = 4
/** Dò trong dải cao bao nhiêu phần khung, tính từ mép dưới (hoặc mép trên). */
const BAND = 0.3

function overlap(a: PlainRect, b: PlainRect): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

function grow(r: PlainRect, by: number): PlainRect {
  return { x: r.x - by, y: r.y - by, w: r.w + by * 2, h: r.h + by * 2 }
}

interface Candidate {
  rect: PlainRect
  /** Lệch khỏi mép (dưới hoặc trên) theo chiều dọc. */
  dy: number
  /** Khoảng cách ngang tới góc gần nhất. */
  dx: number
}

function band(area: { w: number; h: number }, size: number, edge: "bottom" | "top"): Candidate[] {
  const out: Candidate[] = []
  const maxX = area.w - TRASH_MARGIN - size
  const maxDy = Math.max(0, Math.min(area.h * BAND, area.h - size - TRASH_MARGIN * 2))
  if (maxX < TRASH_MARGIN) return out
  for (let dy = 0; dy <= maxDy; dy += STEP) {
    const y = edge === "bottom" ? area.h - TRASH_MARGIN - size - dy : TRASH_MARGIN + dy
    for (let x = TRASH_MARGIN; x <= maxX; x += STEP) {
      out.push({ rect: { x, y, w: size, h: size }, dy, dx: Math.min(x - TRASH_MARGIN, maxX - x) })
    }
    // Bước dò không chia hết thì vẫn thử sát mép phải.
    if ((maxX - TRASH_MARGIN) % STEP !== 0) {
      out.push({ rect: { x: maxX, y, w: size, h: size }, dy, dx: 0 })
    }
  }
  // Gần mép trước, rồi gần góc: góc dưới là chỗ Lễ tân quen kéo tới nhất.
  return out.sort((a, b) => a.dy + a.dx - (b.dy + b.dx) || a.dy - b.dy)
}

/** Chọn chỗ cho thùng rác trong `area`, né các `obstacles` (bàn, nút, khung danh sách…). */
export function placeTrash(area: { w: number; h: number }, obstacles: PlainRect[], size = TRASH_SIZE): PlainRect {
  const padded = obstacles.filter((o) => o.w > 0 && o.h > 0).map((o) => grow(o, TRASH_MARGIN))
  const cost = (r: PlainRect) => padded.reduce((sum, o) => sum + overlap(r, o), 0)
  for (const edge of ["bottom", "top"] as const) {
    const free = band(area, size, edge).find((c) => cost(c.rect) === 0)
    if (free) return free.rect
  }
  const top = band(area, size, "top")
  if (!top.length) return { x: Math.max(0, (area.w - size) / 2), y: TRASH_MARGIN, w: size, h: size }
  let best = top[0]!
  let bestCost = cost(best.rect)
  for (const c of top) {
    const v = cost(c.rect)
    if (v < bestCost) {
      best = c
      bestCost = v
    }
  }
  return best.rect
}
