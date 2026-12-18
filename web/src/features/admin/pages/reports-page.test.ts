import { createElement, type ReactElement } from "react"
import { renderToString } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, type BusinessReportView, type ReconciliationView } from "@/services/contracts"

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
  },
  byDate: [
    { businessDate: "2026-11-21", revenueVnd: 2_500_000, paidBills: 5, visits: 4, guests: 12 },
    { businessDate: "2026-11-22", revenueVnd: 0, paidBills: 0, visits: 0, guests: 0 },
    { businessDate: "2026-11-23", revenueVnd: 10_000_000, paidBills: 20, visits: 16, guests: 50 },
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
  outstandingVnd: 0,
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
  BarChart: ({ ariaLabel, data }: { ariaLabel: string; data: unknown[] }) =>
    createElement("div", { "data-chart": ariaLabel, "data-points": data.length }),
}))

import AdminReconciliationPage from "./reconciliation-page"
import AdminReportsPage from "./reports-page"

const html = (element: ReactElement) => renderToString(element)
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
          },
        ],
        outstandingVnd: 200_000,
      } satisfies ReconciliationView,
    }
    const output = reconciliation()
    expect(output).toContain("Thu thiếu so với bill")
    expect(output).toContain("−450.000đ")
    expect(output).toContain("B261127-0009")
  })

  it("thu thừa cũng là bất thường, không được hiện là ổn", () => {
    mockState.result = {
      ...mockState.result,
      data: { ...RECONCILIATION, collectedVnd: 900_000, differenceVnd: 100_000 },
    }
    const output = reconciliation()
    expect(output).toContain("Thu thừa so với bill")
    expect(output).toContain("+100.000đ")
    expect(output).not.toContain("Mọi bill đã thu đều có giao dịch")
  })

  it("chuyển khoản không có khái niệm khách đưa / thối lại", () => {
    const output = reconciliation()
    expect(output).toContain("Tiền mặt")
    expect(output).toContain("Chuyển khoản")
    expect(output).toContain("600.000đ")
  })
})
