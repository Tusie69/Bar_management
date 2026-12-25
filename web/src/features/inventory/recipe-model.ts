/** Việc 505, đợt 2 — phần tính thuần của màn khai công thức món. */
import { foldVietnamese } from "@/lib/text"
import type { BaseUnit } from "./inventory-data"

export interface RecipeItem {
  id: number
  name: string
  category: string
  baseUnit: BaseUnit
  unitName: string
  unitContent: number
  isActive: boolean
}

export interface RecipeDish {
  variantId: number
  itemName: string
  variantName: string
  category: string
  isSold: boolean
  /** `null` = chưa khai. `lines` rỗng = món này không dùng hàng trong kho. */
  recipe: { id: number; lines: { itemId: number; quantity: number }[] } | null
  /** Số phần gọi trong 30 ngày; chỉ có khi tài khoản xem được số lệch. */
  soldQuantity?: number
}

export interface RecipeCatalog {
  /** `null` = quán chưa trừ hàng đã bán. */
  salesFrom: string | null
  settingsVersion: number
  items: RecipeItem[]
  menu: RecipeDish[]
}

/** NOW: đổi từ bây giờ, số cũ giữ nguyên. CORRECTION: công thức cũ ghi sai, tính lại cả phần đã bán. */
export type RecipeMode = "NOW" | "CORRECTION"

export interface RecipeEntry {
  variantId: number
  recipeId: number | null
  mode: RecipeMode
  lines: { itemId: number; quantity: number }[]
}

export const RECIPE_UNIT: Readonly<Record<BaseUnit, string>> = { ML: "ml", G: "g", PIECE: "cái" }
export const dishTitle = (dish: RecipeDish): string => `${dish.itemName} · ${dish.variantName}`

const NUMBER = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 3 })

export function recipeText(dish: RecipeDish, items: readonly RecipeItem[]): string {
  if (!dish.recipe) return "Chưa có công thức"
  if (!dish.recipe.lines.length) return "Không dùng hàng trong kho"
  return dish.recipe.lines
    .map((line) => {
      const item = items.find((candidate) => candidate.id === line.itemId)
      return item
        ? `${item.name}: ${NUMBER.format(line.quantity)} ${RECIPE_UNIT[item.baseUnit]}`
        : `Hàng ${line.itemId}`
    })
    .join(", ")
}

/** Món đang bán hoặc vừa bán: những món mà thiếu công thức thì tồn chưa tính đủ. */
const matters = (dish: RecipeDish): boolean => dish.isSold || (dish.soldQuantity ?? 0) > 0
export const missingDishes = (menu: readonly RecipeDish[]): RecipeDish[] =>
  menu.filter((dish) => !dish.recipe && matters(dish))

/** Chưa có công thức lên trước, trong đó món bán nhiều lên đầu. */
export function sortDishes(menu: readonly RecipeDish[]): RecipeDish[] {
  const rank = (dish: RecipeDish) => (dish.recipe ? 1 : matters(dish) ? 0 : 2)
  return [...menu].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (b.soldQuantity ?? 0) - (a.soldQuantity ?? 0) ||
      dishTitle(a).localeCompare(dishTitle(b), "vi"),
  )
}

export function filterDishes(menu: readonly RecipeDish[], query: string, onlyMissing: boolean): RecipeDish[] {
  const missing = new Set(onlyMissing ? missingDishes(menu) : [])
  const words = foldVietnamese(query).split(/\s+/)
  return sortDishes(menu).filter((dish) => {
    if (onlyMissing && !missing.has(dish)) return false
    const text = foldVietnamese(`${dishTitle(dish)} ${dish.category}`)
    return words.every((word) => text.includes(word))
  })
}

export interface DraftLine {
  /** Chuỗi rỗng = chưa chọn hàng. */
  itemId: string
  quantity: string
}

export const draftOf = (dish: RecipeDish): DraftLine[] =>
  dish.recipe?.lines.length
    ? dish.recipe.lines.map((line) => ({
        itemId: String(line.itemId),
        quantity: String(line.quantity).replace(".", ","),
      }))
    : [{ itemId: "", quantity: "" }]

export type ParsedRecipe = { ok: true; lines: RecipeEntry["lines"] } | { ok: false; error: string }

export function parseDraft(draft: readonly DraftLine[]): ParsedRecipe {
  const lines: RecipeEntry["lines"] = []
  for (const line of draft) {
    const text = line.quantity.trim()
    // Dòng để trống hẳn thì bỏ qua; ghi dở một nửa thì phải hỏi lại.
    if (!line.itemId && !text) continue
    if (!line.itemId) return { ok: false, error: "Chọn mặt hàng cho từng dòng." }
    // Chỉ nhận dấu phẩy hoặc chấm làm dấu lẻ, nên "1.500" bị hỏi lại chứ không thành 1,5.
    const quantity =
      /^\d{1,6}([.,]\d{1,3})?$/.test(text) && !/^\d+\.\d{3}$/.test(text) ? Number(text.replace(",", ".")) : 0
    if (quantity <= 0 || quantity > 100_000)
      return { ok: false, error: "Lượng dùng phải là số lớn hơn 0, ví dụ 45 hoặc 22,5." }
    lines.push({ itemId: Number(line.itemId), quantity })
  }
  if (!lines.length) return { ok: false, error: "Chọn ít nhất một mặt hàng, hoặc bấm Không dùng hàng trong kho." }
  if (new Set(lines.map((line) => line.itemId)).size !== lines.length)
    return { ok: false, error: "Một mặt hàng chỉ ghi một dòng." }
  return { ok: true, lines }
}
