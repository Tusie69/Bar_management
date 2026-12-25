import { describe, expect, it } from "vitest"
import type { StockHistory, StockItem } from "./inventory-data"
import {
  answerTimings,
  buildCount,
  buildDocument,
  buildItem,
  clearTimings,
  countEntryText,
  createKeyKeeper,
  documentIsBlank,
  documentTotal,
  emptyDocument,
  emptyItemDraft,
  filterCountItems,
  formatAmountInput,
  itemDraftOf,
  mergeHistory,
  parseAmount,
  parseQuantity,
  searchItems,
  setCountEntry,
  shortages,
  staleItemIds,
  toggleLine,
  unitPrice,
  type CountDraft,
  type DocumentDraft,
} from "./keeper-model"

const item = (over: Partial<StockItem>): StockItem => ({
  id: 1,
  code: "GIN-BOMBAY",
  name: "Gin Bombay",
  category: "Rượu",
  baseUnit: "ML",
  unitName: "Chai",
  unitContent: 700,
  countsTenths: true,
  countCycle: "SHIFT",
  minQuantity: 2,
  vatRateBasisPoints: null,
  isActive: true,
  version: 3,
  level: "OK",
  due: false,
  lastCount: null,
  lastUnitPriceVnd: null,
  ...over,
})
const gin = item({})
const tonic = item({
  id: 2,
  code: "TONIC",
  name: "Tonic lon",
  category: "Nước ngọt",
  baseUnit: "PIECE",
  unitName: "Lon",
  unitContent: 1,
  countsTenths: false,
  due: true,
})
const hidden = item({ id: 3, name: "Đường cũ", isActive: false, due: false })
const items = [gin, tonic, hidden]

describe("đọc số lượng", () => {
  it.each([
    ["6", 6],
    ["1,5", 1.5],
    ["1.5", 1.5],
    [" 0,125 ", 0.125],
    ["0.125", 0.125],
    ["1500", 1500],
    ["100000", 100_000],
  ])("%s → %d", (text, value) => {
    expect(parseQuantity(text)).toEqual({ ok: true, value })
  })

  it.each(["", "abc", "0", "0,0", "-2", "1,2345", "1,2,3", "1e3", "100001", ",5", "5,"])("từ chối %j", (text) => {
    expect(parseQuantity(text).ok).toBe(false)
  })

  it("không đoán 1.500 là một phẩy năm hay một nghìn rưỡi", () => {
    expect(parseQuantity("1.500")).toEqual({ ok: false, error: "Ghi 1500 hoặc 1,5 cho rõ." })
  })

  it("chỉ nhận 0 khi được phép", () => {
    expect(parseQuantity("0", { allowZero: true })).toEqual({ ok: true, value: 0 })
  })
})

describe("thành tiền", () => {
  it("tự chấm hàng nghìn khi gõ", () => {
    expect(formatAmountInput("1500000")).toBe("1.500.000")
    expect(formatAmountInput("1.500.0000")).toBe("15.000.000")
    expect(formatAmountInput("0")).toBe("0")
    expect(formatAmountInput("đ")).toBe("")
  })

  it("0 đồng là hàng tặng, để trống là thiếu", () => {
    expect(parseAmount("0")).toEqual({ ok: true, value: 0 })
    expect(parseAmount("1.500.000")).toEqual({ ok: true, value: 1_500_000 })
    expect(parseAmount("").ok).toBe(false)
    expect(parseAmount("1.000.000.000.001").ok).toBe(false)
  })

  it("tính giá một đơn vị để thủ kho soát lại", () => {
    expect(unitPrice("1,5", "300.000")).toBe(200_000)
    expect(unitPrice("", "300.000")).toBeNull()
    expect(unitPrice("2", "")).toBeNull()
  })
})

describe("tìm và lọc", () => {
  it("không phân biệt dấu, hoa thường và thứ tự từ, chỉ lấy hàng đang dùng", () => {
    expect(searchItems(items, "bombay GIN").map((row) => row.id)).toEqual([1])
    expect(searchItems(items, "ruou").map((row) => row.id)).toEqual([1])
    expect(searchItems(items, "duong")).toEqual([])
    expect(searchItems(items, "duong", { hidden: true }).map((row) => row.id)).toEqual([3])
    expect(searchItems(items, "").map((row) => row.id)).toEqual([1, 2])
  })

  it("mặc định chỉ hiện hàng cần đếm; xem tất cả thì hàng cần đếm đứng trước", () => {
    const view = { query: "", all: false, draft: {} }
    expect(filterCountItems(items, view).map((row) => row.id)).toEqual([2])
    expect(filterCountItems(items, { ...view, all: true }).map((row) => row.id)).toEqual([2, 1])
  })

  it("tải lại làm hàng hết hạn đếm thì dòng đã ghi vẫn còn trên màn", () => {
    const draft: CountDraft = { 1: { full: "7", tenths: null } }
    expect(filterCountItems(items, { query: "", all: false, draft }).map((row) => row.id)).toEqual([2, 1])
  })

  it("hàng Hết đứng trước Sắp hết, bỏ hàng đã ẩn", () => {
    const rows = [
      item({ id: 1, level: "LOW" }),
      item({ id: 2, level: "OUT" }),
      item({ id: 3, level: "OUT", isActive: false }),
      item({ id: 4, level: "UNKNOWN" }),
    ]
    expect(shortages(rows).map((row) => row.id)).toEqual([2, 1])
  })
})

describe("phiếu", () => {
  const line = { itemId: 1, itemName: "Gin Bombay", quantity: "6", amount: "2.100.000", timing: null }

  it("phiếu nhập gửi nhà cung cấp và thành tiền", () => {
    const draft: DocumentDraft = { supplierName: "  Rượu   Việt ", reason: "", lines: [line] }
    expect(buildDocument("RECEIPT", draft, items)).toEqual({
      ok: true,
      body: {
        kind: "RECEIPT",
        supplierName: "Rượu Việt",
        lines: [{ itemId: 1, quantity: 6, amountVnd: 2_100_000 }],
      },
    })
  })

  it("ghi hao gửi lý do, không gửi thành tiền hay nhà cung cấp", () => {
    const draft: DocumentDraft = { supplierName: "X", reason: "Vỡ chai", lines: [line] }
    expect(buildDocument("WASTE", draft, items)).toEqual({
      ok: true,
      body: { kind: "WASTE", reason: "Vỡ chai", lines: [{ itemId: 1, quantity: 6 }] },
    })
  })

  it("báo đúng chỗ thiếu", () => {
    const draft: DocumentDraft = {
      supplierName: "",
      reason: " ",
      lines: [
        { ...line, quantity: "" },
        { ...line, itemId: 3, itemName: "Đường cũ" },
      ],
    }
    const waste = buildDocument("WASTE", draft, items)
    expect(waste).toMatchObject({
      ok: false,
      errors: { reason: "Ghi lý do.", lines: { 1: { quantity: "Ghi số lượng." }, 3: { item: expect.any(String) } } },
    })
    const receipt = buildDocument("RECEIPT", { ...draft, lines: [{ ...line, amount: "" }] }, items)
    expect(receipt).toMatchObject({ ok: false, errors: { lines: { 1: { amount: expect.any(String) } } } })
    expect(receipt.ok ? null : receipt.errors.reason).toBeUndefined()
    expect(buildDocument("RECEIPT", emptyDocument(), items)).toMatchObject({
      ok: false,
      errors: { form: "Chọn ít nhất một mặt hàng." },
    })
  })

  it("câu trả lời trước/sau lần đếm đi kèm đúng mặt hàng, và bỏ được khi có lần đếm mới", () => {
    const draft: DocumentDraft = {
      supplierName: "",
      reason: "",
      lines: [line, { ...line, itemId: 2, itemName: "Tonic lon" }],
    }
    const asked = [{ itemId: 1, itemName: "Gin Bombay", lastCountId: 44, countedAt: "2026-12-25T13:00:00.000Z" }]
    const answered = answerTimings(draft, asked, { 1: "BEFORE_LAST_COUNT" })
    expect(buildDocument("RECEIPT", answered, items)).toMatchObject({
      body: {
        lines: [
          { itemId: 1, quantity: 6, amountVnd: 2_100_000, timing: "BEFORE_LAST_COUNT", lastCountId: 44 },
          { itemId: 2, quantity: 6, amountVnd: 2_100_000 },
        ],
      },
    })
    expect(clearTimings(answered)).toEqual(draft)
  })

  it("chạm lại hàng chưa ghi gì thì bỏ chọn, đã ghi số thì giữ", () => {
    const added = toggleLine(emptyDocument(), gin)
    expect(added.lines).toEqual([{ itemId: 1, itemName: "Gin Bombay", quantity: "", amount: "", timing: null }])
    expect(toggleLine(added, gin).lines).toEqual([])
    const typed = { ...added, lines: [{ ...added.lines[0]!, quantity: "2" }] }
    expect(toggleLine(typed, gin)).toBe(typed)
  })

  it("cộng tổng tiền các dòng đọc được", () => {
    expect(documentTotal({ ...emptyDocument(), lines: [line, { ...line, amount: "" }] })).toBe(2_100_000)
  })

  it("nháp trống khi chưa ghi gì", () => {
    expect(documentIsBlank(emptyDocument())).toBe(true)
    expect(documentIsBlank({ ...emptyDocument(), reason: "Vỡ" })).toBe(false)
  })
})

describe("đếm hàng", () => {
  it("chỉ gửi mặt hàng đã ghi, 0 là số thật", () => {
    const draft: CountDraft = { 1: { full: "7", tenths: 4 }, 2: { full: "0", tenths: null } }
    expect(buildCount(draft, " ", items)).toEqual({
      ok: true,
      body: {
        lines: [
          { itemId: 1, fullUnits: 7, openTenths: 4 },
          { itemId: 2, fullUnits: 0, openTenths: 0 },
        ],
      },
    })
    expect(buildCount(draft, "Đếm lại", items)).toMatchObject({ body: { note: "Đếm lại" } })
  })

  it("xoá hết số thì mặt hàng trở lại chưa đếm", () => {
    const draft = setCountEntry({}, 1, { full: "7" })
    expect(draft).toEqual({ 1: { full: "7", tenths: null } })
    expect(setCountEntry(draft, 1, { full: "" })).toEqual({})
    expect(setCountEntry({}, 1, { tenths: 0 })).toEqual({ 1: { full: "", tenths: 0 } })
    expect(buildCount({}, "", items)).toMatchObject({ ok: false, errors: { form: "Chưa ghi số mặt hàng nào." } })
  })

  it("không âm thầm biến 7,4 thành 74", () => {
    expect(buildCount({ 1: { full: "7,4", tenths: null } }, "", items)).toMatchObject({
      ok: false,
      errors: { lines: { 1: expect.stringContaining("số nguyên") } },
    })
  })

  it("hàng không đếm phần mười thì từ chối phần lẻ", () => {
    expect(buildCount({ 2: { full: "5", tenths: 3 } }, "", items)).toMatchObject({
      ok: false,
      errors: { lines: { 2: expect.any(String) } },
    })
  })

  it("nêu mặt hàng bị ẩn trong lúc đang đếm", () => {
    const draft: CountDraft = { 1: { full: "7", tenths: null }, 3: { full: "1", tenths: null } }
    expect(staleItemIds(draft, items)).toEqual([3])
    expect(buildCount(draft, "", items).ok).toBe(false)
  })

  it("đọc lại số vừa ghi cho người đếm soát", () => {
    expect(countEntryText({ full: "7", tenths: 4 }, gin)).toBe("7,4 Chai")
    expect(countEntryText({ full: "", tenths: 4 }, gin)).toBe("0,4 Chai")
    expect(countEntryText({ full: "7,4", tenths: null }, gin)).toBeNull()
    expect(countEntryText(undefined, gin)).toBeNull()
  })
})

describe("mặt hàng", () => {
  it("thêm mới bỏ mã trống để máy chủ tự đặt", () => {
    const draft = {
      ...emptyItemDraft(),
      name: "Gin Bombay ",
      category: "Rượu",
      unitContent: "1.000",
      minQuantity: "1,5",
    }
    expect(buildItem(draft)).toEqual({
      ok: true,
      body: {
        name: "Gin Bombay",
        category: "Rượu",
        baseUnit: "ML",
        unitName: "Chai",
        unitContent: 1000,
        countsTenths: true,
        countCycle: "WEEK",
        minQuantity: 1.5,
        vatRateBasisPoints: null,
      },
    })
  })

  it("sửa giữ đủ trường hiện có", () => {
    expect(buildItem(itemDraftOf(gin))).toEqual({
      ok: true,
      body: {
        code: "GIN-BOMBAY",
        name: "Gin Bombay",
        category: "Rượu",
        baseUnit: "ML",
        unitName: "Chai",
        unitContent: 700,
        countsTenths: true,
        countCycle: "SHIFT",
        minQuantity: 2,
        vatRateBasisPoints: null,
      },
    })
    expect(buildItem(itemDraftOf(item({ vatRateBasisPoints: 850 })))).toMatchObject({
      body: { vatRateBasisPoints: 850 },
    })
    expect(itemDraftOf(item({ minQuantity: 1.5 })).minQuantity).toBe("1,5")
    expect(buildItem(itemDraftOf(item({ minQuantity: 1234.5, unitContent: 20_000 })))).toMatchObject({
      body: { minQuantity: 1234.5, unitContent: 20_000 },
    })
  })

  it("báo từng ô sai", () => {
    const wrong = {
      ...emptyItemDraft(),
      unitName: "",
      unitContent: "0",
      minQuantity: "x",
      code: "gin bombay",
      vat: "5",
    }
    expect(Object.keys((buildItem(wrong) as { errors: object }).errors).sort()).toEqual([
      "category",
      "code",
      "minQuantity",
      "name",
      "unitContent",
      "unitName",
      "vat",
    ])
  })
})

describe("mã chống trùng", () => {
  const keeper = () => {
    let next = 0
    return createKeyKeeper(() => `key-${++next}`)
  }

  it("cùng nội dung giữ mã, đổi nội dung đổi mã", () => {
    const keys = keeper()
    expect(keys.keyFor({ a: 1 })).toBe("key-1")
    expect(keys.keyFor({ a: 1 })).toBe("key-1")
    expect(keys.keyFor({ a: 2 })).toBe("key-2")
  })

  it("sửa rồi sửa lại như cũ vẫn là lần gửi cũ, có thể đã lưu", () => {
    const keys = keeper()
    keys.keyFor({ a: 1 })
    keys.keyFor({ a: 2 })
    expect(keys.keyFor({ a: 1 })).toBe("key-1")
  })

  it("lưu xong thì phiếu sau giống hệt vẫn là phiếu mới", () => {
    const keys = keeper()
    keys.keyFor({ a: 1 })
    keys.reset()
    expect(keys.keyFor({ a: 1 })).toBe("key-2")
  })
})

it("gộp phiếu và lần đếm, mới nhất trước", () => {
  const base = { voidedAt: null, voidReason: null, version: 1, lines: [] }
  const history: StockHistory = {
    suppliers: [],
    documents: [
      {
        ...base,
        id: 9,
        kind: "WASTE",
        createdAt: "2026-12-25T10:00:00.000Z",
        createdBy: "A",
        supplierName: null,
        reason: "Vỡ",
      },
      {
        ...base,
        id: 8,
        kind: "RECEIPT",
        createdAt: "2026-12-25T08:00:00.000Z",
        createdBy: "A",
        supplierName: null,
        reason: null,
      },
    ],
    counts: [{ ...base, id: 9, countedAt: "2026-12-25T09:00:00.000Z", countedBy: "B", note: null }],
  }
  expect(mergeHistory(history).map((entry) => entry.key)).toEqual(["document-9", "count-9", "document-8"])
})
