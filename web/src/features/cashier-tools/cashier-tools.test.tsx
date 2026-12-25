import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { Permission } from "@/domain/access"
import { PAYMENT_FEATURES_OFF, type SettledBills as SettledBillsData } from "@/services/payment"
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
