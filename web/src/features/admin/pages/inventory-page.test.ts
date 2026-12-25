import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement, type ReactElement } from "react"
import { renderToString } from "react-dom/server"
import { beforeEach, expect, it, vi } from "vitest"
import type { CombinedInventory, StockItemDetail, StockVarianceList } from "@/features/inventory/inventory-data"

const state = vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined })
  return {
    principal: { id: 7, venueId: 1 },
    venueIds: [1],
    permissions: [] as string[],
  }
})
vi.mock("@/state/session", () => ({ useSession: (select: (value: typeof state) => unknown) => select(state) }))
vi.mock("@/services", () => ({ api: { mode: "http" }, httpClient: {} }))

import { InventoryItemDetail } from "./inventory-detail"
import InventoryPage from "./inventory-page"
import { VarianceView } from "./variance-view"

let client: QueryClient
const text = (element: ReactElement) =>
  renderToString(createElement(QueryClientProvider, { client }, element)).replaceAll("<!-- -->", "")

const OVERVIEW: CombinedInventory = {
  salesDeducted: false,
  venues: [
    { venueId: 1, venueName: "21GAM", salesDeducted: false },
    { venueId: 11, venueName: "MID9", salesDeducted: true },
  ],
  rows: [
    {
      code: "GIN",
      name: "Gin Bombay",
      category: "Rượu",
      unitName: "Chai",
      venues: [{ venueId: 1, itemId: 5, estimate: null, level: "UNKNOWN", openVariances: 0 }],
      total: null,
      unitConflict: false,
    },
    {
      code: "RUM",
      name: "Rum",
      category: "Rượu",
      unitName: "Chai",
      venues: [
        { venueId: 1, itemId: 6, estimate: 8.2, level: "OK", openVariances: 1 },
        { venueId: 11, itemId: 9, estimate: 7.4, level: "LOW", openVariances: 0 },
      ],
      total: null,
      unitConflict: true,
    },
  ],
  lowCount: 1,
  uncountedCount: 1,
  openVariances: 1,
  sameNameCodes: [],
}

const DETAIL: StockItemDetail = {
  salesDeducted: false,
  item: {
    id: 6,
    code: "RUM",
    name: "Rum",
    category: "Rượu",
    baseUnit: "ML",
    unitName: "Chai",
    unitContent: 700,
    countsTenths: true,
    countCycle: "SHIFT",
    minQuantity: 2,
    vatRateBasisPoints: null,
    isActive: true,
    version: 1,
    level: "OK",
    due: false,
    lastCount: { id: 3, countedAt: "2026-12-24T18:00:00.000Z" },
    lastUnitPriceVnd: 400_000,
    estimate: 8.2,
    openVariances: 1,
  },
  entries: [
    {
      type: "COUNT",
      id: 3,
      lineId: 31,
      at: "2026-12-24T18:00:00.000Z",
      by: "An",
      quantity: 8.2,
      expected: 7.2,
      variance: 1,
      needsReview: true,
      reviewedAt: null,
      reviewNote: null,
    },
    {
      type: "COUNT",
      id: 2,
      lineId: 21,
      at: "2026-12-23T18:00:00.000Z",
      by: "An",
      quantity: 7.2,
      expected: null,
      variance: null,
      needsReview: false,
      reviewedAt: null,
      reviewNote: null,
    },
  ],
}

const page = () => text(createElement(InventoryPage))
const detail = (canWrite: boolean) => {
  client.setQueryData(["inventory", "venue", 1, "item", 6], { detail: DETAIL, canWrite })
  return text(createElement(InventoryItemDetail, { venueId: 1, venueName: "21GAM", itemId: 6 }))
}

beforeEach(() => {
  state.venueIds = [1]
  client = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } } })
  client.setQueryData(["inventory", 1, "/overview?scope=all"], OVERVIEW)
})

it("chưa đếm thì nói chưa đếm, quán không có hàng thì gạch ngang, không cái nào thành 0", () => {
  const body = page().split("<tbody")[1]
  const gin = body.slice(0, body.indexOf("</tr>"))
  expect(gin).toContain("Chưa đếm đầu kỳ")
  expect(gin).toContain("—")
  expect(gin).toContain("Chưa đếm đủ")
  expect(gin).not.toMatch(/>0</)
})

it("chỉ có cột của quán máy chủ trả về, và nói rõ chưa trừ hàng bán", () => {
  const output = page()
  expect(output).toContain("MID9")
  expect(output).not.toContain("Blank")
  expect(output).toContain("Chưa trừ đủ hàng đã bán ở 21GAM.")
  expect(output).toContain("cao hơn thực tế")
})

it("quán đăng nhập được mà không có trong bảng thì nêu tên, không để tổng thiếu trông như đủ", () => {
  state.venueIds = [1, 11, 12]
  const output = page()
  expect(output).toContain("Số dưới đây chưa gồm Blank")
  expect(output).toContain('role="alert"')
})

it("đủ quán thì không cảnh báo thiếu", () => {
  state.venueIds = [1, 11]
  expect(page()).not.toContain("chưa gồm")
})

it("khác dung tích thì nêu ra và không có tổng tự cộng", () => {
  const output = page()
  expect(output).toContain("Khác dung tích")
  expect(output).not.toContain("15,6")
})

it("chi tiết hiện số lệch, tiền ước và nút ghi khi có quyền", () => {
  const output = detail(true)
  expect(output).toContain("+1")
  expect(output).toContain("400.000đ")
  expect(output).toContain("Đánh dấu đã xem")
  expect(output).toContain("Hủy lần đếm")
  expect(output).toContain("Lần đếm đầu kỳ")
})

it("Admin chỉ xem vẫn đọc đủ số nhưng không có nút ghi", () => {
  const output = detail(false)
  expect(output).toContain("Cần xem")
  expect(output).not.toContain("Đánh dấu đã xem")
  expect(output).not.toContain("Hủy lần đếm")
})

it("Lệch kho: mặc định chỉ hiện lần cần xem, tách thừa thiếu, nói rõ quán chưa trừ hàng bán", () => {
  const base = {
    venueId: 1,
    itemId: 6,
    code: "RUM",
    category: "Rượu",
    unitName: "Chai",
    isActive: true,
    countedAt: "2026-12-24T18:00:00.000Z",
    countedBy: "Thủ kho",
    counted: 7,
    expected: 8,
    missingRecipes: [],
  }
  client.setQueryData(["inventory", 1, "/variances?scope=all&days=30"], {
    days: 30,
    venues: [{ venueId: 1, venueName: "21GAM", salesDeducted: false, olderOpen: 2 }],
    rows: [
      { ...base, lineId: 1, name: "Rum", variance: -1, lastUnitPriceVnd: 400_000, salesCheck: "FULL", status: "OPEN" },
      {
        ...base,
        lineId: 2,
        name: "Vodka",
        variance: -3,
        lastUnitPriceVnd: 400_000,
        salesCheck: "OFF",
        status: "INCONCLUSIVE",
      },
    ],
  } satisfies StockVarianceList)
  const output = text(createElement(VarianceView))
  expect(output).toContain("−400.000đ")
  expect(output).not.toContain("Vodka")
  expect(output).toContain("Chưa kết luận được (1)")
  expect(output).toContain("Còn 2 lần cần xem cũ hơn 30 ngày")
  expect(output).toContain("Chưa trừ đủ hàng đã bán ở 21GAM.")
})
