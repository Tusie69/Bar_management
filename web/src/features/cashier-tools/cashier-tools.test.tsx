import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { Permission } from "@/domain/access"
import {
  PAYMENT_FEATURES_OFF,
  type CashDrawer as CashDrawerData,
  type BillGroup,
  type CashShift,
  type GroupBill,
  type Debt,
  type DebtBook,
  type SettledBills as SettledBillsData,
} from "@/services/payment"
import { paymentFeaturesKey } from "@/features/payment/use-payment-features"
import { CashDrawer, drawerLines } from "./cash-drawer"
import { cardReferenceIssue } from "./card-dialog"
import { GroupCollect, GroupReceipt } from "./group-collect"
import { overLimitVnd } from "./credit-dialog"
import { Debts, groupByCustomer } from "./debts"
import { refundOptions, SettledBills } from "./settled-bills"
import { availableTools } from "./tools"

const render = (component: () => React.ReactNode, data: [readonly unknown[], unknown][]) => {
  const client = new QueryClient()
  for (const [key, value] of data) client.setQueryData(key, value)
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(component)))
}
const can =
  (...codes: Permission[]) =>
  (code: Permission) =>
    codes.includes(code)

describe("Sổ thu ngân", () => {
  it("quán chưa bật gì thì không có mục nào, kể cả người đủ quyền", () => {
    expect(availableTools(PAYMENT_FEATURES_OFF, () => true)).toEqual([])
  })
  it("mục chỉ hiện khi quán đã bật và người này có quyền", () => {
    const features = { ...PAYMENT_FEATURES_OFF, voidPaid: true }
    expect(availableTools(features, can("payment.collect")).map((tool) => tool.key)).toEqual(["bills"])
    expect(availableTools(features, can("order.read"))).toEqual([])
    const drawer = { ...PAYMENT_FEATURES_OFF, cashDrawer: true }
    expect(availableTools(drawer, can("payment.collect"))).toEqual([])
    expect(availableTools(drawer, can("cash_drawer.manage")).map((tool) => tool.key)).toEqual(["drawer"])
  })
})

describe("bill đã thu", () => {
  const data: SettledBillsData = {
    businessDate: "2026-12-26",
    currentBusinessDate: "2026-12-26",
    canVoid: true,
    items: [
      {
        billId: 1,
        billCode: "B261226-0001",
        visitId: 7,
        tableLabel: "A1",
        totalVnd: 110_000,
        method: "BANK_TRANSFER",
        receivingAccount: "BACKUP",
        paidAt: "2026-12-26T14:00:00.000Z",
        paidBy: "Hà",
        void: null,
      },
      {
        billId: 2,
        billCode: "B261226-0002",
        visitId: 8,
        tableLabel: "A2",
        totalVnd: 220_000,
        method: "CASH",
        receivingAccount: null,
        paidAt: "2026-12-26T14:05:00.000Z",
        paidBy: "Hà",
        void: {
          billId: 2,
          billCode: "B261226-0002",
          refundMethod: "CASH",
          refundAmountVnd: 220_000,
          reason: "Thu nhầm bàn",
          voidedBy: "Lan",
          voidedAt: "2026-12-26T14:10:00.000Z",
        },
      },
    ],
  }
  const html = (patch: Partial<SettledBillsData> = {}) =>
    render(SettledBills, [
      [paymentFeaturesKey, { ...PAYMENT_FEATURES_OFF, voidPaid: true }],
      [["settled-bills", null], { ...data, ...patch }],
    ])

  it("bill đã huỷ không còn nút huỷ và ghi rõ cách hoàn, người huỷ, lý do", () => {
    const output = html()
    expect(output.match(/>Huỷ bill</g)).toHaveLength(1)
    expect(output).toContain("Hoàn tiền mặt")
    expect(output).toContain("Lan. Thu nhầm bàn")
    expect(output).toContain("tài khoản dự phòng")
  })
  it("không huỷ được thì không có nút; bill ca trước nói rõ ai huỷ được", () => {
    expect(html({ canVoid: false })).not.toContain(">Huỷ bill<")
    expect(html({ canVoid: false, businessDate: "2026-12-25" })).toContain("chỉ Chủ quán hoặc Admin")
  })
})

describe("két tiền mặt", () => {
  const shift: CashShift = {
    id: 3,
    businessDate: "2026-12-26",
    status: "OPEN",
    openingVnd: 1_000_000,
    openedBy: "Hà",
    openedAt: "2026-12-26T12:00:00.000Z",
    cashInVnd: 500_000,
    cashInForEarlierVnd: 200_000,
    debtRepaidVnd: 50_000,
    refundVnd: 100_000,
    overpaidReturnedVnd: 40_000,
    expenseVnd: 60_000,
    expectedVnd: 1_350_000,
    countedVnd: null,
    differenceVnd: null,
    differenceReason: null,
    countedBy: null,
    countedByUserId: null,
    countedAt: null,
    receivedBy: null,
    receivedAt: null,
    expenses: [],
  }
  const drawer = (patch: Partial<CashDrawerData>) =>
    render(CashDrawer, [
      [
        ["cash-drawer"],
        {
          businessDate: "2026-12-26",
          current: null,
          awaitingReceipt: [],
          lastCountedVnd: null,
          outsideDrawer: { count: 0, amountVnd: 0 },
          categories: [{ code: "ICE_WATER", label: "Đá, nước" }],
          ...patch,
        } satisfies CashDrawerData,
      ],
    ])

  it("các dòng cộng lại đúng bằng tiền phải có, tiền ca trước tách riêng", () => {
    const lines = drawerLines(shift)
    const total = lines.pop()!
    expect(lines.reduce((sum, line) => sum + line.amountVnd, 0)).toBe(total.amountVnd)
    expect(lines.find((line) => line.label.includes("ca trước"))?.amountVnd).toBe(200_000)
  })

  it("tiền thu lúc chưa mở két thì báo rõ", () => {
    expect(drawer({ outsideDrawer: { count: 2, amountVnd: 220_000 } })).toContain("2 khoản tiền mặt (220.000đ)")
    expect(drawer({ current: shift })).not.toContain("chưa mở két")
  })

  it("két đã đếm hiện số lệch, lý do và chờ người nhận", () => {
    const html = drawer({
      awaitingReceipt: [
        {
          ...shift,
          status: "COUNTED",
          countedVnd: 1_280_000,
          differenceVnd: -20_000,
          differenceReason: "Thối nhầm",
          countedBy: "Hà",
          countedAt: "2026-12-26T20:00:00.000Z",
        },
      ],
    })
    for (const text of ["Chờ nhận bàn giao", "Thiếu", "20.000đ", "Lý do lệch: Thối nhầm"]) expect(html).toContain(text)
  })
})

describe("công nợ", () => {
  it("huỷ bill ghi nợ chỉ có cách xoá nợ", () => {
    expect(refundOptions("CREDIT").map((option) => option.value)).toEqual(["DEBT_CANCEL"])
    expect(refundOptions("CASH").map((option) => option.value)).toEqual(["CASH", "BANK_TRANSFER"])
    expect(refundOptions("CARD").map((option) => option.value)).toEqual(["CARD", "CASH", "BANK_TRANSFER"])
  })

  const debt = (id: number, patch: Partial<Debt> = {}): Debt => ({
    id,
    billCode: `B-${id}`,
    businessDate: "2026-12-26",
    customerName: "Khách Thử",
    phoneLast3: "123",
    customerKey: "1-1",
    referrerId: 5,
    referrerLabel: "Công - LT",
    amountVnd: 110_000,
    repaidVnd: 0,
    remainingVnd: 110_000,
    status: "OPEN",
    recordedBy: "Hà",
    recordedAt: "2026-12-26T14:00:00.000Z",
    overLimitVnd: null,
    approvedBy: null,
    approvalReason: null,
    payments: [],
    ...patch,
  })
  const book = (patch: Partial<DebtBook> = {}) =>
    render(Debts, [
      [["debt-book"], { canApprove: false, staff: [], debts: [], requests: [], ...patch } satisfies DebtBook],
    ])

  it("vượt định mức tính trên tổng nợ còn lại; chưa khai thì coi như 0", () => {
    expect(overLimitVnd({ limitVnd: 200_000, outstandingVnd: 90_000 }, 110_000)).toBe(0)
    expect(overLimitVnd({ limitVnd: 200_000, outstandingVnd: 110_000 }, 110_000)).toBe(20_000)
    expect(overLimitVnd({ limitVnd: null, outstandingVnd: 0 }, 1)).toBe(1)
  })

  it("gom theo khách cùng số điện thoại, cộng phần còn nợ", () => {
    const groups = groupByCustomer([
      debt(1),
      debt(2, { remainingVnd: 40_000 }),
      debt(3, { customerKey: "1-3", remainingVnd: 500_000 }),
    ])
    expect(groups.map((group) => [group.key, group.remainingVnd, group.debts.length])).toEqual([
      ["1-3", 500_000, 1],
      ["1-1", 150_000, 2],
    ])
  })

  it("khoản đã xong ẩn mặc định; nhân viên vượt định mức chỉ được hiện ra, nói rõ không trừ lương", () => {
    const html = book({
      debts: [debt(1), debt(2, { status: "PAID", remainingVnd: 0, billCode: "B-DA-TRA" })],
      staff: [
        {
          referrerId: 5,
          label: "Công - LT",
          isActive: true,
          limitVnd: 50_000,
          outstandingVnd: 110_000,
          overLimit: true,
        },
      ],
    })
    for (const text of ["Còn 110.000đ", "Vượt định mức", "không tự trừ lương"]) expect(html).toContain(text)
    expect(html).not.toContain("B-DA-TRA")
  })

  it("chỉ người duyệt được mới thấy nút Duyệt", () => {
    const requests: DebtBook["requests"] = [
      {
        id: 1,
        billId: 9,
        billCode: "B-9",
        referrerId: 5,
        referrerLabel: "Công - LT",
        amountVnd: 110_000,
        reason: "Khách quen",
        status: "PENDING",
        requestedBy: "Hà",
        requestedAt: "2026-12-26T14:00:00.000Z",
      },
    ]
    expect(book({ requests })).not.toContain("Từ chối")
    expect(book({ requests, canApprove: true })).toContain("Từ chối")
  })
})

describe("thu chung nhiều bàn", () => {
  const groupBill = (billId: number, tableLabel: string, totalVnd: number): GroupBill => ({
    billId,
    billCode: `B-${billId}`,
    visitId: billId,
    tableLabel,
    businessDate: "2026-12-26",
    totalVnd,
  })
  const bills = [groupBill(1, "A1", 110_000), groupBill(2, "Khách đứng 3", 221_000)]

  it("danh sách ghi rõ bill thuộc bàn nào và chưa chọn thì chưa thu được", () => {
    const html = render(GroupCollect, [[["group-candidates"], bills]])
    for (const text of ["A1", "Khách đứng 3", "110.000đ", "221.000đ", "0 bill · 0đ"]) expect(html).toContain(text)
    expect(html).toMatch(/disabled=""[^>]*>Thu chung</)
  })

  it("bill tổng ghi từng bill, tổng, tiền đưa và tiền thối", () => {
    const group: BillGroup = {
      id: 1,
      businessDate: "2026-12-26",
      method: "CASH",
      receivingAccount: null,
      totalVnd: 331_000,
      tenderedVnd: 400_000,
      changeVnd: 69_000,
      overpaidVnd: 0,
      collectedBy: "Hà",
      collectedAt: "2026-12-26T14:00:00.000Z",
      bills,
      void: null,
    }
    const html = render(() => <GroupReceipt group={group} />, [])
    for (const text of ["A1", "Khách đứng 3", "Tổng 2 bill", "331.000đ", "400.000đ", "69.000đ", "Hà"])
      expect(html).toContain(text)
  })
})

describe("quẹt thẻ", () => {
  it("nhận mã giao dịch trên phiếu, không nhận chuỗi dài như số thẻ", () => {
    for (const value of ["FTX-009123", "012345678901", " abcd "]) expect(cardReferenceIssue(value)).toBeNull()
    for (const value of ["0000000000000000", "0000 0000 0000 0000", "THE 0000-0000-0000-0"])
      expect(cardReferenceIssue(value)).toContain("số thẻ")
    for (const value of ["", "123", "mã số"]) expect(cardReferenceIssue(value)).toContain("mã giao dịch")
  })
})
