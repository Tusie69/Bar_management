/** Q25, Q54 — phần tính thuần của màn khai mức VAT. Đơn vị là điểm cơ bản: 800 = 8%. */
import { foldVietnamese } from "@/lib/text"

/** Phải khớp `api/src/modules/inventory/vat-rate.ts`. */
const MIN_RATE = 800
const MAX_RATE = 1_000

export interface VatItem {
  id: number
  code: string
  name: string
  category: string
  vatRateBasisPoints: number | null
  isActive: boolean
  version: number
}

export interface VatDish {
  variantId: number
  itemName: string
  variantName: string
  unitCode: string
  category: string
  isSold: boolean
  stockItemId: number | null
  /** Mức khai riêng cho món; `null` khi theo hàng trong kho hoặc chưa khai. */
  vatRateBasisPoints: number | null
  effectiveVatRateBasisPoints: number
  /** `VENUE` = chưa ai khai mức cho món này. */
  source: "STOCK_ITEM" | "OWN" | "VENUE"
  version: number
}

export interface VatCatalog {
  venueVatRateBasisPoints: number
  /** `false`: bill vẫn dùng mức chung của quán cho mọi món. */
  usedByBills: boolean
  items: VatItem[]
  menu: VatDish[]
}

export type VatEntry =
  | { type: "ITEM"; itemId: number; version: number; vatRateBasisPoints: number | null }
  | {
      type: "MENU"
      variantId: number
      version: number
      stockItemId: number | null
      vatRateBasisPoints: number | null
    }

export type VatTab = "MENU" | "ITEM"
export interface VatRow {
  id: number
  title: string
  subtitle: string
  rateText: string
  /** Vì sao ra mức đó. */
  sourceText: string
  missing: boolean
}

export const formatVat = (rate: number): string => `${String(rate / 100).replace(".", ",")}%`
/** Chữ để sửa trong ô nhập: 850 → "8,5". Trống = theo mức chung. */
export const vatInputText = (rate: number | null): string => (rate === null ? "" : formatVat(rate).slice(0, -1))

export function parseVat(text: string): { ok: true; value: number | null } | { ok: false; error: string } {
  const value = text.trim().replace(/\s*%$/, "")
  if (!value) return { ok: true, value: null }
  const rate = /^\d{1,2}([.,]\d{1,2})?$/.test(value) ? Math.round(Number(value.replace(",", ".")) * 100) : 0
  return rate >= MIN_RATE && rate <= MAX_RATE ? { ok: true, value: rate } : { ok: false, error: "Ghi số từ 8 đến 10." }
}

export function vatRows(catalog: VatCatalog, tab: VatTab): VatRow[] {
  if (tab === "ITEM") {
    return catalog.items
      .filter((item) => item.isActive)
      .map((item) => ({
        id: item.id,
        title: item.name,
        subtitle: item.category,
        rateText: formatVat(item.vatRateBasisPoints ?? catalog.venueVatRateBasisPoints),
        sourceText: item.vatRateBasisPoints === null ? "Mức chung của quán" : "Đã khai",
        missing: item.vatRateBasisPoints === null,
      }))
  }
  const names = new Map(catalog.items.map((item) => [item.id, item.name]))
  return catalog.menu.map((dish) => {
    const linked = dish.stockItemId === null ? null : `Theo hàng ${names.get(dish.stockItemId) ?? ""}`.trim()
    return {
      id: dish.variantId,
      title: `${dish.itemName} · ${dish.variantName}`,
      subtitle: dish.isSold ? dish.category : `${dish.category} · đang ngừng bán`,
      rateText: formatVat(dish.effectiveVatRateBasisPoints),
      sourceText: linked
        ? `${linked}${dish.source === "VENUE" ? " (hàng này chưa khai mức)" : ""}`
        : dish.source === "OWN"
          ? "Khai riêng"
          : "Mức chung của quán",
      missing: dish.source === "VENUE",
    }
  })
}

export function filterVatRows(rows: readonly VatRow[], query: string, onlyMissing: boolean): VatRow[] {
  const words = foldVietnamese(query).split(/\s+/)
  return rows.filter((row) => {
    if (onlyMissing && !row.missing) return false
    const text = foldVietnamese(`${row.title} ${row.subtitle}`)
    return words.every((word) => text.includes(word))
  })
}

/** Việc áp cho mọi dòng đang chọn. `stockItemId` chỉ dùng cho món bán. */
export interface VatChange {
  stockItemId: number | null
  rate: number | null
}

export function buildVatEntries(
  catalog: VatCatalog,
  tab: VatTab,
  selected: ReadonlySet<number>,
  change: VatChange,
): VatEntry[] {
  if (tab === "ITEM") {
    return catalog.items
      .filter((item) => selected.has(item.id))
      .map((item) => ({ type: "ITEM", itemId: item.id, version: item.version, vatRateBasisPoints: change.rate }))
  }
  return catalog.menu
    .filter((dish) => selected.has(dish.variantId))
    .map((dish) => ({
      type: "MENU",
      variantId: dish.variantId,
      version: dish.version,
      stockItemId: change.stockItemId,
      vatRateBasisPoints: change.stockItemId === null ? change.rate : null,
    }))
}
