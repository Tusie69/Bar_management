import { createElement, type ReactElement } from "react"
import { renderToString } from "react-dom/server"
import { MemoryRouter } from "react-router"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, type BusinessReportView, type ReconciliationView } from "@/services/contracts"

// Quán có chia khách theo tệp (MID9, Blank); mặc định của bộ test là 21GAM, không chia.
vi.mock("@/domain/guest-mix-venue", () => ({ guestMixEnabled: true }))

const NO_ASIAN = { chinese: 0, indian: 0, japanese: 0, korean: 0, other: 0, unsplit: 0 }
const ASIAN = { ...NO_ASIAN, chinese: 2, korean: 1, unsplit: 2 }

const REPORT: BusinessReportView = {
  range: { from: "2026-11-21", to: "2026-11-27" },
  totals: {
    revenueVnd: 12_500_000,
    subtotalVnd: 11_363_000,
    vatVnd: 1_137_000,
    paidBills: 25,
    averageBillVnd: 500_000,
    visits: 20,
    guests: 62,
    tableTurns: 23,
    revenuePerGuestVnd: 201_613,
    outstandingVnd: 350_000,
    outstandingBills: 2,
    guestMix: {
      local: 31,
      russian: 11,
      european: 7,
      asian: 5,
      foreignUnknown: 3,
      unclassified: 5,
      asianCountries: ASIAN,
    },
  },
  byDate: [
    {
      businessDate: "2026-11-21",
      revenueVnd: 2_500_000,
      paidBills: 5,
      visits: 4,
      guests: 12,
      guestMix: {
        local: 7,
        russian: 0,
        european: 0,
        asian: 0,
        foreignUnknown: 0,
        unclassified: 5,
        asianCountries: NO_ASIAN,
      },
    },
    {
      businessDate: "2026-11-22",
      revenueVnd: 0,
      paidBills: 0,
      visits: 0,
      guests: 0,
      guestMix: {
        local: 0,
        russian: 0,
        european: 0,
        asian: 0,
        foreignUnknown: 0,
        unclassified: 0,
        asianCountries: NO_ASIAN,
      },
    },
    {
      businessDate: "2026-11-23",
      revenueVnd: 10_000_000,
      paidBills: 20,
      visits: 16,
      guests: 50,
      guestMix: {
        local: 24,
        russian: 11,
        european: 7,
        asian: 5,
        foreignUnknown: 3,
        unclassified: 0,
        asianCountries: ASIAN,
      },
    },
  ],
  bySource: [
    { code: "HOTLINE", name: "Hotline", booked: 10, checkedIn: 6, noShow: 1, cancelled: 1, arrivalRate: 0.667 },
    { code: "WALK_IN", name: "Khách vãng lai", booked: 0, checkedIn: 0, noShow: 0, cancelled: 0, arrivalRate: null },
  ],
}

const RECONCILIATION: ReconciliationView = {
  businessDate: "2026-11-27",
  expectedVnd: 800_000,
  paidBills: 2,
  collectedVnd: 800_000,
  differenceVnd: 0,
  byMethod: [
    { method: "CASH", capturedCount: 1, capturedVnd: 500_000, tenderedVnd: 600_000, changeVnd: 100_000 },
    { method: "BANK_TRANSFER", capturedCount: 1, capturedVnd: 300_000, tenderedVnd: 0, changeVnd: 0 },
  ],
  byCashier: [{ userId: 7, displayName: "Thu ngân 1", method: "CASH", capturedCount: 1, capturedVnd: 500_000 }],
  pendingCount: 0,
  pendingVnd: 0,
  failedCount: 0,
  cancelledCount: 0,
  voidedBills: 0,
  voidedVnd: 0,
  openBills: [],
  openBillCount: 0,
  outstandingVnd: 0,
  mismatches: [],
  mismatchCount: 0,
  unbilledVisits: [],
  unbilledVnd: 0,
  receivableVnd: 800_000,
  earlierOpen: [],
  lateCaptured: { count: 0, amountVnd: 0, cashVnd: 0 },
  collectedForEarlierShifts: { count: 0, amountVnd: 0, cashVnd: 0 },
}

const mockState = vi.hoisted(() => ({
  result: {
    data: undefined as unknown,
    isPending: false,
    isError: false,
    error: null as unknown,
    refetch: vi.fn(),
  },
}))

vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined })
})

vi.mock("@tanstack/react-query", () => ({ useQuery: () => mockState.result }))
vi.mock("@/state/session", () => ({ useSession: () => [1, 11, 12] }))
vi.mock("@/hooks/use-data", () => ({ useBusinessDate: () => "2026-11-28" }))
vi.mock("@/services", () => ({ api: { mode: "http", getBusinessReport: vi.fn(), getDailyReconciliation: vi.fn() } }))
vi.mock("@/components/bar-chart", () => ({
  BarChart: ({ ariaLabel, data }: { ariaLabel: string; data: { label: string }[] }) =>
    createElement("div", {
      "data-chart": ariaLabel,
      "data-points": data.length,
      "data-labels": data.map((point) => point.label).join("|"),
    }),
}))

// Phần Món đã bán gọi API riêng và có test riêng.
vi.mock("./items-sold-section", () => ({
  ItemsSoldSection: ({ range, all }: { range: { from: string; to: string }; all: boolean }) =>
    createElement("div", { "data-items": `${range.from}|${range.to}|${all}` }),
}))

import AdminReconciliationPage from "./reconciliation-page"
import AdminReportsPage from "./reports-page"

const html = (element: ReactElement) => renderToString(createElement(MemoryRouter, null, element))
const reports = () => html(createElement(AdminReportsPage))
const reconciliation = () => html(createElement(AdminReconciliationPage))

beforeEach(() => {
  mockState.result = { data: REPORT, isPending: false, isError: false, error: null, refetch: vi.fn() }
})

describe("Báo cáo kinh doanh", () => {
  it("hiện số liệu từng quán trong báo cáo tổng hợp", () => {
    mockState.result.data = {
      ...REPORT,
      byVenue: [1, 11, 12].map((venueId) => ({ venueId, totals: REPORT.totals })),
    }
    const output = reports()
    for (const label of ["So sánh 3 quán", "21GAM", "MID9", "Blank"]) expect(output).toContain(label)
  })

  it("hiện doanh thu, bill trung bình và tiền chưa thu tách bạch", () => {
    const output = reports()
    expect(output).toContain("12.500.000đ")
    expect(output).toContain("500.000đ")
    // Tiền chưa thu phải là ô riêng, không được cộng vào doanh thu.
    expect(output).toContain("Chưa thu")
    expect(output).toContain("350.000đ")
  })

  it("có ô chọn ngày để xem báo cáo quá khứ, không chọn được ngày tương lai", () => {
    const output = reports()
    expect(output).toMatch(/<input[^>]*id="adm-report-from"[^>]*>/)
    const to = output.match(/<input[^>]*id="adm-report-to"[^>]*>/)?.[0] ?? ""
    expect(to).toContain('type="date"')
    expect(to).toContain('max="2026-11-28"')
    expect(to).toContain('value="2026-11-27"')
  })

  it("khách theo quốc tịch: sáu ô tổng và một dòng cho từng ngày", () => {
    const output = reports()
    const section = output.slice(output.indexOf("Khách theo quốc tịch"), output.indexOf("Doanh thu theo ngày"))
    const tiles = [...section.matchAll(/<dt[^>]*>([^<]*)<\/dt>.*?tabular-nums[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]])
    expect(tiles).toEqual([
      ["Local", "31"],
      ["NNN Âu", "7"],
      ["NNN Nga", "11"],
      ["NNN Á", "5"],
      ["Chưa rõ", "3"],
      ["Chưa phân loại", "5"],
    ])
    // Tổng và dòng của ngày 23/11.
    expect(section.match(/Trung 2, Hàn 1, chưa tách nước 2/g)).toHaveLength(2)
    const rows = [...section.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map((row) =>
      [...row[1].matchAll(/<t[hd][^>]*>([^<]*)</g)].map((cell) => cell[1]),
    )
    expect(rows).toEqual([
      ["Ngày", "Local", "NNN Âu", "NNN Nga", "NNN Á", "Chưa rõ", "Chưa phân loại"],
      ["21/11", "7", "0", "0", "0", "0", "5"],
      ["22/11", "0", "0", "0", "0", "0", "0"],
      ["23/11", "24", "7", "11", "5", "3", "0"],
    ])
  })

  it("có số iPOS: nói rõ phần iPOS, đêm thiếu file và bill app chưa tính", () => {
    const [first, second, third] = REPORT.byDate
    mockState.result.data = {
      ...REPORT,
      totals: {
        ...REPORT.totals,
        spendBasis: { revenueVnd: 10_000_000, guests: 50 },
        ipos: { bills: 5, revenueVnd: 2_500_000, missingNights: 1, ignoredAppBills: 3 },
      },
      byDate: [
        { ...first, source: "IPOS" },
        { ...second, source: "IPOS_MISSING", gap: true },
        { ...third, source: "APP" },
      ],
    }
    const output = reports()
    expect(output).toContain("Gồm 2.500.000đ từ iPOS, 5 bill")
    expect(output).toContain("Còn 1 đêm chưa có file iPOS")
    expect(output).toContain("App có 3 bill, chưa tính vào doanh thu")
    expect(output).toContain("tính trên 50 khách của đêm có doanh thu")
    expect(output).toContain('data-labels="21/11 iPOS|22/11 thiếu|23/11"')
    expect(output).toContain('href="/admin/ipos"')
    // Xem gộp ba quán thì không biết phải mở trang iPOS của quán nào.
    mockState.result.data = { ...(mockState.result.data as BusinessReportView), byVenue: [] }
    expect(reports()).not.toContain('href="/admin/ipos"')
  })

  it("ca đang chạy lấy số iPOS: nói chưa có số, không hiện 0đ như thể quán không bán được", () => {
    mockState.result.data = {
      ...REPORT,
      totals: {
        ...REPORT.totals,
        revenueVnd: 0,
        paidBills: 0,
        ipos: { bills: 0, revenueVnd: 0, missingNights: 0, pendingNights: 1, ignoredAppBills: 0 },
      },
    }
    const output = reports()
    expect(output).toContain("Đêm mới nhất lấy số iPOS, nhập được file từ 15:00 hôm sau.")
    expect(output).toMatch(/Doanh thu đã thu<\/dt>.*?—.*?chưa có số iPOS/)
    expect(output).not.toContain("chưa có file iPOS, doanh thu đang thiếu")
  })

  it("không có số iPOS thì không nhắc tới iPOS", () => {
    expect(reports()).not.toContain("iPOS")
    mockState.result.data = {
      ...REPORT,
      totals: { ...REPORT.totals, ipos: { bills: 0, revenueVnd: 0, missingNights: 0, ignoredAppBills: 0 } },
    }
    expect(reports()).not.toContain("iPOS")
  })

  it("món đã bán dùng chung khoảng ngày và phạm vi quán", () => {
    expect(reports()).toContain('data-items="2026-11-21|2026-11-27|false"')
  })

  it("vẽ đủ mọi ngày trong khoảng, kể cả ngày doanh thu 0", () => {
    expect(reports()).toContain('data-points="3"')
  })

  it("nguồn chưa có booking nào thì tỷ lệ là gạch ngang, không phải 0%", () => {
    const output = reports()
    expect(output).toContain("66.7%")
    expect(output).toContain("—")
  })

  it("khoảng chưa bán được gì thì nói thẳng thay vì vẽ biểu đồ rỗng", () => {
    mockState.result = {
      ...mockState.result,
      data: { ...REPORT, totals: { ...REPORT.totals, revenueVnd: 0 } },
    }
    const output = reports()
    expect(output).toContain("Chưa có bill nào được thu")
    expect(output).not.toContain("data-chart")
  })

  it("chế độ mô phỏng nhận 501 và được giải thích, không hiện như sự cố", () => {
    mockState.result = {
      ...mockState.result,
      data: undefined,
      isError: true,
      error: new ApiError(501, "NOT_SUPPORTED_BY_BACKEND", "Chế độ mô phỏng không có dữ liệu hóa đơn."),
    }
    const output = reports()
    expect(output).toContain("Chế độ mô phỏng không có dữ liệu hóa đơn")
    expect(output).not.toContain("Không đọc được số liệu")
  })

  it("lỗi thật thì hiện lý do và nút thử lại", () => {
    mockState.result = {
      ...mockState.result,
      data: undefined,
      isError: true,
      error: new ApiError(500, "BOOM", "Máy chủ lỗi."),
    }
    const output = reports()
    expect(output).toContain("Không đọc được số liệu")
    expect(output).toContain("Thử lại")
  })
})

describe("Đối soát cuối ngày", () => {
  beforeEach(() => {
    mockState.result = { data: RECONCILIATION, isPending: false, isError: false, error: null, refetch: vi.fn() }
  })

  it("khớp thì nói khớp và lệch bằng 0", () => {
    const output = reconciliation()
    expect(output).toContain("Khớp")
    expect(output).toContain("Phải thu (bill)")
    expect(output).toContain("Đã thu (giao dịch)")
    expect(output).toContain("Không còn bill nào chưa thu")
  })

  it("thu thiếu hiện số âm kèm lời nhắc tìm trước khi đóng ca", () => {
    mockState.result = {
      ...mockState.result,
      data: {
        ...RECONCILIATION,
        collectedVnd: 350_000,
        differenceVnd: -450_000,
        openBills: [
          {
            billId: 9,
            billCode: "B261127-0009",
            visitId: 31,
            totalVnd: 200_000,
            closedAt: new Date("2026-11-27T15:30:00Z"),
            tableCodes: ["A3"],
            socialLabel: null,
            visitClosed: true,
          },
        ],
        openBillCount: 63,
        outstandingVnd: 200_000,
      } satisfies ReconciliationView,
    }
    const output = reconciliation()
    expect(output).toContain("Thu thiếu so với bill")
    expect(output).toContain("−450.000đ")
    expect(output).toContain("B261127-0009")
    expect(output).toContain("A3 (đã đóng bàn)")
    // Danh sách chỉ có một dòng nhưng số bill thật là 63.
    expect(output).toContain("63")
  })

  it("hai bill lệch bù nhau: không nói khớp, nêu mã và lý do từng bill", () => {
    const bill = { visitId: 1, billBusinessDate: "2026-11-27", billStatus: "PAID" }
    mockState.result = {
      ...mockState.result,
      data: {
        ...RECONCILIATION,
        mismatchCount: 2,
        mismatches: [
          {
            ...bill,
            billId: 1,
            billCode: "LECH-1",
            reason: "MISSING_PAYMENT",
            expectedVnd: 100_000,
            collectedVnd: 0,
            differenceVnd: -100_000,
          },
          {
            ...bill,
            billId: 2,
            billCode: "LECH-2",
            reason: "BILL_NOT_PAID",
            expectedVnd: 0,
            collectedVnd: 100_000,
            differenceVnd: 100_000,
          },
        ],
      } satisfies ReconciliationView,
    }
    const output = reconciliation()
    expect(output).toContain("Có bill lệch nhưng tổng bù nhau")
    expect(output).not.toContain("Mọi bill đã thu đều có giao dịch")
    for (const text of ["LECH-1", "LECH-2", "không có giao dịch", "bill chưa ghi đã thu", "−100.000đ", "+100.000đ"]) {
      expect(output).toContain(text)
    }
  })

  it("món chưa lên bill, ca trước chưa thu và tiền thu sau giờ cắt ca đều hiện riêng", () => {
    mockState.result = {
      ...mockState.result,
      data: {
        ...RECONCILIATION,
        unbilledVisits: [
          {
            visitId: 8,
            tableCodes: ["SOCIAL"],
            socialLabel: "Nhóm Minh",
            itemCount: 2,
            subtotalVnd: 100_000,
            estimatedTotalVnd: 108_000,
            visitClosed: false,
          },
        ],
        unbilledVnd: 108_000,
        receivableVnd: 908_000,
        earlierOpen: [
          { businessDate: "2026-11-26", billCount: 1, billVnd: 77_000, unbilledVisitCount: 1, unbilledVnd: 54_000 },
        ],
        lateCaptured: { count: 1, amountVnd: 33_000, cashVnd: 33_000 },
        collectedForEarlierShifts: { count: 1, amountVnd: 22_000, cashVnd: 0 },
      } satisfies ReconciliationView,
    }
    const output = reconciliation()
    for (const text of [
      "Nhóm Minh",
      "108.000đ",
      "908.000đ",
      "Ca trước còn chưa thu",
      "77.000đ",
      "54.000đ",
      "33.000đ",
      "22.000đ",
    ]) {
      expect(output).toContain(text)
    }
  })

  it("thu thừa cũng là bất thường, không được hiện là ổn", () => {
    mockState.result = {
      ...mockState.result,
      data: { ...RECONCILIATION, collectedVnd: 900_000, differenceVnd: 100_000, mismatchCount: 1 },
    }
    const output = reconciliation()
    expect(output).toContain("Thu thừa so với bill")
    expect(output).toContain("+100.000đ")
    expect(output).not.toContain("Mọi bill đã thu đều có giao dịch")
  })

  it("Đợt 3: bill đã thu rồi huỷ hiện đủ bàn, cách hoàn, người hoàn và phần két lệch", () => {
    expect(reconciliation()).not.toContain("Bill đã thu rồi huỷ")
    mockState.result = {
      ...mockState.result,
      data: {
        ...RECONCILIATION,
        voids: {
          items: [
            {
              billId: 9,
              billCode: "B261126-0009",
              billBusinessDate: "2026-11-26",
              refundBusinessDate: "2026-11-27",
              tableLabel: "A5",
              paymentMethod: "BANK_TRANSFER",
              refundMethod: "CASH",
              amountVnd: 77_000,
              reason: "Thu nhầm bàn",
              voidedBy: "Lan",
              voidedAt: new Date("2026-11-27T14:00:00Z"),
            },
          ],
          cashEffectVnd: -77_000,
        },
      } satisfies ReconciliationView,
    }
    const output = reconciliation()
    for (const text of ["B261126-0009", "A5", "Hoàn tiền mặt", "Lan. Thu nhầm bàn", "ít hơn"])
      expect(output).toContain(text)
  })

  it("liệt kê lần hoàn tiền từng món: món, tiền, người hoàn", () => {
    mockState.result = {
      ...mockState.result,
      data: {
        ...RECONCILIATION,
        refunds: {
          items: [
            {
              refundId: 1,
              billId: 9,
              billCode: "B261126-0009",
              billBusinessDate: "2026-11-26",
              refundBusinessDate: "2026-11-27",
              tableLabel: "A5",
              paymentMethod: "CASH",
              refundMethod: "CASH",
              amountVnd: 165_000,
              reason: "Khách trả lại",
              refundedBy: "Lan",
              items: [{ itemName: "Bia", variantDisplayName: "Chai", quantity: 3 }],
            },
          ],
          cashEffectVnd: -165_000,
        },
      } satisfies ReconciliationView,
    }
    const output = reconciliation()
    for (const text of ["Hoàn tiền từng món", "3 Bia (Chai)", "Lan. Khách trả lại", "ít hơn"])
      expect(output).toContain(text)
  })

  it("chuyển khoản không có khái niệm khách đưa / thối lại", () => {
    const output = reconciliation()
    expect(output).toContain("Tiền mặt")
    expect(output).toContain("Chuyển khoản")
    expect(output).toContain("600.000đ")
  })
})
