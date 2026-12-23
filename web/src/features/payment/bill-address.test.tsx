// @vitest-environment node
/** 403 — địa chỉ quán trên mọi mẫu tạm tính và hoá đơn: có thì hiện dưới tên quán, trống thì không có dòng nào. */
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { PayBill, PreviewBill } from "@/services/payment"
import { WaiterInvoiceView, WaiterPreviewView } from "@/features/waiter/waiter-invoice-views"
import { ProvisionalPreviewView } from "./bill-pane"
import { previewToPayBill } from "./payment-page"

const ADDRESS = "Số 1 Đường Thử, Phường Mẫu"
const preview = (venueAddress?: string): PreviewBill =>
  ({
    venueName: "MID9",
    venueAddress,
    visitId: "1",
    sessionCode: "S-0001",
    code: "A1",
    tables: ["A1"],
    lines: [],
    subtotalVnd: 100_000,
    vatVnd: 8_000,
    preRoundVnd: 108_000,
    roundingVnd: 0,
    dueVnd: 108_000,
    vatLabel: "VAT 8%",
    version: 1,
  }) as unknown as PreviewBill
const bill = (venueAddress?: string): PayBill => ({
  ...previewToPayBill(preview(venueAddress), "AWAITING_PAYMENT"),
  billCode: "B1",
  billStatus: "UNPAID",
})
const noop = () => undefined

const cashierSheet = (isProvisional: boolean) => (address: string | undefined, viewMode: "screen" | "print") =>
  renderToStaticMarkup(
    createElement(ProvisionalPreviewView, {
      bill: bill(address),
      isProvisional,
      canCollect: true,
      isWaiter: false,
      busy: false,
      viewMode,
      onCollect: noop,
      onRequestPayment: noop,
      onSimulatedPrint: noop,
    }),
  )

const sheets: [string, (address: string | undefined, viewMode: "screen" | "print") => string][] = [
  ["hoá đơn của Thu ngân", cashierSheet(false)],
  ["tạm tính của Thu ngân", cashierSheet(true)],
  [
    "tạm tính của Phục vụ",
    (address, viewMode) =>
      renderToStaticMarkup(
        createElement(WaiterPreviewView, {
          preview: preview(address),
          sessionStatus: "SERVING",
          canIssue: true,
          busy: false,
          viewMode,
          onIssueInvoice: noop,
          onSimulatedPrint: noop,
        }),
      ),
  ],
  [
    "hoá đơn của Phục vụ",
    (address, viewMode) =>
      renderToStaticMarkup(
        createElement(WaiterInvoiceView, {
          bill: bill(address),
          viewMode,
          busy: false,
          onSimulatedPrint: noop,
        } as never),
      ),
  ],
]

describe.each(sheets)("%s", (_name, html) => {
  it.each(["screen", "print"] as const)("mẫu %s", (viewMode) => {
    expect(html(ADDRESS, viewMode)).toContain(ADDRESS)
    expect(html(undefined, viewMode)).toContain("MID9")
    expect(html(undefined, viewMode)).not.toContain("bill-address")
    expect(html("", viewMode)).toBe(html(undefined, viewMode))
  })
})
