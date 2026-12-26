/**
 * Đọc lý do máy chủ không nhận đơn: món nào hết, món nào đổi giá.
 *
 * Một lỗi có thể mang cả hai loại. Đọc cả hai mảng bất kể mã nào: giỏ vừa có món hết vừa có giá đổi phải xử lý xong
 * trong một lần, không phải bấm Gửi hai lần để lần lượt phát hiện ra.
 */
import { describePriceChanges, type CartLine, type MenuPriceChange, type PriceChangeView } from "./cart-model"
import type { OrderRefusal } from "./order-outbox"

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null

export interface RefusalView {
  /** Biến thể phải bỏ khỏi giỏ: hết hàng, thôi bán, hoặc giá vượt khoảng tính được. */
  dropVariantIds: number[]
  /** Tên các món phải bỏ, để NÓI RA. */
  dropped: string[]
  changes: PriceChangeView[]
}

export function readRefusal(refusal: OrderRefusal, lines: readonly CartLine[]): RefusalView {
  const { details } = refusal
  const variants = (Array.isArray(details.variants) ? details.variants : []).filter(
    (variant): variant is { variantId: number; itemName?: string; variantDisplayName?: string } =>
      isObject(variant) && typeof variant.variantId === "number",
  )
  const changes = (Array.isArray(details.changes) ? details.changes : []).filter(
    (change): change is MenuPriceChange =>
      isObject(change) && typeof change.variantId === "number" && typeof change.currentAmountVnd === "number",
  )
  if (refusal.code === "MENU_PRICE_OUT_OF_RANGE" && typeof details.variantId === "number")
    variants.push({ variantId: details.variantId })
  return {
    dropVariantIds: variants.map((variant) => variant.variantId),
    dropped: variants.map((variant) => {
      const line = lines.find((candidate) => candidate.variantId === variant.variantId)
      const name = variant.itemName || line?.itemName
      const unit = variant.variantDisplayName || line?.variantDisplayName
      return name ? (unit ? `${name} (${unit})` : name) : `#${variant.variantId}`
    }),
    changes: describePriceChanges({ visitId: 0, submitKey: "", lines: [...lines] }, changes),
  }
}

/** Một câu ngắn cho dòng báo đỏ. */
export function refusalReason(refusal: OrderRefusal, lines: readonly CartLine[]): string {
  if (refusal.code === "MENU_PRICE_OUT_OF_RANGE") return refusal.message
  const { dropped, changes } = readRefusal(refusal, lines)
  const parts = [
    dropped.length ? `${dropped.join(", ")} vừa hết` : "",
    changes.length ? `${changes.map((change) => change.itemName).join(", ")} vừa đổi giá` : "",
  ].filter(Boolean)
  return parts.join(". ") || refusal.message
}
