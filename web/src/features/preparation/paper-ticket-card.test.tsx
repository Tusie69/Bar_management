import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { DoneState } from "./paper-mode"
import { PaperTicketCard } from "./paper-ticket-card"
import { PrintFailedStrip } from "./print-failed-strip"
import type { PreparationTicket } from "./preparation-queue-data"

const ticket: PreparationTicket = {
  ticketId: 5,
  orderId: 2,
  visitId: 3,
  visitSequence: 4,
  station: "BAR",
  status: "SUBMITTED",
  version: 1,
  submittedAt: "2027-01-05T14:34:00.000Z",
  acceptedAt: null,
  startedAt: null,
  readyAt: null,
  collectedAt: null,
  waitSeconds: 60,
  tableCodes: ["A1"],
  orderedByDisplayName: "Nhân viên",
  guestFlags: { vip: false, birthday: false, designated: false },
  printStatus: "PRINTED",
  lines: [
    {
      lineNo: 1,
      itemName: "Mojito",
      variantDisplayName: "Ly",
      menuItemVariantId: 1,
      unitCode: "GLASS",
      quantity: 1,
      cancelledQuantity: 1,
      originalQuantity: 2,
      doneQuantity: 0,
      progressVersion: 0,
      note: "ít đá",
      pendingCancellation: null,
    },
  ],
}
const text = (html: string) => html.replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " ")
const card = (
  extra: Partial<PreparationTicket> = {},
  props: { done?: DoneState; canTransition?: boolean; canRetry?: boolean } = {},
) =>
  renderToString(
    createElement(PaperTicketCard, {
      ticket: { ...ticket, ...extra },
      now: new Date("2027-01-05T14:35:00.000Z"),
      canTransition: true,
      canRetry: true,
      retrying: false,
      onDone: () => undefined,
      onUndo: () => undefined,
      onRetry: () => undefined,
      ...props,
    }),
  )

describe("thẻ phiếu khi dùng kèm giấy", () => {
  it("có đúng một nút Xong, cao ít nhất 64 px và rộng hết thẻ", () => {
    const html = card()
    expect(html.match(/>Xong</g)).toHaveLength(1)
    expect(html).toMatch(/<button[^>]*class="[^"]*min-h-16[^"]*w-full[^"]*"[^>]*>Xong</)
  })

  it("vẫn đủ bàn, món, số còn phải làm, phần đã huỷ và ghi chú, để làm được khi không có giấy", () => {
    const html = text(card())
    for (const part of ["A1", "1×", "Mojito", "Ly", "ít đá", "Đã hủy 1, chỉ làm 1"]) expect(html).toContain(part)
  })

  it("vừa bấm Xong thì cùng chỗ đó là Hoàn tác, cùng cỡ", () => {
    const html = card({}, { done: { status: "waiting", since: 0 } })
    expect(html).toMatch(/<button[^>]*class="[^"]*min-h-16[^"]*w-full[^"]*"[^>]*>.*Hoàn tác/)
    expect(text(html)).not.toMatch(/\sXong\s*$/)
  })

  it("đang gửi thì nút khoá; gửi hỏng thì nói rõ và cho bấm lại", () => {
    expect(card({}, { done: { status: "sending" } })).toMatch(/<button[^>]*disabled/)
    const failed = card({}, { done: { status: "failed", message: "Mất mạng" } })
    expect(text(failed)).toContain("Mất mạng")
    expect(failed).toMatch(/>Xong</)
  })

  it("giấy mất hoặc ướt: phiếu đã in vẫn có nút In lại nhỏ; đã có dải đỏ thì không lặp nút", () => {
    const reprint = /<button[^>]*aria-label="In lại phiếu A1"/
    expect(card()).toMatch(reprint)
    expect(card({ printStatus: "NOT_PRINTED" })).toMatch(reprint)
    expect(card({ printStatus: "FAILED" })).not.toMatch(reprint)
    expect(card({}, { canRetry: false })).not.toMatch(reprint)
    expect(card({}, { done: { status: "waiting", since: 0 } })).not.toMatch(reprint)
  })

  it("người chỉ được xem thì không có nút", () => {
    expect(card({}, { canTransition: false, canRetry: false })).not.toContain("<button")
  })
})

describe("phiếu in hỏng", () => {
  const strip = (printStatus: PreparationTicket["printStatus"], canRetry = true) =>
    renderToString(
      createElement(PrintFailedStrip, {
        ticket: { ...ticket, printStatus },
        canRetry,
        retrying: false,
        onRetry: () => undefined,
      }),
    )
  it("dải đỏ Chưa in được và nút In lại", () => {
    expect(text(strip("FAILED"))).toContain("Chưa in được")
    expect(strip("FAILED")).toMatch(/<button[^>]*min-h-11[^>]*>.*In lại/)
    expect(text(card({ printStatus: "FAILED" }))).toContain("Chưa in được")
  })
  it("không có quyền, hoặc máy in đang mất kết nối, thì chỉ có dải đỏ", () => {
    expect(text(strip("FAILED", false))).toContain("Chưa in được")
    expect(strip("FAILED", false)).not.toContain("<button")
  })
  it("in được, chưa in, hoặc máy chủ bản cũ thì không hiện gì", () => {
    for (const status of ["PRINTED", "NOT_PRINTED", undefined] as const) expect(strip(status)).toBe("")
  })
})
