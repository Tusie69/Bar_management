import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { Permission } from "@/domain/access"
import {
  PAYMENT_FEATURES_OFF,
  type CashDrawer as CashDrawerData,
  type CashShift,
  type SettledBills as SettledBillsData,
} from "@/services/payment"
import { CashDrawer, drawerLines } from "./cash-drawer"
import { SettledBills } from "./settled-bills"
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
    render(SettledBills, [[["settled-bills", null], { ...data, ...patch }]])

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
    refundVnd: 100_000,
    overpaidReturnedVnd: 40_000,
    expenseVnd: 60_000,
    expectedVnd: 1_300_000,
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
