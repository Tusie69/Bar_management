/**
 * 14/12/2026 — nhãn và màu khi kéo bàn (docs/superpowers/specs/2026-12-14-floor-gesture-refinements-design.md mục 4).
 *
 * Nhãn không bao giờ nói khác việc sẽ làm: nó đọc đúng kết quả `resolveTableDrop` mà lúc thả cũng dùng.
 * Động từ đứng đầu, mã bàn trước tên khách, một dòng. Chú giải ⓘ dùng chung `DROP_VOCAB` để khớp nhãn.
 */
import { ArrowLeftRight, ArrowRight, Ban, Plus, Scissors, type LucideIcon } from "lucide-react"
import type { ClaimView } from "@/domain/models"
import type { TableDropPlan } from "./table-drag"

export type DropTone = "idle" | "move" | "swap" | "merge" | "blocked" | "cancel"

export const DROP_VOCAB: Record<Exclude<DropTone, "idle">, { verb: string; icon: LucideIcon; colorVar: string }> = {
  move: { verb: "Đổi bàn", icon: ArrowRight, colorVar: "var(--primary)" },
  swap: { verb: "Đổi chỗ", icon: ArrowLeftRight, colorVar: "var(--drop-swap)" },
  merge: { verb: "Ghép", icon: Plus, colorVar: "var(--drop-merge)" },
  blocked: { verb: "Không thả được", icon: Ban, colorVar: "var(--destructive)" },
  cancel: { verb: "Tách / Hủy / Trả bàn", icon: Scissors, colorVar: "var(--destructive)" },
}

export interface DropPreview {
  tone: DropTone
  text: string
}

const NAME_MAX = 14

/** Tên khách dài cắt còn 14 ký tự kèm "…", để nhãn đủ một dòng. */
export function shortName(name: string): string {
  const chars = Array.from(name.trim())
  return chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX).join("")}…` : chars.join("")
}

/** Tối đa hai mã bàn, phần còn lại gộp thành "+ N bàn". */
export function joinCodes(codes: readonly string[]): string {
  if (codes.length <= 2) return codes.join(" + ")
  return `${codes.slice(0, 2).join(" + ")} + ${codes.length - 2} bàn`
}

export interface DropPreviewContext {
  /** Các bàn đang kéo (bàn của khách/booking, hoặc chính bàn trống). */
  fromIds: readonly number[]
  label: (id: number) => string
  /** Tên hiển thị của khách; `null` khi sơ đồ đang ẩn tên. */
  nameOf: (claim: ClaimView) => string | null
  /** Các bàn cùng cụm với bàn này (chính nó nếu lẻ). */
  groupOf: (id: number) => readonly number[]
  /** Bàn đang kéo thuộc cụm trống: thả ra chỗ trống là tách. */
  idleGroup: boolean
}

/** `plan` null = ngón tay chưa ở trên bàn nào. */
export function previewTableDrop(plan: TableDropPlan | null, ctx: DropPreviewContext): DropPreview {
  const codes = (ids: readonly number[]) => joinCodes(ids.map(ctx.label))
  const from = codes(ctx.fromIds)
  if (!plan || plan.kind === "none") {
    if (!plan && ctx.idleGroup) return { tone: "idle", text: `Thả ra chỗ trống để tách ${from}` }
    return { tone: "idle", text: `Kéo ${from} sang bàn khác` }
  }
  switch (plan.kind) {
    case "blocked":
      return { tone: "blocked", text: `${DROP_VOCAB.blocked.verb} · ${plan.message}` }
    case "move":
      return { tone: "move", text: `${DROP_VOCAB.move.verb} ${codes(plan.claim.tableIds)} → ${codes(plan.target)}` }
    case "swap":
    case "swapSeated": {
      const a = ctx.nameOf(plan.claim)
      const b = ctx.nameOf(plan.partner)
      const names = a && b ? ` · ${shortName(a)} ↔ ${shortName(b)}` : ""
      return {
        tone: "swap",
        text: `${DROP_VOCAB.swap.verb} ${codes(plan.claim.tableIds)} ↔ ${codes(plan.target)}${names}`,
      }
    }
    case "merge": {
      const fromGroup = ctx.groupOf(ctx.fromIds[0]!)
      const rest = plan.tableIds.filter((id) => !fromGroup.includes(id))
      const restGroup = rest.length ? ctx.groupOf(rest[0]!) : []
      const twoClusters =
        fromGroup.length >= 2 && rest.length >= 2 && rest.length === restGroup.length && rest.every((id) => restGroup.includes(id))
      return twoClusters
        ? { tone: "merge", text: `Gộp cụm ${codes(fromGroup)} với ${codes(rest)}` }
        : { tone: "merge", text: `${DROP_VOCAB.merge.verb} ${codes(plan.tableIds)}` }
    }
    case "combine": {
      const name = ctx.nameOf(plan.claim)
      const owner = codes(plan.claim.tableIds)
      return {
        tone: "merge",
        text: `Thêm ${codes(plan.addTableIds)} cho ${name ? `${shortName(name)} (${owner})` : owner}`,
      }
    }
  }
}
