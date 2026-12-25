import { fmtDayMonth, fmtTime, venueDateString } from "@/lib/time"
import type { BaseUnit, StockItem } from "./inventory-data"

export const CARD = "rounded-2xl border border-border bg-surface-1"

const BASE_UNIT_TEXT: Readonly<Record<BaseUnit, string>> = { ML: "ml", G: "g", PIECE: "cái" }

/** "700 ml · Rượu"; hàng tính theo cái thì "Lon · Nước ngọt". */
export function itemSubtitle(item: StockItem): string {
  const size =
    item.baseUnit === "PIECE" && item.unitContent === 1
      ? item.unitName
      : `${item.unitName} ${item.unitContent.toLocaleString("vi-VN")} ${BASE_UNIT_TEXT[item.baseUnit]}`
  return `${size} · ${item.category}`
}

/** Luôn kèm ngày: ca qua nửa đêm nên chỉ có giờ thì dễ nhầm hôm. */
export function momentText(iso: string): string {
  const at = new Date(iso)
  return `${fmtTime(at)} ngày ${fmtDayMonth(venueDateString(at))}`
}

/** Đưa con trỏ tới ô sai đầu tiên sau khi màn hình vẽ xong lỗi. */
export function focusFirstError(root: HTMLElement | null) {
  requestAnimationFrame(() => {
    const field = root?.querySelector<HTMLElement>('[aria-invalid="true"]')
    field?.scrollIntoView({ block: "center" })
    field?.focus({ preventScroll: true })
  })
}
