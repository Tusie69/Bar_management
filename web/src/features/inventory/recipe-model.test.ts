import { describe, expect, it } from "vitest"
import {
  draftOf,
  filterDishes,
  missingDishes,
  parseDraft,
  recipeText,
  sortDishes,
  type RecipeDish,
  type RecipeItem,
} from "./recipe-model"

const dish = (variantId: number, over: Partial<RecipeDish> = {}): RecipeDish => ({
  variantId,
  itemName: `Món ${variantId}`,
  variantName: "Ly",
  category: "Cocktail",
  isSold: true,
  recipe: null,
  soldQuantity: 0,
  ...over,
})
const gin: RecipeItem = {
  id: 7,
  name: "Gin Bombay",
  category: "Gin",
  baseUnit: "ML",
  unitName: "Chai",
  unitContent: 700,
  isActive: true,
}

describe("danh sách món", () => {
  const menu = [
    dish(1, { recipe: { id: 1, lines: [] }, soldQuantity: 99 }),
    dish(2, { soldQuantity: 3 }),
    dish(3, { soldQuantity: 20, itemName: "Gin Tonic" }),
    dish(4, { isSold: false }),
    dish(5, { isSold: false, soldQuantity: 1 }),
  ]
  it("món bán nhiều mà chưa có công thức đứng đầu; món ngừng bán đứng cuối", () => {
    expect(sortDishes(menu).map((row) => row.variantId)).toEqual([3, 2, 5, 1, 4])
  })
  it("món ngừng bán chỉ tính là thiếu khi vừa bán gần đây", () => {
    expect(missingDishes(menu).map((row) => row.variantId)).toEqual([2, 3, 5])
    expect(filterDishes(menu, "gin tonic", true).map((row) => row.variantId)).toEqual([3])
  })
})

it("phân biệt chưa khai với không dùng hàng trong kho", () => {
  expect(recipeText(dish(1), [gin])).toBe("Chưa có công thức")
  expect(recipeText(dish(1, { recipe: { id: 1, lines: [] } }), [gin])).toBe("Không dùng hàng trong kho")
  expect(recipeText(dish(1, { recipe: { id: 1, lines: [{ itemId: 7, quantity: 22.5 }] } }), [gin])).toBe(
    "Gin Bombay: 22,5 ml",
  )
})

describe("đọc công thức đang gõ", () => {
  it("nhận số lẻ, bỏ dòng trống, mở lại đúng số đã lưu", () => {
    const draft = [
      { itemId: "7", quantity: "22,5" },
      { itemId: "", quantity: "" },
    ]
    expect(parseDraft(draft)).toEqual({ ok: true, lines: [{ itemId: 7, quantity: 22.5 }] })
    expect(draftOf(dish(1, { recipe: { id: 1, lines: [{ itemId: 7, quantity: 22.5 }] } }))).toEqual([draft[0]])
  })
  it("từ chối dòng ghi dở, số không rõ và hàng trùng", () => {
    for (const quantity of ["", "0", "-1", "abc", "1.500", "100001"])
      expect(parseDraft([{ itemId: "7", quantity }]).ok, quantity).toBe(false)
    expect(parseDraft([{ itemId: "", quantity: "5" }]).ok).toBe(false)
    expect(parseDraft([{ itemId: "", quantity: "" }]).ok).toBe(false)
    expect(
      parseDraft([
        { itemId: "7", quantity: "1" },
        { itemId: "7", quantity: "2" },
      ]).ok,
    ).toBe(false)
  })
})
