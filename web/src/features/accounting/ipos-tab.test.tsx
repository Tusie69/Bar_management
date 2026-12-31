/** Dự án chưa có jsdom: phần quyết định của hộp nhập nằm ở `createImportFlow`, phần nhìn thấy kiểm trên HTML đã render. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { ApiError } from "@/services/contracts"
import { totalRow } from "./columns"
import { disagreementRows, iposTotalText, NIGHT_COLUMNS, nightsSummary } from "./ipos-columns"
import type { IposBill, IposMoney, IposNight, IposNightDetail, DetailPreview, ImportPreview } from "./ipos-data"
import { canSubmit, createImportFlow, type ImportCalls } from "./ipos-import-flow"
import { ImportForm } from "./ipos-import-dialog"
import { ImportHistory, NightDetailView, NightTable } from "./ipos-tab"
import { DataTable } from "./accounting-ui"
import { rangeProblem, recentRange } from "./period"
import { appFromPreviewText, appFromText } from "./ipos-app-from"

const html = (node: ReactElement) =>
  renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>)

const side = (over: Partial<IposMoney> = {}): IposMoney => ({
  bills: 2,
  goodsVnd: 300_000,
  discountVnd: 0,
  feeVnd: 30_000,
  vatVnd: 0,
  roundingVnd: 0,
  totalVnd: 330_000,
  methods: { CASH: 330_000 },
  ...over,
})
const night = (over: Partial<IposNight> = {}): IposNight => ({
  night: "2030-10-24",
  status: "MATCHED",
  ipos: side(),
  app: side(),
  differenceVnd: 0,
  unpaidAppBills: 0,
  zeroIposBills: 0,
  billsWithoutItems: 0,
  ...over,
})
const bill = (code: string, over: Partial<IposBill> = {}): IposBill => ({
  id: code,
  code,
  table: "A1",
  closedAt: "2030-10-24T16:00:00.000Z",
  goodsVnd: 100_000,
  totalVnd: 110_000,
  method: "CASH",
  ambiguous: false,
  ...over,
})
const detail = (over: Partial<IposNightDetail> = {}): IposNightDetail => ({
  ...night(),
  iposOnly: [],
  appOnly: [],
  amountDiff: [],
  matched: [],
  zero: { ipos: [], app: [] },
  ...over,
})

describe("bảng theo đêm", () => {
  it.each([
    ["MATCHED", "Khớp"],
    ["DIFFERENT", "Lệch"],
    ["NO_APP_BILLS", "App chưa có bill"],
    ["NO_IPOS_FILE", "Chưa có file iPOS"],
  ] as const)("%s hiện là %s", (status, label) => {
    expect(html(<NightTable nights={[night({ status })]} />)).toContain(`>${label}<`)
  })

  it("bên không có số thì để trống, không hiện 0", () => {
    const row = night({ status: "NO_IPOS_FILE", ipos: null, differenceVnd: null })
    expect(NIGHT_COLUMNS.map(({ value }) => value(row))).toEqual([
      "2030-10-24",
      "Chưa có file iPOS",
      null,
      null,
      2,
      null,
      300_000,
      null,
      null,
    ])
    expect(html(<DataTable columns={NIGHT_COLUMNS} rows={[row]} rowKey={() => 1} />)).not.toContain(">0<")
  })

  it("có tổng tiền iPOS của cả kỳ, kể cả khi app chưa có bill nào", () => {
    const row = night({ status: "NO_APP_BILLS", app: null, differenceVnd: null })
    expect(iposTotalText([row, { ...row, night: "2030-10-25" }])).toBe("iPOS: 4 bill, tổng 660.000 đ.")
    expect(iposTotalText([night({ status: "NO_IPOS_FILE", ipos: null })])).toBe("Kỳ này chưa có số iPOS.")
    const total = totalRow(NIGHT_COLUMNS, [row, row])
    expect(total[NIGHT_COLUMNS.findIndex(({ header }) => header === "Tổng tiền iPOS")]).toBe(660_000)
    // Chưa so được đêm nào thì để trống, không ghi lệch 0.
    expect(total[NIGHT_COLUMNS.findIndex(({ header }) => header === "Lệch")]).toBeNull()
  })

  it("kỳ mặc định ở admin: ngày đầu năm vẫn thấy các đêm cũ, và máy chủ nhận khoảng này", () => {
    expect(recentRange("2027-01-01")).toEqual({ from: "2026-12-02", to: "2027-01-01" })
    expect(rangeProblem(recentRange("2027-01-01"))).toBeNull()
  })

  it("câu tóm tắt không nói khớp khi còn đêm chưa so được", () => {
    expect(nightsSummary([night()])).toBe("1 đêm khớp.")
    expect(
      nightsSummary([
        night(),
        night({ status: "DIFFERENT" }),
        night({ status: "NO_IPOS_FILE" }),
        night({ status: "NO_APP_BILLS" }),
      ]),
    ).toBe("1 đêm lệch, 1 đêm chưa có file iPOS, 1 đêm app chưa có bill, 1 đêm khớp.")
  })

  it("nói rõ còn bill chưa thu", () => {
    expect(html(<NightTable nights={[night({ status: "DIFFERENT", unpaidAppBills: 2 })]} />)).toContain(
      "Lệch, 2 bill chưa thu",
    )
  })
})

describe("món của đêm iPOS", () => {
  const items = (over: Partial<IposNight>) =>
    NIGHT_COLUMNS.find(({ header }) => header === "Món iPOS")!.value(night(over))
  it("đêm có bill chưa tải món thì nói ra; đêm chưa có file thì để trống", () => {
    expect(items({ billsWithoutItems: 2 })).toBe("Chưa có món")
    expect(items({ billsWithoutItems: 0 })).toBe("Đủ")
    expect(items({ ipos: null })).toBeNull()
  })
})

describe("chi tiết một đêm", () => {
  it("đủ các nhóm bill và nhãn phụ", () => {
    const view = html(
      <NightDetailView
        data={detail({
          status: "DIFFERENT",
          iposOnly: [bill("I1", { ambiguous: true })],
          appOnly: [bill("DC-9")],
          amountDiff: [{ ipos: bill("I2"), app: bill("DC-2", { goodsVnd: 90_000 }) }],
          matched: [{ ipos: bill("I3"), app: bill("DC-3"), otherTable: true, methodDiffers: true }],
          zero: { ipos: [bill("I0", { totalVnd: 0 })], app: [] },
        })}
      />,
    )
    for (const text of [
      "Chỉ có trên iPOS",
      "Chỉ có trên app",
      "Lệch tiền",
      "Bill 0 đồng",
      "Có nhiều bill giống nhau",
      "Khác bàn, khác hình thức trả",
      "Cặp bill do app gợi ý theo bàn, tiền và giờ, không phải mã chung.",
      "-10.000",
    ])
      expect(view).toContain(text)
    // Phần khớp thu gọn sẵn.
    expect(view).toMatch(/<details(?![^>]*open)[^>]*><summary[^>]*>Khớp \(1\)/)
  })

  it("nhóm trống thì không hiện", () => {
    expect(html(<NightDetailView data={detail()} />)).not.toContain("Chỉ có trên")
  })

  it("file Excel có mỗi bill lệch một dòng, cặp lệch tiền nằm chung dòng", () => {
    const rows = disagreementRows([
      detail({
        iposOnly: [bill("I1")],
        appOnly: [bill("DC-9")],
        amountDiff: [{ ipos: bill("I2"), app: bill("DC-2", { goodsVnd: 90_000 }) }],
      }),
    ])
    expect(rows.map((row) => [row.night, row.kind, row.ipos?.code ?? null, row.app?.code ?? null])).toEqual([
      ["2030-10-24", "Lệch tiền", "I2", "DC-2"],
      ["2030-10-24", "Chỉ có trên iPOS", "I1", null],
      ["2030-10-24", "Chỉ có trên app", null, "DC-9"],
    ])
  })
})

describe("ngày bắt đầu lấy số app", () => {
  it("nói rõ đang lấy số nào", () => {
    expect(appFromText(null)).toBe("Chưa đặt ngày: doanh thu mọi đêm đang lấy số iPOS.")
    expect(appFromText("2027-01-15")).toBe(
      "Doanh thu lấy số iPOS đến hết đêm 14/01/2027, từ đêm 15/01/2027 lấy số app.",
    )
  })

  it("xem trước nêu số đêm và tiền trước, sau", () => {
    const preview = { current: null, next: "2027-01-15", nights: 3, beforeVnd: 330_000, afterVnd: 0 }
    expect(appFromPreviewText(preview)).toBe("3 đêm đổi nguồn, doanh thu của các đêm này từ 330.000 đ thành 0 đ.")
    expect(appFromPreviewText({ ...preview, nights: 0, beforeVnd: 0 })).toBe(
      "Không có đêm nào đã có bill bị đổi số. Chỉ các đêm sau này đổi nguồn.",
    )
  })
})

describe("các lần nhập", () => {
  const entry = {
    importId: 5,
    from: "2030-10-01",
    to: "2030-10-31",
    bills: 9,
    added: 9,
    changed: 0,
    removed: 0,
    importedAt: "2030-11-01T09:00:00.000Z",
    importedBy: "Kế toán A",
    undoneAt: null,
    canUndo: true,
  }
  const history = (canImport: boolean, over = {}) =>
    html(
      <ImportHistory
        imports={[{ ...entry, ...over }]}
        canImport={canImport}
        onUndo={() => undefined}
        isUndoing={false}
      />,
    )

  it("chỉ người có quyền mới thấy nút Gỡ, và chỉ ở lần gần nhất", () => {
    expect(history(true)).toContain(">Gỡ<")
    expect(history(false)).not.toContain(">Gỡ<")
    expect(history(true, { canUndo: false, undoneAt: "2030-11-02T09:00:00.000Z" })).not.toContain(">Gỡ<")
    expect(history(true, { canUndo: false, undoneAt: "2030-11-02T09:00:00.000Z" })).toContain("Đã gỡ")
  })
})

describe("nhập file", () => {
  const preview = (over: Partial<ImportPreview> = {}): ImportPreview => ({
    period: { from: "2030-10-01", to: "2030-10-31", source: "TITLE" },
    sha256: "a".repeat(64),
    bills: 9,
    totalVnd: 900_000,
    added: 9,
    changed: 0,
    unchanged: 0,
    removed: 0,
    skippedNight: null,
    unknownMethods: [],
    unknownTables: [],
    ...over,
  })
  const fromBills = preview({ period: { from: "2030-10-03", to: "2030-10-29", source: "BILLS" } })
  const file = new File(["x"], "D07 thử.xlsx")
  const setup = (over: Partial<ImportCalls> = {}) => {
    const calls = {
      preview: vi.fn<ImportCalls["preview"]>(async () => preview()),
      save: vi.fn<ImportCalls["save"]>(async () => ({ importId: 5, preview: preview() })),
      ...over,
    }
    const saved = vi.fn()
    const uncertain = vi.fn()
    return { calls, saved, uncertain, flow: createImportFlow(calls, saved, uncertain) }
  }

  it("chọn file chỉ xem trước; bấm Nhập hai lần chỉ gửi một", async () => {
    const { calls, saved, flow } = setup()
    expect(canSubmit(flow.get())).toBe(false)
    await flow.choose(file)
    expect(calls.preview).toHaveBeenCalledWith(file, undefined)
    expect(calls.save).not.toHaveBeenCalled()
    await Promise.all([flow.submit(), flow.submit()])
    expect(calls.save).toHaveBeenCalledTimes(1)
    expect(calls.save).toHaveBeenCalledWith(file, { from: "2030-10-01", to: "2030-10-31" }, "a".repeat(64))
    expect(saved).toHaveBeenCalledTimes(1)
  })

  it("file không ghi khoảng ngày: phải tích xác nhận; đổi ngày thì xem trước lại và tích lại", async () => {
    const { calls, flow } = setup({ preview: vi.fn<ImportCalls["preview"]>(async () => fromBills) })
    await flow.choose(file)
    expect(canSubmit(flow.get())).toBe(false)
    expect(html(<ImportForm state={flow.get()} flow={flow} />)).toContain("Khoảng ngày này đúng với lúc xuất file")
    flow.confirm(true)
    expect(canSubmit(flow.get())).toBe(true)
    await flow.setPeriod({ from: "2030-10-01", to: "2030-10-29" })
    expect(calls.preview).toHaveBeenLastCalledWith(file, { from: "2030-10-01", to: "2030-10-29" })
    expect(canSubmit(flow.get())).toBe(false)
  })

  it("ngày chưa hợp lệ thì không gọi máy chủ và không cho nhập", async () => {
    const { calls, flow } = setup({ preview: vi.fn<ImportCalls["preview"]>(async () => fromBills) })
    await flow.choose(file)
    await flow.setPeriod({ from: "2030-10-30", to: "2030-10-29" })
    flow.confirm(true)
    expect(calls.preview).toHaveBeenCalledTimes(1)
    expect(canSubmit(flow.get())).toBe(false)
    expect(html(<ImportForm state={flow.get()} flow={flow} />)).toContain("Ngày bắt đầu phải trước")
  })

  it("lỗi hiện nguyên câu của máy chủ, và chọn file khác được", async () => {
    const failing = vi
      .fn<ImportCalls["preview"]>()
      .mockRejectedValueOnce(new ApiError(422, "IPOS_WRONG_REPORT", "Dòng 12: sai.", { row: 12 }))
      .mockResolvedValue(preview())
    const { flow } = setup({ preview: failing })
    await flow.choose(file)
    expect(html(<ImportForm state={flow.get()} flow={flow} />)).toContain("Dòng 12: sai.")
    expect(canSubmit(flow.get())).toBe(false)
    await flow.choose(file)
    expect(flow.get().error).toBeNull()
    expect(canSubmit(flow.get())).toBe(true)
  })

  it("đổi file khi đang xem trước: kết quả của file cũ bị bỏ", async () => {
    let finishFirst: (value: ImportPreview) => void = () => undefined
    const slow = vi
      .fn<ImportCalls["preview"]>()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishFirst = resolve
          }),
      )
      .mockResolvedValueOnce(preview({ bills: 2 }))
    const { flow } = setup({ preview: slow })
    const first = flow.choose(file)
    await flow.choose(new File(["y"], "khac.xlsx"))
    finishFirst(preview({ bills: 99 }))
    await first
    expect(flow.get().preview?.bills).toBe(2)
  })

  it("nhập lỗi thì giữ bản xem trước để thử lại", async () => {
    const save = vi
      .fn<ImportCalls["save"]>()
      .mockRejectedValueOnce(new ApiError(409, "IPOS_IMPORT_BUSY", "Có người đang nhập."))
      .mockResolvedValue({ importId: 5, preview: preview() })
    const { flow, saved, uncertain } = setup({ save })
    await flow.choose(file)
    await flow.submit()
    expect(flow.get()).toMatchObject({ error: "Có người đang nhập.", busy: null })
    // Mất mạng giữa chừng thì máy chủ có thể đã lưu, nên bảng phải tải lại.
    expect(uncertain).toHaveBeenCalledTimes(1)
    await flow.submit()
    expect(saved).toHaveBeenCalledTimes(1)
  })

  it("cảnh báo bill sắp biến mất, đêm bị bỏ, bàn và hình thức lạ", async () => {
    const { flow } = setup({
      preview: vi.fn<ImportCalls["preview"]>(async () =>
        preview({ removed: 3, skippedNight: "2030-10-31", unknownMethods: ["VÍ LẠ"], unknownTables: ["Bàn lạ"] }),
      ),
    })
    await flow.choose(file)
    const view = html(<ImportForm state={flow.get()} flow={flow} />)
    for (const text of ["3 bill đã nhập trước đây không còn", "31/10/2030", "VÍ LẠ", "Bàn lạ"])
      expect(view).toContain(text)
  })

  it("file món: hiện số bill và số dòng món, không hỏi khoảng ngày", async () => {
    const items: DetailPreview = {
      sha256: "b".repeat(64),
      period: { from: "2030-10-01", to: "2030-10-07" },
      bills: 12,
      lines: 345,
      totalVnd: 1_200_000,
      skippedNight: "2030-10-08",
    }
    const { flow, saved } = setup({ preview: async () => items, save: async () => ({ preview: items }) })
    await flow.choose(file)
    const view = html(<ImportForm state={flow.get()} flow={flow} />)
    for (const text of ["Số dòng món", "345", "08/10/2030"]) expect(view).toContain(text)
    expect(view).not.toContain("Khoảng ngày này đúng")
    expect(canSubmit(flow.get())).toBe(true)
    await flow.submit()
    expect(saved).toHaveBeenCalledWith({ preview: items })
  })
})
