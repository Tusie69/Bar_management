/**
 * 14/12/2026 — nhãn kéo bàn: vị trí (luôn trong khung, không bị ngón tay che) và bàn đích không giật
 * khi ngón tay lướt qua khe giữa hai bàn.
 */

const EDGE = 8

/**
 * Nhãn mặc định nằm trên ngón tay `finger` px, căn giữa theo x; sát mép thì dịch vào trong, sát mép trên
 * thì xuống dưới ngón tay. Toạ độ cùng hệ với `box` (khung cuộn của canvas).
 */
export function placeDragLabel(
  p: { x: number; y: number },
  label: { w: number; h: number },
  box: { w: number; h: number },
  finger = 18,
): { left: number; top: number; below: boolean } {
  const maxLeft = box.w - EDGE - label.w
  const left = Math.max(EDGE, Math.min(p.x - label.w / 2, maxLeft))
  const above = p.y - finger - label.h
  if (above >= EDGE) return { left, top: above, below: false }
  return { left, top: p.y + finger, below: true }
}

/** Ngón tay rời bàn đích thì vẫn giữ bàn đó chừng này rồi mới về "chưa chọn bàn". */
export const DRAG_TARGET_GRACE_MS = 100

export function nextOverId(
  prev: { id: number | null; leftAt: number | null },
  hovered: number | null,
  now: number,
): { id: number | null; leftAt: number | null } {
  if (hovered !== null) return { id: hovered, leftAt: null }
  if (prev.id === null) return { id: null, leftAt: null }
  const leftAt = prev.leftAt ?? now
  return now - leftAt >= DRAG_TARGET_GRACE_MS ? { id: null, leftAt: null } : { id: prev.id, leftAt }
}

/**
 * Bàn đích lúc nhả tay. Cảm ứng: bàn còn giữ trong `DRAG_TARGET_GRACE_MS` (ngón tay to, hay trượt sang khe).
 * Chuột (góp ý review 14/12/2026): chỉ bàn đang dưới con trỏ — lướt nhanh qua một bàn rồi thả ra chỗ trống
 * thì không được tác động lên bàn đó. `hovered` đã loại chính bàn đang kéo.
 */
export function releaseTarget(
  grace: { id: number | null; leftAt: number | null },
  hovered: number | null,
  pointerType: string,
): number | null {
  if (pointerType === "mouse") return hovered
  return hovered ?? grace.id
}
