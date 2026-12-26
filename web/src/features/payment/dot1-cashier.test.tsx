import { createElement, type ComponentProps } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { ApiError } from "@/services"
import type { PayBill, PreviewBill, Receipt, SessionBills } from "@/services/payment"
import { WaiterInvoiceView, WaiterPreviewView, WaiterSessionDetailView } from "@/features/waiter/waiter-invoice-views"
import { BillRoundsCard, DetailActionPane, ProvisionalPreviewView } from "./bill-pane"
import { MethodActionPane, QrActionPane, SuccessView } from "./pay-actions"
import { ClosedUnpaidSection, RecalculateBanner, buildSuccessFeedbackText } from "./payment-page"
import { submitPaymentConfirm, toPaymentError, type IdempotencySlot } from "./payment-submit"

const noop = () => undefined
const line = {
  orderRound: 1,
  name: "Gin",
  unit: "Ly",
  qty: 1,
  unitPriceVnd: 100_000,
  lineTotalVnd: 100_000,
  state: "SERVED" as const,
}
const bill = (patch: Partial<PayBill> = {}): PayBill => ({
  billCode: "B1",
  venueName: "MID9",
  visitId: "7",
  sessionCode: "S-0007",
  code: "A1",
  tables: ["A1"],
  status: "AWAITING_PAYMENT",
  billStatus: "UNPAID",
  lines: [line],
  subtotalVnd: 100_000,
  vatVnd: 8_000,
  preRoundVnd: 108_000,
  roundingVnd: 0,
  dueVnd: 108_000,
  vatLabel: "VAT 8%",
  version: 1,
  openedAt: "19:00",
  waiterName: "Minh",
  guests: 2,
  roundCount: 1,
  ...patch,
})
const preview: PreviewBill = {
  visitId: "7",
  venueName: "MID9",
  sessionCode: "S-0007",
  code: "A1",
  tables: ["A1"],
  lines: [line],
  subtotalVnd: 100_000,
  vatVnd: 8_000,
  preRoundVnd: 108_000,
  roundingVnd: 0,
  dueVnd: 108_000,
  vatLabel: "VAT 8%",
  version: 1,
}
const session = (patch: Partial<SessionBills> = {}): SessionBills => ({
  visitId: "7",
  sessionCode: "S-0007",
  code: "A1",
  tables: ["A1"],
  status: "SERVING",
  unbilledLineCount: 1,
  bills: [],
  version: 1,
  ...patch,
})
const receipt = (patch: Partial<Receipt> = {}): Receipt => ({
  billCode: "B1",
  venueName: "MID9",
  visitId: "7",
  sessionCode: "S-0007",
  code: "A1",
  tables: ["A1"],
  method: "CASH",
  manual: false,
  givenVnd: 108_000,
  changeVnd: 0,
  preRoundVnd: 108_000,
  dueVnd: 108_000,
  confirmedAt: "21:40",
  confirmedBy: "Hà",
  ...patch,
})

const waiterPreview = (viewMode: "screen" | "print", patch = {}) =>
  renderToStaticMarkup(
    createElement(WaiterPreviewView, {
      preview,
      sessionStatus: "SERVING",
      canIssue: true,
      busy: false,
      viewMode,
      onIssueInvoice: noop,
      onSimulatedPrint: noop,
      ...patch,
    }),
  )
const cashierBill = (viewMode: "screen" | "print", b = bill()) =>
  renderToStaticMarkup(
    createElement(ProvisionalPreviewView, {
      bill: b,
      isProvisional: false,
      canCollect: true,
      isWaiter: false,
      busy: false,
      viewMode,
      onCollect: noop,
      onRequestPayment: noop,
      onSimulatedPrint: noop,
    }),
  )
const waiterInvoice = (viewMode: "screen" | "print", b = bill()) =>
  renderToStaticMarkup(
    createElement(WaiterInvoiceView, {
      bill: b,
      viewMode,
      onSimulatedPrint: noop,
      onCopyRef: noop,
      onBackToDetail: noop,
    }),
  )
const detail = (b: PayBill, patch: Partial<ComponentProps<typeof DetailActionPane>> = {}) =>
  renderToStaticMarkup(
    createElement(DetailActionPane, {
      bill: b,
      canCollect: true,
      isWaiter: false,
      busy: false,
      onPreview: noop,
      onIssueInvoice: noop,
      onCollect: noop,
      onRequestPayment: noop,
      ...patch,
    }),
  )
/** Thẻ mở của nút có nhãn này. */
const buttonTag = (html: string, label: string) => {
  const start = html.lastIndexOf("<button", html.indexOf(label))
  return html.slice(start, html.indexOf(">", start))
}

describe("210/401: tạm tính của Phục vụ là tiền món, bill Thu ngân có VAT theo cấu hình", () => {
  it.each(["screen", "print"] as const)("tạm tính (%s) 100.000đ, không có dòng thuế", (mode) => {
    const html = waiterPreview(mode)
    expect(html).toContain("100.000đ")
    expect(html).not.toContain("108.000đ")
    expect(html).not.toContain("VAT")
    expect(html).not.toContain("Làm tròn")
  })

  it("chi tiết lượt của Phục vụ cũng chỉ có tiền món khi chưa xuất bill", () => {
    const html = renderToStaticMarkup(
      createElement(WaiterSessionDetailView, {
        sessionBills: session(),
        preview,
        busy: false,
        onPreview: noop,
        onIssueInvoice: noop,
        onOpenInvoice: noop,
      }),
    )
    expect(html).toContain("100.000đ")
    expect(html).not.toContain("108.000đ")
    expect(html).not.toContain("VAT")
  })

  it.each(["screen", "print"] as const)("bill cuối (%s) ghi VAT 8%% và 108.000đ", (mode) => {
    for (const html of [cashierBill(mode), waiterInvoice(mode)]) {
      expect(html).toContain("VAT 8%")
      expect(html).toContain("8.000đ")
      expect(html).toContain("108.000đ")
    }
  })

  it("không biết mức thuế thì chỉ ghi VAT, không đoán 10%", () => {
    const html = renderToStaticMarkup(createElement(BillRoundsCard, { bill: bill({ vatLabel: undefined }) }))
    expect(html).toContain("VAT")
    expect(html).not.toContain("10%")
  })

  it("vai không được xuất bill thì không thấy nút Xuất hóa đơn", () => {
    expect(waiterPreview("screen")).toContain("Xuất hóa đơn</button>")
    // 26/12/2026: chỗ của câu "Báo Thu ngân xuất hóa đơn…" nay là nút Báo tính tiền.
    const html = waiterPreview("screen", { issueAllowed: false, billRequest: "NÚT BÁO" })
    expect(html).not.toContain("Xuất hóa đơn</button>")
    expect(html).not.toContain("Báo Thu ngân xuất hóa đơn")
    expect(html).toContain("NÚT BÁO")
    expect(waiterPreview("screen", { billRequest: "NÚT BÁO" })).not.toContain("NÚT BÁO")
  })
})

describe("401: tên quán đúng ở màn hình, mẫu in và in lại", () => {
  it.each(["21GAM", "MID9", "Blank"])("%s", (venueName) => {
    for (const mode of ["screen", "print"] as const) {
      for (const html of [
        cashierBill(mode, bill({ venueName })),
        cashierBill(mode, bill({ venueName, billStatus: "PAID", status: "PAID" })),
        waiterInvoice(mode, bill({ venueName })),
        waiterPreview(mode, { preview: { ...preview, venueName } }),
      ]) {
        expect(html).toContain(`>${venueName}<`)
        if (venueName !== "21GAM") expect(html).not.toContain("21GAM")
        expect(html).not.toContain("chờ cung cấp")
        expect(html).not.toContain("Techcombank")
      }
    }
    const success = renderToStaticMarkup(
      createElement(SuccessView, { receipt: receipt({ venueName }), onToList: noop }),
    )
    expect(success).toContain(venueName)
  })

  it("quán chưa khai tài khoản: bill không in QR, chuyển khoản bị khoá kèm lý do", () => {
    for (const html of [cashierBill("screen", bill({ qr: null })), waiterInvoice("print", bill({ qr: null }))]) {
      expect(html).not.toContain("DEMO")
      expect(html).not.toContain("Quét để chuyển khoản")
    }
    const method = renderToStaticMarkup(
      createElement(MethodActionPane, { bill: bill({ qr: null }), lastMethod: null, onSelectMethod: noop }),
    )
    expect(method).toContain("Quán chưa khai tài khoản nhận tiền")
    expect(buttonTag(method, "Chuyển khoản QR")).toContain("disabled")
    expect(buttonTag(method, "Tiền mặt")).not.toContain("disabled")
    const qr = renderToStaticMarkup(
      createElement(QrActionPane, {
        bill: bill({ qr: null }),
        busy: false,
        error: null,
        onCheckTransfer: async () => ({ found: false }),
        onConfirmManual: noop,
        onToList: noop,
      }),
    )
    expect(qr).not.toContain("DEMO")
    expect(buttonTag(qr, "Xác nhận đã nhận tiền")).toContain("disabled")
  })
})

describe("404: món đổi trong lúc chốt", () => {
  it("bill cần tính lại thì khoá Thu tiền và có nút Tính lại", () => {
    expect(buttonTag(detail(bill()), "Thu tiền")).not.toContain("disabled")
    expect(buttonTag(detail(bill({ needsRecalculation: true })), "Thu tiền")).toContain("disabled")
    const banner = renderToStaticMarkup(
      createElement(RecalculateBanner, { billCode: "B1", busy: false, onRecalculate: noop }),
    )
    expect(banner).toContain("B1")
    expect(banner).toContain("Tính lại bill")
  })

  it("lỗi máy chủ được dịch đúng: đã thu, món đổi, bill không còn thu được", () => {
    expect(
      toPaymentError(
        new ApiError(409, "BILL_ALREADY_PAID", "Bill này đã được thu tiền.", {
          paidBy: "Hà",
          paidAt: "2026-12-22T14:43:00.000Z",
        }),
      ),
    ).toMatchObject({ kind: "dup", confirmedBy: "Hà", confirmedAt: "21:43" })
    for (const code of ["BILL_LINES_CHANGED", "BILL_NOT_PAYABLE"]) {
      expect(toPaymentError(new ApiError(409, code, "x")).kind).toBe("conflict")
    }
  })

  it("mất phản hồi (5xx): không rõ đã ghi chưa, nên lần bấm sau dùng lại đúng khoá cũ", async () => {
    const confirmCash = vi.fn().mockRejectedValue(new ApiError(502, "BAD_GATEWAY", "x"))
    const idempotencyKeyRef: { current: IdempotencySlot | null } = { current: null }
    const errors: unknown[] = []
    const submit = () =>
      submitPaymentConfirm({
        api: { confirmCash, confirmTransfer: vi.fn() },
        bill: bill(),
        canCollect: true,
        method: "CASH",
        givenVnd: 108_000,
        busy: false,
        inFlightRef: { current: false },
        idempotencyKeyRef,
        setBusy: noop,
        setPayError: (error) => errors.push(error),
        setReceipt: noop,
        invalidate: async () => undefined,
        onSuccess: noop,
      })
    await submit()
    await submit()
    expect(confirmCash.mock.calls[0][3]).toBe(confirmCash.mock.calls[1][3])
    expect(errors).toContainEqual(expect.objectContaining({ kind: "net" }))
  })
})

describe("403: thu bù lượt đã đóng", () => {
  const late = bill({ status: "CLOSED_UNPAID", lateCollection: true })

  it("cho thu khi máy chủ cho phép, vẫn khoá khi không", async () => {
    expect(buttonTag(detail(late), "Thu tiền")).not.toContain("disabled")
    const method = renderToStaticMarkup(
      createElement(MethodActionPane, { bill: late, lastMethod: null, onSelectMethod: noop }),
    )
    expect(buttonTag(method, "Tiền mặt")).not.toContain("disabled")
    const locked = renderToStaticMarkup(
      createElement(MethodActionPane, {
        bill: bill({ status: "CLOSED_UNPAID" }),
        lastMethod: null,
        onSelectMethod: noop,
      }),
    )
    expect(buttonTag(locked, "Tiền mặt")).toContain("disabled")
  })

  it("còn món chưa lên bill thì xuất bill bù được", () => {
    const html = detail(bill({ ...late, billCode: "", billStatus: undefined }), { unbilledLineCount: 1 })
    expect(html).toContain("Xuất hóa đơn")
  })

  it("thu bù xong không nói bàn vừa về Trống", () => {
    const paid = session({
      status: "PAID",
      unbilledLineCount: 0,
      bills: [bill({ billStatus: "PAID", status: "PAID" })],
    })
    const rc = receipt({ lateCollection: true })
    expect(buildSuccessFeedbackText(rc, paid)).toBe("Đã thu bù bill B1. Phiên S-0007 không còn nợ.")
    expect(buildSuccessFeedbackText(rc, session({ status: "CLOSED_UNPAID" }))).toBe(
      "Đã thu bù bill B1. Phiên S-0007 vẫn còn khoản chưa thu.",
    )
    for (const sessionRemainingOpen of [true, false]) {
      const html = renderToStaticMarkup(
        createElement(SuccessView, { receipt: rc, sessionRemainingOpen, onToList: noop, onBackToSession: noop }),
      )
      expect(html).not.toContain("Trống")
      expect(html).not.toContain("vẫn đang mở")
    }
  })

  it("danh sách khoản chưa thu nói rõ khi bị cắt bớt", () => {
    const item = {
      visitId: "7",
      billCode: "B1",
      sessionCode: "S-0007",
      code: "A1",
      tables: ["A1"],
      status: "CLOSED_UNPAID" as const,
      openedAt: "23:10",
      waiterName: "Minh",
      guests: 2,
      dueVnd: 216_000,
      version: 1,
      businessDate: "2026-12-22",
      closedAt: "05:00",
    }
    const html = renderToStaticMarkup(
      createElement(ClosedUnpaidSection, { list: { totalCount: 120, items: [item] }, onOpen: noop }),
    )
    expect(html).toContain("Ca trước và đã đóng, chưa thu")
    expect(html).toContain("đóng 05:00")
    expect(html).toContain("120")
    expect(html).toContain("216.000đ")
    expect(html).toContain("22/12")
    expect(html).toContain("Đang hiện 1 khoản mới nhất")

    const stillSeated = { ...item, status: "AWAITING_PAYMENT" as const, closedAt: undefined }
    const open = renderToStaticMarkup(
      createElement(ClosedUnpaidSection, { list: { totalCount: 1, items: [stillSeated] }, onOpen: noop }),
    )
    expect(open).toContain("còn giữ bàn")
    expect(open).not.toContain("undefined")
  })
})
