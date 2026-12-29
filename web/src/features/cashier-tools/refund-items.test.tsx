import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { PaymentFeatures } from "@/services/payment"
import {
  PAYMENT_FEATURES_OFF,
  type BillGroup,
  type BillRefund,
  type PayBill,
  type RefundOptionItem,
  type RefundOptions,
  type SettledBill,
  type SettledBills as SettledBillsData,
} from "@/services/payment"
import { BillFacts } from "@/features/payment/bill-facts"
import { paymentFeaturesKey } from "@/features/payment/use-payment-features"
import { ReturnForm } from "@/features/leader/return-dialog"
import { ApiError } from "@/services"
import { GroupReceipt } from "./group-collect"
import { RefundForm } from "./refund-items"
import { refundItemsOf, refundKindsFor, refundText, type RefundPick } from "./refund-model"
import { SettledBills } from "./settled-bills"
import { availableTools } from "./tools"

const beer: RefundOptionItem = {
  orderLineId: 11,
  itemName: "Bia",
  variantDisplayName: "Chai",
  note: null,
  orderRound: 1,
  unitCode: "BOTTLE",
  unitPriceVnd: 50_000,
  quantity: 3,
  ticketStatus: "SUBMITTED",
}
const gin: RefundOptionItem = {
  ...beer,
  orderLineId: 12,
  itemName: "Gin Tonic",
  variantDisplayName: "Ly",
  unitCode: "GLASS",
  ticketStatus: "READY",
}
const refund: BillRefund = {
  id: 5,
  billId: 1,
  billCode: "B261230-0001",
  businessDate: "2026-12-30",
  method: "CASH",
  amountVnd: 165_000,
  reason: "Khách trả lại",
  refundedBy: "Lan",
  refundedAt: "2026-12-30T14:20:00.000Z",
  items: [{ orderLineId: 11, itemName: "Bia", variantDisplayName: "Chai", quantity: 3, returnKind: "UNOPENED" }],
}

function render(node: ReactNode, data: [readonly unknown[], unknown][] = []): string {
  const client = new QueryClient()
  for (const [key, value] of data) client.setQueryData(key, value)
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>)
}

describe("chọn món để hoàn", () => {
  const pick = (patch: Partial<RefundPick>): RefundPick => ({ quantity: 1, confirmMismatch: false, ...patch })

  it("món đã pha không có trong lựa chọn; chai còn nguyên chỉ cho món bán theo chai", () => {
    expect(refundKindsFor("BOTTLE")).toEqual(["NOT_MADE", "UNOPENED", "VENUE_FAULT"])
    expect(refundKindsFor("GLASS")).toEqual(["NOT_MADE", "VENUE_FAULT"])
  })

  it("chỉ gửi khi mọi món đã chọn đủ: trạng thái món, và xác nhận nếu quầy đã nhận", () => {
    const of = (picks: Record<number, RefundPick>) => refundItemsOf([beer, gin], picks)
    expect(of({})).toBeNull()
    expect(of({ 11: pick({ quantity: 0, returnKind: "UNOPENED" }) })).toBeNull()
    expect(of({ 11: pick({}) })).toBeNull()
    expect(of({ 11: pick({ quantity: 2, returnKind: "UNOPENED" }) })).toEqual([
      { orderLineId: 11, quantity: 2, returnKind: "UNOPENED" },
    ])
    expect(of({ 12: pick({ returnKind: "NOT_MADE" }) })).toBeNull()
    expect(of({ 12: pick({ returnKind: "NOT_MADE", confirmMismatch: true }) })).toEqual([
      { orderLineId: 12, quantity: 1, returnKind: "NOT_MADE", confirmMismatch: true },
    ])
    // Máy khác vừa hoàn bớt: không gửi quá số còn lại.
    expect(of({ 11: pick({ quantity: 9, returnKind: "UNOPENED" }) })).toEqual([
      { orderLineId: 11, quantity: 3, returnKind: "UNOPENED" },
    ])
  })

  it("một lần hoàn đọc được món gì, bao nhiêu tiền, cách nào, ai, lúc nào", () => {
    expect(refundText(refund)).toBe("Hoàn 3 Bia (Chai), 165.000đ, tiền mặt · 21:20 · Lan. Khách trả lại")
  })
})

describe("hộp hoàn món", () => {
  const options: RefundOptions = {
    billId: 1,
    billCode: "B261230-0001",
    netTotalVnd: 550_000,
    methods: ["CASH", "BANK_TRANSFER"],
    items: [beer, gin],
  }
  const form = (patch: Partial<RefundOptions> = {}) =>
    render(<RefundForm options={{ ...options, ...patch }} onClose={() => undefined} />)

  it("liệt kê món còn hoàn được, nói rõ món đã pha thì không hoàn, chưa chọn thì chưa bấm được", () => {
    const html = form()
    for (const text of ["Bia", "Gin Tonic", "còn 3", "Đã pha hoặc đã mở thì khách vẫn trả", "Tiền mặt", "Chuyển khoản"])
      expect(html).toContain(text)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[^<]*Hoàn tiền/)
  })

  it("bill ghi nợ nói giảm nợ, không nói trả tiền", () => {
    const html = form({ methods: ["DEBT_CANCEL"] })
    expect(html).toContain("Giảm khoản nợ")
    expect(html).not.toContain("Xoá khoản nợ")
  })

  it("không còn món nào thì nói thẳng", () => {
    expect(form({ items: [] })).toContain("không còn món nào để hoàn")
  })
})

describe("Bill đã thu", () => {
  const bill: SettledBill = {
    billId: 1,
    billCode: "B261230-0001",
    visitId: 7,
    tableLabel: "A1",
    totalVnd: 550_000,
    method: "CASH",
    receivingAccount: null,
    paidAt: "2026-12-30T14:00:00.000Z",
    paidBy: "Hà",
    void: null,
  }
  const page = (patch: Partial<SettledBillsData>, features: Partial<PaymentFeatures> = { voidPaid: true }) =>
    render(<SettledBills />, [
      [paymentFeaturesKey, { ...PAYMENT_FEATURES_OFF, ...features }],
      [
        ["settled-bills", null],
        {
          businessDate: "2026-12-30",
          currentBusinessDate: "2026-12-30",
          canVoid: true,
          canRefund: true,
          items: [bill],
          ...patch,
        },
      ],
    ])

  it("nút Hoàn món chỉ hiện cho người hoàn được, trên bill còn tiền", () => {
    expect(page({})).toContain(">Hoàn món<")
    expect(page({ canRefund: false })).not.toContain(">Hoàn món<")
    // Máy chủ cũ không có trường này.
    expect(page({ canRefund: undefined })).not.toContain(">Hoàn món<")
    const all = page({ items: [{ ...bill, refunds: [refund], refundedVnd: 550_000 }] })
    expect(all).not.toContain(">Hoàn món<")
    expect(all).not.toContain(">Huỷ bill<")
  })

  it("bill đã hoàn một phần ghi lần hoàn và số còn lại", () => {
    const html = page({ items: [{ ...bill, refunds: [refund], refundedVnd: 165_000 }] })
    expect(html).toContain("Hoàn 3 Bia (Chai), 165.000đ")
    expect(html).toContain("Còn 385.000đ")
  })

  it("quán không bật Huỷ bill đã thu thì chỉ có Hoàn món", () => {
    const html = page({}, { voidPaid: false })
    expect(html).toContain(">Hoàn món<")
    expect(html).not.toContain(">Huỷ bill<")
  })

  it("mục Bill đã thu mở được ở quán bật leader dù chưa bật Huỷ bill đã thu", () => {
    const can = (permission: string) => permission === "payment.void"
    expect(availableTools(PAYMENT_FEATURES_OFF, can, true).map((tool) => tool.key)).toEqual(["bills"])
    expect(availableTools(PAYMENT_FEATURES_OFF, can, false)).toEqual([])
    expect(availableTools(PAYMENT_FEATURES_OFF, (permission) => permission === "payment.collect", true)).toEqual([])
  })

  it("lần thu chung đã hoàn món thì ghi phần còn lại", () => {
    const group: BillGroup = {
      id: 3,
      businessDate: "2026-12-30",
      method: "CASH",
      receivingAccount: null,
      totalVnd: 550_000,
      refundedVnd: 165_000,
      tenderedVnd: null,
      changeVnd: 0,
      overpaidVnd: 0,
      collectedBy: "Hà",
      collectedAt: "2026-12-30T14:00:00.000Z",
      bills: [],
      void: null,
    }
    const html = render(<GroupReceipt group={group} />)
    expect(html).toContain("Đã hoàn món")
    expect(html).toContain("385.000đ")
    expect(render(<GroupReceipt group={{ ...group, refundedVnd: 0 }} />)).not.toContain("Đã hoàn món")
  })
})

describe("nơi khác thấy lần hoàn", () => {
  it("lịch sử bill của bàn", () => {
    const paid = {
      billCode: "B261230-0001",
      code: "A1",
      paidAt: "21:00",
      paidBy: "Hà",
      refunds: [refund],
    } as unknown as PayBill
    expect(render(<BillFacts bill={paid} bills={[paid]} />)).toContain("Hoàn 3 Bia (Chai), 165.000đ, tiền mặt")
  })

  const returnForm = (error: unknown, onRefund?: (billIds: number[]) => void) =>
    render(
      <ReturnForm
        line={{
          lineNo: 1,
          lineVersion: 1,
          netQuantity: 2,
          itemName: "Bia",
          variantDisplayName: "Chai",
          preparationStatus: "SUBMITTED",
        }}
        access={{ canDecide: true, mayUseVenueFault: true }}
        submitting={false}
        error={error}
        onCancel={() => undefined}
        onSubmit={() => undefined}
        onRefund={onRefund}
      />,
    )
  const billed = new ApiError(409, "ORDER_LINE_BILLED", "Bill đã thu. Nhờ quản lý hoàn tiền món này.", { billIds: [1] })

  it("trả món đã thu: phục vụ được chỉ sang quản lý, quản lý có nút mở luôn hộp hoàn tiền", () => {
    expect(returnForm(billed)).toContain("Nhờ quản lý hoàn tiền")
    expect(returnForm(billed)).not.toContain("Mở hoàn tiền")
    expect(returnForm(billed, () => undefined)).toContain("Mở hoàn tiền")
    const other = new ApiError(409, "VERSION_CONFLICT", "Đơn vừa đổi.")
    expect(returnForm(other, () => undefined)).not.toContain("Mở hoàn tiền")
  })
})
