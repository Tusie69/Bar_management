import { describe, expect, it } from "vitest"
import type { AccountingBill, RevenueDay } from "./accounting-data"
import { BILL_COLUMNS, billColumns, leftOutText, methodLabel, revenueColumns, toSheet, totalRow } from "./columns"
import { periodRange, rangeProblem } from "./period"
import { buildXlsx } from "./xlsx"

describe("kỳ báo cáo", () => {
  it("tháng trước qua đầu năm và tháng Hai", () => {
    expect(periodRange("last-month", "2027-01-05")).toEqual({ from: "2026-12-01", to: "2026-12-31" })
    expect(periodRange("last-month", "2027-03-31")).toEqual({ from: "2027-02-01", to: "2027-02-28" })
    expect(periodRange("month", "2027-03-31")).toEqual({ from: "2027-03-01", to: "2027-03-31" })
    expect(periodRange("yesterday", "2027-01-01")).toEqual({ from: "2026-12-31", to: "2026-12-31" })
  })

  it("chặn khoảng ngược, quá dài và ô ngày chưa gõ xong", () => {
    expect(rangeProblem({ from: "2027-01-01", to: "2027-04-02" })).toBeNull()
    expect(rangeProblem({ from: "2027-01-01", to: "2027-04-03" })).toContain("92 ngày")
    expect(rangeProblem({ from: "2027-01-02", to: "2027-01-01" })).toContain("trước")
    expect(rangeProblem({ from: "", to: "2027-01-01" })).toContain("Chọn đủ")
    expect(rangeProblem({ from: "0002-01-01", to: "2027-01-01" })).toContain("Chọn đủ")
  })
})

const day = (over: Partial<RevenueDay>): RevenueDay => ({
  businessDate: "2026-12-25",
  paidBills: 2,
  subtotalVnd: 300_000,
  vatVnd: 30_000,
  roundingVnd: 0,
  totalVnd: 330_000,
  methods: { CASH: 330_000 },
  ...over,
})

describe("cột", () => {
  it("mỗi hình thức có thật một cột, hình thức lạ vẫn hiện; dòng tổng cộng đúng", () => {
    const columns = revenueColumns(["CASH", "CARD_X"])
    expect(columns.slice(-2).map((column) => column.header)).toEqual(["Tiền mặt", "CARD_X"])
    const rows = [day({}), day({ paidBills: 1, totalVnd: 70_000, methods: { CARD_X: 70_000 } })]
    expect(totalRow(columns, rows)).toEqual(["Tổng", 3, 600_000, 60_000, 0, 400_000, 330_000, 70_000])
    expect(methodLabel(null)).toBeNull()
    expect(methodLabel("CARD")).toBe("Thẻ")
    expect(methodLabel("CREDIT")).toBe("Ghi nợ (chưa có tiền)")
  })

  it("có số iPOS thì thêm nguồn, giảm giá, phí ở cuối; không có thì cột như cũ", () => {
    const plain = revenueColumns(["CASH"]).map((column) => column.header)
    const columns = revenueColumns(["CASH"], true)
    expect(columns.map((column) => column.header)).toEqual([...plain, "Nguồn", "Giảm giá", "Phí dịch vụ"])
    const rows = [
      day({ source: "IPOS", subtotalVnd: 200_000, vatVnd: 0, discountVnd: 10_000, feeVnd: 19_000, totalVnd: 209_000 }),
      day({ source: "APP" }),
    ]
    expect(rows.map((row) => columns.slice(-3).map((column) => column.value(row)))).toEqual([
      ["iPOS", 10_000, 19_000],
      ["App", 0, 0],
    ])
    expect(totalRow(columns, rows).slice(-3)).toEqual([null, 10_000, 19_000])
    expect(methodLabel("OTHER")).toBe("Hình thức khác")
  })

  it("bill iPOS: không bịa người thu và thuế suất", () => {
    const ipos = { source: "IPOS", billId: null, closedBy: null, paidBy: null, vatRateBasisPoints: 0 } as AccountingBill
    const value = (header: string) =>
      billColumns(true)
        .find((column) => column.header === header)
        ?.value(ipos)
    expect([value("Người thu"), value("Người xuất"), value("VAT (%)"), value("Nguồn")]).toEqual([
      null,
      null,
      null,
      "iPOS",
    ])
    expect(billColumns(false)).toEqual(BILL_COLUMNS)
    const headers = billColumns(true).map((column) => column.header)
    expect(new Set(headers).size).toBe(headers.length)
  })

  it("nói ra phần chưa có trong doanh thu", () => {
    expect(leftOutText({ missingNights: 2, ignoredAppBills: 3 })).toBe(
      "Còn 2 đêm chưa có file iPOS, số đang thiếu. App có 3 bill ở đêm lấy số iPOS, chưa tính vào doanh thu.",
    )
    expect(leftOutText({ missingNights: 0, ignoredAppBills: 0 })).toBeNull()
    expect(leftOutText({})).toBeNull()
    expect(leftOutText({ hiddenOpenBills: 2 })).toBe("App có 2 bill chưa thu ở đêm lấy số iPOS, xem ở thẻ Đối soát.")
  })

  it("bill đã hoàn món có cột số tiền đã hoàn", () => {
    const column = BILL_COLUMNS.find(({ header }) => header === "Đã hoàn món")
    expect(column?.value({ refundedVnd: 165_000 } as AccountingBill)).toBe(165_000)
    expect(column?.value({} as AccountingBill)).toBe(0)
  })

  it("tên cột không trùng nhau", () => {
    const headers = BILL_COLUMNS.map((column) => column.header)
    expect(new Set(headers).size).toBe(headers.length)
  })
})

describe("file Excel", () => {
  const bill: AccountingBill = {
    billId: 1,
    billCode: "=HYPERLINK(1)",
    businessDate: "2026-12-25",
    status: "PAID",
    tables: 'A1 & <B2> "x"\u0007',
    vatRateBasisPoints: 1000,
    subtotalVnd: 300_000,
    vatVnd: 30_000,
    roundingVnd: 0,
    totalVnd: 330_000,
    closedAt: "2026-12-25T18:00:00.000Z",
    closedBy: "Thu ngân",
    paidAt: "2026-12-25T18:30:00.000Z",
    paidBy: "Thu ngân",
    method: "CASH",
  }
  const text = new TextDecoder().decode(buildXlsx([toSheet("Bill: tháng/12", BILL_COLUMNS, [bill])]))

  it("chữ là chuỗi thuần đã thoát ký tự, không có công thức", () => {
    expect(text).toContain('t="inlineStr"><is><t xml:space="preserve">=HYPERLINK(1)</t>')
    expect(text).toContain("A1 &amp; &lt;B2&gt; &quot;x&quot;</t>")
    expect(text).not.toContain("<f>")
    expect(text).toContain('name="Bill- tháng-12"')
  })

  it("dòng tổng dưới cột ngày là chữ, không ô nào ra NaN", () => {
    const columns = revenueColumns(["CASH"])
    const rows = [day({})]
    const file = new TextDecoder().decode(buildXlsx([toSheet("DT", columns, rows, totalRow(columns, rows))]))
    expect(file).toContain('<c r="A3" s="4" t="inlineStr"><is><t xml:space="preserve">Tổng</t>')
    expect(file).not.toContain("NaN")
  })

  it("tiền là số; giờ theo giờ Việt Nam", () => {
    expect(text).toContain('<c r="I2" s="1"><v>330000</v></c>')
    // 25/12/2026 = 46381; 18:30 UTC là 01:30 sáng 26/12 giờ Việt Nam.
    expect(text).toContain('<c r="A2" s="2"><v>46381</v></c>')
    expect(text).toContain('<c r="K2" s="3"><v>46382.0625</v></c>')
  })
})
