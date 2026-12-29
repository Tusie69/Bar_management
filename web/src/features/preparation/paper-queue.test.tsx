import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { PaperQueue } from "./paper-queue"
import type { PreparationTicket } from "./preparation-queue-data"

const ticket = (ticketId: number, status: PreparationTicket["status"], minute: number): PreparationTicket => ({
  ticketId,
  orderId: ticketId,
  visitId: ticketId,
  visitSequence: 1,
  station: "BAR",
  status,
  version: 1,
  submittedAt: `2027-01-05T14:${minute}:00.000Z`,
  acceptedAt: null,
  startedAt: null,
  readyAt: null,
  collectedAt: null,
  waitSeconds: 0,
  tableCodes: [`B${ticketId}`],
  orderedByDisplayName: "Nhân viên",
  guestFlags: { vip: false, birthday: false, designated: false },
  lines: [],
})
const render = (tickets: PreparationTicket[]) =>
  renderToString(
    createElement(PaperQueue, {
      station: "BAR",
      tickets,
      now: new Date("2027-01-05T14:40:00.000Z"),
      canTransition: true,
      canRetry: true,
      pendingId: null,
      onRetry: () => undefined,
      onTransition: () => undefined,
      onSettled: () => undefined,
    }),
  )

describe("màn dùng kèm phiếu giấy", () => {
  it("phiếu cũ nhất đứng đầu, dù đã bấm nhận ở màn thường hay chưa", () => {
    const html = render([ticket(3, "SUBMITTED", 30), ticket(1, "ACCEPTED", 10), ticket(2, "PREPARING", 20)])
    const order = [...html.matchAll(/data-ticket-id="(\d)"/g)].map((match) => match[1])
    expect(order).toEqual(["1", "2", "3"])
    expect(html.match(/>Xong</g)).toHaveLength(3)
  })

  it("phiếu đã xong gom thành một danh sách gọn, bấm khi khách đã nhận đồ", () => {
    const html = render([ticket(1, "READY", 10), ticket(2, "SUBMITTED", 20)]).replace(/<!-- -->/g, "")
    expect(html).toContain("Đã xong, chờ lấy (1)")
    expect(html.match(/data-paper-ticket/g)).toHaveLength(1)
    expect(html.match(/>Xong</g)).toHaveLength(1)
    expect(html.match(/>Đã bàn giao món</g)).toHaveLength(1)
  })

  it("hết phiếu phải làm thì nói rõ", () => {
    expect(render([ticket(1, "READY", 10)])).toContain("Chưa có phiếu đang chờ.")
  })
})
