import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router"
import { describe, expect, it } from "vitest"
import type { PayBillSummary } from "@/services/payment"
import { PaymentFloorMap } from "../payment/payment-floor-map"
import { PaymentNotificationBell } from "../payment/payment-notifications"
import { partitionOpenSessions, PaymentFlowWorkspace } from "../payment/payment-page"
import { billRequestLine, billRequestNotifications, freshRequests } from "./bill-request-alert"

const at = (minute: number) => `2026-12-26T14:${String(minute).padStart(2, "0")}:00.000Z`
const session = (visitId: string, patch: Partial<PayBillSummary> = {}): PayBillSummary => ({
  visitId,
  billCode: `B${visitId}`,
  sessionCode: `S-${visitId}`,
  code: `A${visitId}`,
  tables: [`A${visitId}`],
  status: "SERVING",
  openedAt: "20:00",
  waiterName: "Minh",
  guests: 2,
  dueVnd: 620_000,
  version: 1,
  ...patch,
})
const asks = (visitId: string, minute: number, byName = "Lan") =>
  session(visitId, { billRequest: { requestedAt: at(minute), byName } })

const list = (sessions: PayBillSummary[]) => {
  const client = new QueryClient()
  client.setQueryData(["payment-open"], sessions)
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client },
      createElement(
        MemoryRouter,
        { initialEntries: ["/payment"] },
        createElement(PaymentFlowWorkspace, { accessOverride: { role: "CASHIER", canCollect: true } }),
      ),
    ),
  )
}

describe("Thu ngân thấy bàn báo tính tiền", () => {
  it("Cần thu: bàn báo lâu nhất trước, rồi bàn đã xuất hóa đơn", () => {
    const { pending, serving } = partitionOpenSessions([
      session("1"),
      session("2", { status: "AWAITING_PAYMENT" }),
      asks("3", 45),
      { ...asks("4", 40), status: "AWAITING_PAYMENT" as const },
    ])
    expect(pending.map((s) => s.visitId)).toEqual(["4", "3", "2"])
    expect(serving.map((s) => s.visitId)).toEqual(["1"])
  })

  it("dòng chữ ghi người, giờ và đã chờ bao lâu", () => {
    const request = { requestedAt: at(40), byName: "Lan" }
    expect(billRequestLine(request, new Date(at(43)))).toBe("Lan báo tính tiền 21:40 · 3 phút")
    // Đồng hồ máy chậm hơn máy chủ vài giây: không hiện số âm.
    expect(billRequestLine(request, new Date(at(39)))).toBe("Lan báo tính tiền 21:40 · vừa xong")
  })

  it("bàn chỉ báo thì không ghi 'Đã đưa hóa đơn'", () => {
    const html = list([asks("1", 40)])
    expect(html).toContain("Lan báo tính tiền 21:40")
    expect(html).not.toContain("Đã đưa hóa đơn")
    expect(list([session("1", { requestedAt: "21:38" })])).toContain("Đã đưa hóa đơn")
  })

  it("lần tải đầu có ba báo thì không kêu; báo thứ tư kêu; bỏ rồi báo lại kêu lại", () => {
    const first = freshRequests(null, [asks("1", 40), asks("2", 41), asks("3", 42)])
    expect(first.fresh).toEqual([])
    const second = freshRequests(first.seen, [asks("1", 40), asks("2", 41), asks("3", 42), asks("4", 43)])
    expect(second.fresh).toHaveLength(1)
    expect(freshRequests(second.seen, [asks("4", 43)]).fresh).toEqual([])
    const withdrawn = freshRequests(second.seen, [session("1")])
    expect(freshRequests(withdrawn.seen, [asks("1", 50)]).fresh).toHaveLength(1)
    // Lần tải đầu chưa có báo nào vẫn là đã tải.
    expect(freshRequests(freshRequests(null, []).seen, [asks("1", 40)]).fresh).toHaveLength(1)
  })

  it("chuông có chấm đỏ, dòng báo và chỗ tắt tiếng", () => {
    const notifications = billRequestNotifications([asks("2", 41), asks("1", 40, "Hà"), session("3")])
    expect(notifications.map((n) => [n.title, n.text, n.time, n.visitId])).toEqual([
      ["A1 muốn tính tiền", "Hà báo", "21:40", "1"],
      ["A2 muốn tính tiền", "Lan báo", "21:41", "2"],
    ])
    const html = renderToStaticMarkup(
      <PaymentNotificationBell
        notifications={notifications}
        unread
        defaultOpen
        sound={{ enabled: true, setEnabled: () => {} }}
        onOpen={() => {}}
      />,
    )
    expect(html).toContain("pay-ntf-unread-dot")
    expect(html).toContain("Kêu khi có bàn báo tính tiền")
  })

  it("ô bàn báo có màu riêng và đọc được bằng trình đọc màn hình", () => {
    const html = renderToStaticMarkup(
      <PaymentFloorMap
        sessions={[asks("1", 40)]}
        selectedId={null}
        onSelectSession={() => {}}
        onClearSelection={() => {}}
      />,
    )
    expect(html).toContain("pay-ft-ask")
    expect(html).toContain("A1, đã báo tính tiền")
  })
})
