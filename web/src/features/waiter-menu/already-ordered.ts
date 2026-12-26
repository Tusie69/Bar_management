/** "Bàn này đã gọi": món bàn đã gọi mà còn bán, để gọi thêm lượt nữa không phải tìm. */
import { sellableVariants } from "./menu-card-model"
import type { WaiterMenuItem, WaiterMenuVariant } from "./menu-model"
import type { WaiterVisitItem } from "./waiter-order-api"

export const ALREADY_ORDERED_LIMIT = 6

export interface OrderedChoice {
  item: WaiterMenuItem
  variant: WaiterMenuVariant
}

/** Gọi nhiều nhất đứng trước; bằng nhau thì giữ thứ tự đã gọi. Giá lấy ở thực đơn, không lấy giá của đơn cũ. */
export function alreadyOrdered(
  ordered: readonly WaiterVisitItem[],
  items: readonly WaiterMenuItem[],
  limit = ALREADY_ORDERED_LIMIT,
): OrderedChoice[] {
  const quantities = new Map<number, number>()
  for (const line of ordered) {
    if (line.quantity > 0) quantities.set(line.variantId, (quantities.get(line.variantId) ?? 0) + line.quantity)
  }
  const choices = new Map<number, OrderedChoice>()
  for (const item of items)
    for (const variant of sellableVariants(item)) choices.set(variant.variantId, { item, variant })
  return [...quantities]
    .sort(([, left], [, right]) => right - left)
    .flatMap(([variantId]) => choices.get(variantId) ?? [])
    .slice(0, limit)
}
