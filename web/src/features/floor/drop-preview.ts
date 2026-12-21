/**
 * 14/12/2026 — nhãn và màu khi kéo bàn (docs/superpowers/specs/2026-12-14-floor-gesture-refinements-design.md mục 4).
 *
 * Nhãn không bao giờ nói khác việc sẽ làm: nó đọc đúng kết quả `resolveTableDrop` mà lúc thả cũng dùng.
 * Động từ đứng đầu, mã bàn trước tên khách, một dòng. Chú giải ⓘ dùng chung `DROP_VOCAB` để khớp nhãn.
 */
import { ArrowLeftRight, ArrowRight, Ban, Plus, Scissors, type LucideIcon } from "lucide-react"
import { fmtTime } from "@/lib/time"
import type { TableDropPlan } from "./table-drag"

export type DropTone = "idle" | "move" | "swap" | "merge" | "blocked" | "cancel"

export const DROP_VOCAB: Record<Exclude<DropTone, "idle">, { verb: string; icon: LucideIcon; colorVar: string; fgVar: string }> = {
  move: { verb: "Đổi bàn", icon: ArrowRight, colorVar: "var(--primary)", fgVar: "var(--primary-foreground)" },
  swap: { verb: "Đổi chỗ", icon: ArrowLeftRight, colorVar: "var(--drop-swap)", fgVar: "var(--drop-swap-fg)" },
  merge: { verb: "Ghép", icon: Plus, colorVar: "var(--drop-merge)", fgVar: "var(--drop-merge-fg)" },
  blocked: { verb: "Không thả được", icon: Ban, colorVar: "var(--destructive)", fgVar: "var(--destructive-foreground)" },
  cancel: { verb: "Tách / Hủy / Trả bàn", icon: Scissors, colorVar: "var(--destructive)", fgVar: "var(--destructive-foreground)" },
}

export interface DropPreview {
  tone: DropTone
  text: string
  /** Bàn tô viền làm đích: đúng các bàn quyết định thả sẽ đụng tới (không phải cả cụm). */
  targetIds: readonly number[]
}

/** Tối đa hai mã bàn, phần còn lại gộp thành "+ N bàn". */
export function joinCodes(codes: readonly string[]): string {
  if (codes.length <= 2) return codes.join(" + ")
  return `${codes.slice(0, 2).join(" + ")} + ${codes.length - 2} bàn`
}

export interface DropPreviewContext {
  /** Các bàn đang kéo (bàn của khách/booking, hoặc chính bàn trống). */
  fromIds: readonly number[]
  /** Bàn ngón tay đang trỏ (null = chưa ở trên bàn nào). */
  overId: number | null
  label: (id: number) => string
  /** Các bàn cùng cụm với bàn này (chính nó nếu lẻ). */
  groupOf: (id: number) => readonly number[]
  /** Bàn đang kéo thuộc cụm trống: thả ra chỗ trống là tách. */
  idleGroup: boolean
  /** Giờ đặt sớm nhất của các bàn này (sơ đồ Phục vụ); vắng hoặc `null` = không có lịch, nhãn không đổi. */
  bookingAt?: (ids: readonly number[]) => Date | null
}

/**
 * Góp ý 14/12/2026: nhãn chỉ nói bàn nào sang bàn nào — không tên khách, không lý do. Loại thao tác do
 * biểu tượng + màu (`DROP_VOCAB`) nói; bị chặn thì lý do báo khi thả. `plan` null = chưa ở trên bàn nào.
 */
export function previewTableDrop(plan: TableDropPlan | null, ctx: DropPreviewContext): DropPreview {
  const codes = (ids: readonly number[]) => joinCodes(ids.map(ctx.label))
  const from = codes(ctx.fromIds)
  const bookingTail = (ids: readonly number[]) => {
    const at = ctx.bookingAt?.(ids)
    return at ? ` · đặt ${fmtTime(at)}` : ""
  }
  const over = ctx.overId === null ? [] : ctx.groupOf(ctx.overId)
  if (!plan || plan.kind === "none") {
    if (!plan && ctx.idleGroup) return { tone: "idle", text: `Tách ${from}`, targetIds: [] }
    return { tone: "idle", text: `${from} → ?`, targetIds: [] }
  }
  switch (plan.kind) {
    case "blocked":
      return { tone: "blocked", text: `${from} → ${codes(over)}`, targetIds: over }
    case "move":
      return { tone: "move", text: `${codes(plan.claim.tableIds)} → ${codes(plan.target)}${bookingTail(plan.target)}`, targetIds: plan.target }
    case "swap":
    case "swapSeated":
      return { tone: "swap", text: `${codes(plan.claim.tableIds)} ↔ ${codes(plan.target)}`, targetIds: plan.target }
    case "merge": {
      const fromGroup = ctx.groupOf(ctx.fromIds[0]!)
      const rest = plan.tableIds.filter((id) => !fromGroup.includes(id))
      return {
        tone: "merge",
        text: rest.length ? `${codes(fromGroup)} + ${codes(rest)}` : codes(plan.tableIds),
        targetIds: rest,
      }
    }
    case "combine":
      return {
        tone: "merge",
        text: `${codes(plan.addTableIds)} + ${codes(plan.claim.tableIds)}${bookingTail(plan.addTableIds)}`,
        targetIds: plan.claim.tableIds,
      }
  }
}
