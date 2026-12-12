/**
 * 12/12/2026 — Lễ tân nhấn giữ một bàn đã đặt / đang có khách rồi kéo thả sang bàn khác để Đổi bàn.
 *
 * Thả xong KHÔNG đổi ngay: màn gọi mở đúng luồng "Đổi bàn" sẵn có với bàn đích đã được chọn,
 * Lễ tân xem lại rồi bấm Đổi bàn. Vậy kéo nhầm không làm hỏng gì, và mọi kiểm tra cũ (bàn còn
 * trống vào giờ hẹn, sức chứa, đơn chờ đang giữ, quyền, override) vẫn chạy y như khi chạm chọn.
 *
 * File này chỉ quyết định thả vào đâu thì chọn sẵn những bàn nào.
 */
import type { ClaimView, TableView } from "@/domain/models"
import { layoutMembers } from "./layout-merge"
import type { FloorModel } from "./use-floor-model"

export type TableDropPlan =
  | { kind: "none" }
  | { kind: "blocked"; message: string }
  /** Thả vào bàn trống: chọn sẵn bàn đó, hoặc cả nhóm nếu cả nhóm cùng trống. */
  | { kind: "move"; claim: ClaimView; target: number[] }
  /** Thả booking đã đặt lên bàn của booking đã đặt khác: chọn sẵn đủ bàn kia để đổi chỗ hai booking. */
  | { kind: "swap"; claim: ClaimView; partner: ClaimView; target: number[] }

type DropModel = Pick<FloorModel, "states" | "freeIds" | "label" | "floor">

/** Bàn có booking hoặc khách đang ngồi — thứ kéo đi được. */
export function draggableClaim(model: Pick<FloorModel, "states">, tableId: number): ClaimView | null {
  const claim = model.states.get(tableId)?.claim
  if (!claim) return null
  return claim.visitId || claim.reservationId || claim.waitlistEntryId ? claim : null
}

export function planTableDrop(model: DropModel, fromId: number, toId: number): TableDropPlan {
  const claim = draggableClaim(model, fromId)
  if (!claim) return { kind: "none" }
  if (fromId === toId || claim.tableIds.includes(toId)) return { kind: "none" }

  const targetClaim = model.states.get(toId)?.claim
  if (targetClaim) {
    const bothBooked = !claim.visitId && !targetClaim.visitId && !!claim.reservationId && !!targetClaim.reservationId
    if (bothBooked && targetClaim.reservationId !== claim.reservationId) {
      return { kind: "swap", claim, partner: targetClaim, target: [...targetClaim.tableIds] }
    }
    return {
      kind: "blocked",
      message: targetClaim.visitId
        ? `${model.label(toId)} đang có khách. Kéo sang bàn trống.`
        : `${model.label(toId)} đang giữ cho khách khác. Chỉ đổi chỗ được giữa hai bàn đã đặt.`,
    }
  }

  if (!model.freeIds.has(toId)) return { kind: "blocked", message: `${model.label(toId)} không trống.` }

  // Thả vào một bàn của nhóm: chọn cả nhóm nếu cả nhóm trống (giống chạm chọn khi Đổi bàn).
  const members = model.floor ? layoutMembers(model as FloorModel, toId) : [toId]
  const target = members.every((id) => model.freeIds.has(id)) ? members : [toId]
  return { kind: "move", claim, target }
}

/**
 * 12/12/2026 — sửa lỗi "kéo được 2 bàn rồi không kéo được bàn nào nữa".
 *
 * Canvas đếm số ngón đang chạm bằng pointerdown/pointerup. Chỉ cần MỘT lần nhả tay không tới được
 * canvas (máy cảm ứng thật bỏ sự kiện khi giao diện đổi ngay lúc thả: mở luồng Đổi bàn, bật sheet…)
 * là canvas tưởng vẫn còn một ngón đang chạm: mọi lần chạm sau bị coi là chụm hai ngón, không bao
 * giờ kéo bàn được nữa.
 *
 * Một pointerdown là ngón chính (`isPrimary`) nghĩa là trình duyệt đang bắt đầu một lượt chạm mới —
 * mọi ngón cũ chắc chắn đã nhấc lên. Chuột chỉ có một con trỏ. Hai trường hợp đó thì bỏ hết ngón cũ
 * canvas còn giữ.
 */
export function shouldDropStalePointers(
  trackedCount: number,
  down: { isPrimary: boolean; pointerType: string },
): boolean {
  if (trackedCount === 0) return false
  return down.pointerType === "mouse" || down.isPrimary
}

/**
 * 12/12/2026: nhấp nháy bàn cũ và bàn mới trong lúc Đổi bàn. Bàn Lễ tân chạm lại để giữ (vừa là bàn
 * cũ vừa được chọn) tính là bàn mới. Mũi tên nối tâm nhóm bàn cũ sang tâm nhóm bàn mới.
 */
export function moveHighlightPlan(
  fromIds: readonly number[],
  toIds: readonly number[],
  tableById: ReadonlyMap<number, Pick<TableView, "x" | "y">>,
): { from: number[]; to: number[]; arrow: { x1: number; y1: number; x2: number; y2: number } | null } {
  const to = toIds.filter((id) => tableById.has(id))
  const kept = new Set(to)
  const from = fromIds.filter((id) => tableById.has(id) && !kept.has(id))
  const center = (ids: number[]) => {
    const pts = ids.map((id) => tableById.get(id)!)
    return { x: pts.reduce((s, t) => s + t.x, 0) / pts.length, y: pts.reduce((s, t) => s + t.y, 0) / pts.length }
  }
  if (!from.length || !to.length) return { from, to, arrow: null }
  const a = center(from)
  const b = center(to)
  return { from, to, arrow: { x1: a.x, y1: a.y, x2: b.x, y2: b.y } }
}
