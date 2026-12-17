/**
 * 16/12/2026 — chế độ Ghép bàn: chạm vào bàn rồi rê ngón tay để chọn (hoặc bỏ chọn) mọi bàn đi qua.
 * Xem docs/superpowers/specs/2026-12-16-merge-mode-sweep-select-design.md.
 *
 * File này chỉ tính: bàn nào nằm trên đường rê, và lựa chọn mới. Canvas lo cử chỉ.
 */

export interface SweepTable {
  id: number
  /** Tâm ô, toạ độ sơ đồ. */
  x: number
  y: number
  w: number
  h: number
}

interface Point {
  x: number
  y: number
}

/** Khoảng lấy mẫu dọc đường rê (đơn vị sơ đồ): nhỏ hơn mọi phần giữa ô nên không sót bàn. */
const SAMPLE_STEP = 2

/**
 * Bàn nằm trên đoạn `from` → `to`, theo thứ tự gặp, mỗi bàn một lần.
 *
 * Mỗi ô thu vào `inset` (tỉ lệ chiều rộng/cao) ở mỗi cạnh: quẹt sượt mép ô bên cạnh không tính.
 * Lấy mẫu cả đoạn chứ không chỉ điểm cuối, nên rê nhanh (hai lần nhận vị trí cách xa nhau) không sót
 * ghế ở giữa.
 */
export function tablesAlongSegment(tables: readonly SweepTable[], from: Point, to: Point, inset = 0.2): number[] {
  const steps = Math.max(1, Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / SAMPLE_STEP))
  const out: number[] = []
  for (let i = 0; i <= steps; i += 1) {
    const x = from.x + ((to.x - from.x) * i) / steps
    const y = from.y + ((to.y - from.y) * i) / steps
    const hit = tables.find(
      (t) => Math.abs(x - t.x) <= t.w * (0.5 - inset) && Math.abs(y - t.y) <= t.h * (0.5 - inset),
    )
    if (hit && !out.includes(hit.id)) out.push(hit.id)
  }
  return out
}

/**
 * Lựa chọn sau khi rê, kiểu "tô": bàn đầu tiên (`swept[0]`) chưa được chọn thì cả đường rê là thêm,
 * đã được chọn thì cả đường rê là bỏ. Đơn vị giống chạm chọn (`toggleLayoutSelection`): cả cụm của bàn,
 * trừ bàn thuộc cụm đang sửa (`editMembers`) thì từng bàn.
 */
export function sweepSelection({
  base,
  swept,
  membersOf,
  editMembers,
}: {
  base: readonly number[]
  swept: readonly number[]
  membersOf: (id: number) => readonly number[]
  editMembers?: readonly number[]
}): number[] {
  if (swept.length === 0) return [...base]
  const unit = (id: number) => (editMembers?.includes(id) ? [id] : [...membersOf(id)])
  const removing = unit(swept[0]!).every((id) => base.includes(id))
  const touched = new Set(swept.flatMap(unit))
  if (removing) return base.filter((id) => !touched.has(id))
  return [...new Set([...base, ...touched])]
}
