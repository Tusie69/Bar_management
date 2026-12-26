import { describe, expect, it } from "vitest"
import { ApiError } from "@/services/contracts"
import type { CombinedInventory, CombinedInventoryRow, StockHistory } from "@/features/inventory/inventory-data"
import {
  categoriesOf,
  filterRows,
  findCount,
  missingTotalReason,
  sameNameGroups,
  estimateCaution,
  signedQuantity,
  varianceAmountVnd,
  varianceHint,
  writeErrorMessage,
} from "./inventory-model"

const row = (code: string, over: Partial<CombinedInventoryRow> = {}): CombinedInventoryRow => ({
  code,
  name: code,
  category: "Rượu",
  unitName: "Chai",
  venues: [{ venueId: 1, itemId: 5, estimate: 3, level: "OK", openVariances: 0 }],
  total: 3,
  unitConflict: false,
  ...over,
})
const cell = (over: Partial<CombinedInventoryRow["venues"][number]>) => ({
  venueId: 11,
  itemId: 9,
  estimate: 1,
  level: "OK" as const,
  openVariances: 0,
  ...over,
})
const ALL = { search: "", category: "", only: "ALL" } as const
const codes = (rows: CombinedInventoryRow[]) => rows.map((item) => item.code)

describe("lọc Tổng kho", () => {
  const rows = [
    row("GIN", { name: "Gin Bombay" }),
    row("DUONG", { name: "Đường nâu", category: "Khô", venues: [cell({ level: "OUT", estimate: 0 })] }),
    row("TONIC", { name: "Tonic lon", category: "Nước", venues: [cell({}), cell({ venueId: 12, level: "LOW" })] }),
    row("RUM", { name: "Rum", venues: [cell({ openVariances: 2 })] }),
    row("VODKA", { name: "Vodka", venues: [cell({ level: "UNKNOWN", estimate: null })], total: null }),
  ]

  it("tìm không phân biệt dấu, cả tên lẫn mã", () => {
    expect(codes(filterRows(rows, { ...ALL, search: " duong NAU " }))).toEqual(["DUONG"])
    expect(codes(filterRows(rows, { ...ALL, search: "toni" }))).toEqual(["TONIC"])
    expect(codes(filterRows([row("RX-01", { name: "Gin" })], { ...ALL, search: "rx-0" }))).toEqual(["RX-01"])
  })

  it("sắp hết tính cả hàng đã hết, ở bất kỳ quán nào", () => {
    expect(codes(filterRows(rows, { ...ALL, only: "LOW" }))).toEqual(["DUONG", "TONIC"])
  })

  it("lọc lệch cần xem và chưa đếm đầu kỳ", () => {
    expect(codes(filterRows(rows, { ...ALL, only: "VARIANCE" }))).toEqual(["RUM"])
    expect(codes(filterRows(rows, { ...ALL, only: "UNCOUNTED" }))).toEqual(["VODKA"])
  })

  it("các bộ lọc cộng dồn với nhau", () => {
    expect(codes(filterRows(rows, { search: "", category: "Nước", only: "LOW" }))).toEqual(["TONIC"])
  })

  it("danh sách nhóm không lặp", () => {
    expect(categoriesOf(rows)).toEqual(["Khô", "Nước", "Rượu"])
  })
})

describe("cột Tổng", () => {
  it("có tổng thì không cần lý do", () => {
    expect(missingTotalReason(row("A"))).toBeNull()
  })
  it("nói đúng lý do khi máy chủ không cộng", () => {
    expect(missingTotalReason(row("A", { total: null, unitConflict: true }))).toBe("Khác dung tích")
    expect(missingTotalReason(row("A", { total: null }))).toBe("Chưa đếm đủ")
  })
})

describe("số lệch", () => {
  it("tiền lệch theo giá nhập gần nhất, giữ dấu và làm tròn đồng", () => {
    expect(varianceAmountVnd(-1.5, 400_000)).toBe(-600_000)
    expect(varianceAmountVnd(0.333, 100_001)).toBe(33_300)
  })
  it("không có giá hoặc không có số lệch thì không đoán", () => {
    expect(varianceAmountVnd(-1, null)).toBeNull()
    expect(varianceAmountVnd(null, 100)).toBeNull()
  })
  it("luôn hiện dấu của số lệch", () => {
    expect(signedQuantity(1.5)).toBe("+1,5")
    expect(signedQuantity(-1.5)).toBe("−1,5")
    expect(signedQuantity(0)).toBe("0")
  })
  it("đếm thiếu khi chưa trừ hàng bán được gọi là bình thường", () => {
    expect(varianceHint({ variance: -2, salesCheck: "OFF" })).toContain("bình thường")
    expect(varianceHint({ variance: -2, salesCheck: "FULL", needsReview: true })).toContain("Nên hỏi lại")
    expect(varianceHint({ variance: 2, salesCheck: "OFF", needsReview: true })).toContain("phiếu nhập")
    expect(varianceHint({ variance: 0 })).toBe("Khớp sổ.")
  })
  it("thiếu công thức hoặc bật trừ giữa chừng thì nói chưa kết luận được", () => {
    const missing = varianceHint({ variance: -2, salesCheck: "MISSING", missingRecipes: ["A", "B", "C", "D", "E"] })
    expect(missing).toContain("Chưa kết luận được")
    expect(missing).toContain("A, B, C và 2 món khác")
    expect(varianceHint({ variance: -2, salesCheck: "PARTIAL" })).toContain("Chưa kết luận được")
  })
  it("lệch nhỏ được gọi là sai số, trừ khi đã có người xem số đó", () => {
    expect(varianceHint({ variance: -0.1, salesCheck: "FULL", needsReview: false })).toContain("sai số")
    const reviewed = {
      variance: -2,
      salesCheck: "FULL",
      needsReview: false,
      reviewedAt: "2026-12-25T10:00:00.000Z",
    } as const
    expect(varianceHint(reviewed)).not.toContain("sai số")
  })
  it("số đáng lẽ còn chỉ hết lời nhắc khi đã trừ đủ", () => {
    expect(estimateCaution("FULL", [])).toBeNull()
    expect(estimateCaution("MISSING", ["Gin Tonic (Ly)"])).toContain("Gin Tonic (Ly)")
    expect(estimateCaution(undefined, [])).toContain("Chưa trừ hàng đã bán")
  })
})

it("nhóm trùng tên khác mã nêu rõ tên hàng và quán đang dùng từng mã", () => {
  const data: CombinedInventory = {
    salesDeducted: false,
    venues: [
      { venueId: 1, venueName: "21GAM", salesDeducted: false },
      { venueId: 11, venueName: "MID9", salesDeducted: false },
    ],
    rows: [row("GIN-1", { name: "Gin Bombay" }), row("GIN-2", { name: "gin bombay", venues: [cell({})] })],
    lowCount: 0,
    uncountedCount: 0,
    openVariances: 0,
    sameNameCodes: [["GIN-1", "GIN-2"]],
  }
  expect(sameNameGroups(data)).toEqual([
    {
      name: "Gin Bombay",
      codes: [
        { code: "GIN-1", venueNames: ["21GAM"] },
        { code: "GIN-2", venueNames: ["MID9"] },
      ],
    },
  ])
})

describe("tìm lần đếm để hủy", () => {
  const count = (id: number, voidedAt: string | null) => ({
    id,
    voidedAt,
    voidReason: null,
    version: 3,
    lines: [],
    countedAt: "2026-12-25T01:00:00.000Z",
    countedBy: "An",
    note: null,
  })
  const history: StockHistory = {
    suppliers: [],
    documents: [],
    counts: [count(8, null), count(7, "2026-12-25T02:00:00Z")],
  }

  it("lấy đúng lần đếm còn hiệu lực", () => {
    expect(findCount(history, 8)).toMatchObject({ state: "READY", count: { id: 8, version: 3 } })
  })
  it("không cho hủy lần đã hủy hoặc quá cũ so với danh sách máy chủ trả về", () => {
    expect(findCount(history, 7)).toEqual({ state: "VOIDED" })
    expect(findCount(history, 1)).toEqual({ state: "TOO_OLD" })
  })
})

describe("câu báo khi ghi không được", () => {
  it("số vừa đổi: nói đã tải lại, hoặc nói thẳng là chưa tải lại được", () => {
    const conflict = new ApiError(409, "VERSION_CONFLICT", "gốc")
    expect(writeErrorMessage(conflict, true)).toContain("vừa đổi")
    expect(writeErrorMessage(conflict, true)).toContain("Đã tải lại")
    expect(writeErrorMessage(conflict, false)).toContain("chưa tải lại được")
  })
  it("lỗi khác giữ nguyên câu của máy chủ", () => {
    expect(writeErrorMessage(new ApiError(409, "STOCK_COUNT_ALREADY_VOIDED", "Một máy khác đã hủy."), true)).toBe(
      "Một máy khác đã hủy.",
    )
  })
})
