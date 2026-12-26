import { describe, expect, it } from "vitest"
import { alreadyOrdered } from "./already-ordered"
import type { WaiterMenuItem, WaiterMenuVariant } from "./menu-model"
import type { WaiterVisitItem } from "./waiter-order-api"

const unit = (variantId: number, patch: Partial<WaiterMenuVariant> = {}): WaiterMenuVariant => ({
  variantId,
  unitCode: "GLASS",
  displayName: "Ly",
  quantityInUnit: null,
  availabilityStatus: "AVAILABLE",
  amountVnd: 140_000,
  priceId: variantId,
  priceVersion: 1,
  effectiveFrom: "2026-01-01T00:00:00.000Z",
  ...patch,
})
const item = (id: number, variants = [unit(id)]): WaiterMenuItem => ({
  id,
  code: `M${id}`,
  categoryId: 1,
  name: `Món ${id}`,
  description: null,
  preparationStation: "BAR",
  availabilityStatus: "AVAILABLE",
  displayOrder: id,
  variants,
})
const past = (variantId: number, quantity: number, note: string | null = null): WaiterVisitItem => ({
  variantId,
  menuItemId: variantId,
  itemName: `Món ${variantId}`,
  variantDisplayName: "Ly",
  unitCode: "GLASS",
  preparationStation: "BAR",
  note,
  quantity,
  unitPriceVnd: 120_000,
  totalVnd: 120_000 * quantity,
  reorder: null,
})
const ids = (...args: Parameters<typeof alreadyOrdered>) => alreadyOrdered(...args).map((c) => c.variant.variantId)

describe("Bàn này đã gọi", () => {
  const menu = Array.from({ length: 9 }, (_, index) => item(index + 1))

  it("gộp các dòng khác ghi chú, gọi nhiều nhất đứng trước, bằng nhau thì giữ thứ tự", () => {
    expect(ids([past(1, 1), past(2, 2), past(3, 2), past(1, 2, "ít đá")], menu)).toEqual([1, 2, 3])
  })

  it("tối đa 6 món", () => {
    expect(
      ids(
        menu.map((entry) => past(entry.id, 1)),
        menu,
      ),
    ).toEqual([1, 2, 3, 4, 5, 6])
  })

  it("bỏ món thôi bán, món tạm hết; món đã hủy hết phần thì không tính", () => {
    const some = [item(1), item(2, [unit(2, { availabilityStatus: "TEMPORARILY_UNAVAILABLE" })]), item(3)]
    expect(ids([past(1, 1), past(2, 5), past(3, 0), past(99, 9)], some)).toEqual([1])
  })

  it("Ly và Chai của cùng một món là hai dòng, giá lấy ở thực đơn hiện tại", () => {
    const both = [item(1, [unit(1), unit(2, { displayName: "Chai", amountVnd: 2_300_000 })])]
    const choices = alreadyOrdered([past(1, 3), past(2, 1)], both)
    expect(choices.map((c) => [c.variant.displayName, c.variant.amountVnd])).toEqual([
      ["Ly", 140_000],
      ["Chai", 2_300_000],
    ])
  })
})
