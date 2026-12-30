/**
 * Đợt 4 — trả đồ khi khách chưa trả tiền: món đang ra sao thì khách trả gì.
 *
 * Bảng luật nằm ở máy chủ (`order-returns.ts`). Ở đây chỉ là câu chữ và chỗ nào phải hỏi lại, để leader đọc xong biết
 * ngay bill và hao hụt sẽ đổi thế nào.
 */
import type { PreparationStatus, ReturnKind } from "@/features/waiter-menu/waiter-order-api"

export const RETURN_KIND_TEXT: Record<ReturnKind, { label: string; effect: string }> = {
  NOT_MADE: { label: "Chưa pha", effect: "Bỏ khỏi bill. Không tính hao hụt." },
  UNOPENED: { label: "Chai còn nguyên", effect: "Bỏ khỏi bill. Cất chai về kho." },
  MADE: { label: "Đã pha hoặc đã mở", effect: "Khách vẫn trả tiền. Món giữ nguyên trong bill." },
  VENUE_FAULT: { label: "Lỗi của quán", effect: "Bỏ khỏi bill và ghi hao hụt." },
}

/** Quản lý mới được chọn "Lỗi của quán"; "Chai còn nguyên" chỉ khi mọi món trong lần trả đều bán theo chai. */
export function returnKindsFor(unitCodes: readonly (string | undefined)[], mayUseVenueFault: boolean): ReturnKind[] {
  return [
    "NOT_MADE",
    ...(unitCodes.length > 0 && unitCodes.every((unit) => unit === "BOTTLE") ? (["UNOPENED"] as const) : []),
    "MADE",
    ...(mayUseVenueFault ? (["VENUE_FAULT"] as const) : []),
  ]
}

/** Quầy đã nhận hoặc làm xong mà vẫn ghi "Chưa pha" thì máy chủ đòi xác nhận riêng. */
export function needsMismatchConfirm(
  kind: ReturnKind | undefined,
  statuses: readonly (PreparationStatus | null)[],
): boolean {
  return kind === "NOT_MADE" && statuses.some((status) => status !== null && status !== "SUBMITTED")
}

export interface ReturnChoice {
  returnKind?: ReturnKind
  confirmMismatch: boolean
}

/** `true` khi chưa đủ để gửi. */
export function returnDraftBlocker(
  draft: ReturnChoice & { reason: string },
  { canDecide, mismatch }: { canDecide: boolean; mismatch: boolean },
): boolean {
  if (!draft.reason.trim()) return true
  return canDecide && (!draft.returnKind || (mismatch && !draft.confirmMismatch))
}
