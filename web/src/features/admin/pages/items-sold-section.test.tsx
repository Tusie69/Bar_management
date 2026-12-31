import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { ItemSoldView, ItemsSoldView } from "@/services/contracts"

vi.mock("@/services", () => ({ api: { getItemsSold: vi.fn() } }))

import { itemsSheet, visibleItems } from "./items-sold-model"
import { ItemsSoldReport as Section, ItemsSoldSection } from "./items-sold-section"

const item = (name: string, quantity: number, amountVnd: number, over: Partial<ItemSoldView> = {}): ItemSoldView => ({
  name,
  groupName: "Rượu",
  quantity,
  amountVnd,
  sources: ["IPOS"],
  ...over,
})
const items = [item("Trà đào", 2, 300_000), item("Bia", 9, 200_000, { sources: ["APP", "IPOS"], groupName: null })]
const report = (over: Partial<ItemsSoldView> = {}): ItemsSoldView => ({
  range: { from: "2026-12-01", to: "2026-12-30" },
  items,
  missingItemNights: 0,
  ...over,
})
const html = (data: ItemsSoldView) => renderToStaticMarkup(<Section report={data} />)

describe("món đã bán", () => {
  it("bảng đủ cột, nguồn, và luôn nói tiền món khác doanh thu", () => {
    const view = html(report())
    for (const text of ["Tên món", "Nhóm", "Số lượng", "Tiền món", "Nguồn", "300.000đ", "App, iPOS"])
      expect(view).toContain(text)
    const section = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <ItemsSoldSection range={report().range} all={false} />
      </QueryClientProvider>,
    )
    expect(section).toContain("Tiền món là trước giảm giá cả bill và phí dịch vụ, nên không bằng doanh thu.")
    expect(view).not.toContain("chưa có món")
  })

  it("nói rõ còn đêm thiếu món; chưa có món nào thì không hiện bảng trống", () => {
    expect(html(report({ missingItemNights: 3 }))).toContain("3 đêm iPOS chưa có món")
    const empty = html(report({ items: [] }))
    expect(empty).toContain("Chưa có món nào")
    expect(empty).not.toContain("<table")
  })

  it("sắp theo tiền hoặc số lượng, tìm không cần dấu theo tên và nhóm", () => {
    const names = (sort: "amountVnd" | "quantity", search = "") =>
      visibleItems(items, sort, search).map(({ name }) => name)
    expect(names("amountVnd")).toEqual(["Trà đào", "Bia"])
    expect(names("quantity")).toEqual(["Bia", "Trà đào"])
    expect(names("amountVnd", " tra DAO ")).toEqual(["Trà đào"])
    expect(names("amountVnd", "ruou")).toEqual(["Trà đào"])
  })

  it("hiện 50 dòng rồi Xem thêm; file Excel vẫn đủ mọi dòng", () => {
    const many = Array.from({ length: 51 }, (_, index) => item(`Món ${index}`, 1, 1_000 - index))
    const view = html(report({ items: many }))
    expect(view).toContain("Món 49")
    expect(view).not.toContain("Món 50")
    expect(view).toContain("Xem thêm")
    expect(html(report())).not.toContain("Xem thêm")
    const sheet = JSON.stringify(itemsSheet(many))
    for (const text of ["Món 0", "Món 50"]) expect(sheet).toContain(text)
  })
})
