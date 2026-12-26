import { describe, expect, it } from "vitest"
import {
  buildVatEntries,
  filterVatRows,
  formatVat,
  parseVat,
  vatInputText,
  vatRows,
  type VatCatalog,
  type VatDish,
} from "./vat-model"

const dish = (over: Partial<VatDish>): VatDish => ({
  variantId: 1,
  itemName: "Bia Heineken",
  variantName: "Lon",
  unitCode: "CAN",
  category: "Bia",
  isSold: true,
  stockItemId: null,
  vatRateBasisPoints: null,
  effectiveVatRateBasisPoints: 1000,
  source: "VENUE",
  version: 0,
  ...over,
})
const item = { id: 7, code: "BIA", name: "Bia lon", category: "Bia", isActive: true, version: 2 }
const catalog: VatCatalog = {
  venueVatRateBasisPoints: 1000,
  usedByBills: false,
  items: [
    { ...item, vatRateBasisPoints: 800 },
    { ...item, id: 8, name: "Đường", vatRateBasisPoints: null },
    { ...item, id: 9, name: "Hàng ẩn", vatRateBasisPoints: null, isActive: false },
  ],
  menu: [
    dish({ stockItemId: 7, source: "STOCK_ITEM", effectiveVatRateBasisPoints: 800, version: 3 }),
    dish({
      variantId: 2,
      itemName: "Negroni",
      variantName: "Ly",
      source: "OWN",
      vatRateBasisPoints: 850,
      effectiveVatRateBasisPoints: 850,
    }),
    dish({ variantId: 3, itemName: "Đậu phộng", isSold: false }),
    dish({ variantId: 4, itemName: "Trà", stockItemId: 8 }),
  ],
}

describe("đọc và ghi mức VAT", () => {
  it("nhận 8, 8%, 8,5 và để trống; từ chối ngoài 8 đến 10", () => {
    expect(["8", " 8 % ", "8,5", "10", ""].map(parseVat)).toEqual(
      [800, 800, 850, 1000, null].map((value) => ({ ok: true, value })),
    )
    for (const text of ["0", "7,9", "10,5", "tám", "800", "-8"]) expect(parseVat(text).ok).toBe(false)
    expect([formatVat(800), formatVat(850), vatInputText(850), vatInputText(null)]).toEqual(["8%", "8,5%", "8,5", ""])
  })
})

describe("danh sách", () => {
  it("nói rõ mức lấy từ đâu và dòng nào chưa có mức", () => {
    const rows = vatRows(catalog, "MENU")
    expect(rows.map((row) => [row.rateText, row.sourceText, row.missing])).toEqual([
      ["8%", "Theo hàng Bia lon", false],
      ["8,5%", "Khai riêng", false],
      ["10%", "Mức chung của quán", true],
      ["10%", "Theo hàng Đường (hàng này chưa khai mức)", true],
    ])
    expect(rows[2].subtitle).toContain("đang ngừng bán")
    expect(vatRows(catalog, "ITEM").map((row) => [row.id, row.missing])).toEqual([
      [7, false],
      [8, true],
    ])
  })

  it("lọc theo chữ không dấu và theo dòng còn thiếu", () => {
    const rows = vatRows(catalog, "MENU")
    expect(filterVatRows(rows, "dau", false).map((row) => row.id)).toEqual([3])
    expect(filterVatRows(rows, "", true).map((row) => row.id)).toEqual([3, 4])
  })
})

it("dựng nội dung gửi kèm phiên bản; đã nối với hàng thì không gửi mức riêng", () => {
  expect(buildVatEntries(catalog, "MENU", new Set([1, 3]), { stockItemId: 7, rate: 800 })).toEqual([
    { type: "MENU", variantId: 1, version: 3, stockItemId: 7, vatRateBasisPoints: null },
    { type: "MENU", variantId: 3, version: 0, stockItemId: 7, vatRateBasisPoints: null },
  ])
  expect(buildVatEntries(catalog, "ITEM", new Set([7]), { stockItemId: null, rate: null })).toEqual([
    { type: "ITEM", itemId: 7, version: 2, vatRateBasisPoints: null },
  ])
})
