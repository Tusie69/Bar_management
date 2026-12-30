/** Dự án chưa có jsdom: phần quyết định nằm ở hàm thuần, phần nhìn thấy kiểm trên HTML đã render. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { CancellationQueueEntry, StaffNotification } from "@/features/waiter-menu/waiter-order-api"
import { groupCancellationEntries } from "@/features/orders/cancellation-grouping"
import { PendingDecisionCard } from "@/features/waiter/waiter-notifications"
import { ApiError } from "@/services"
import { approvePendingOrder, assignTable, fetchMyService, fetchPendingOrders } from "./pending-order-api"
import { PendingOrderReview, WaitingOrderCard } from "./pending-order-card"
import { pendingOrder } from "./pending-order-test-data"
import { ReturnForm } from "./return-dialog"
import { needsMismatchConfirm, returnDraftBlocker, returnKindsFor } from "./return-kind"
import { ReturnRequestCard } from "./return-requests"
import { TableAssigneeView } from "./table-assignee"

const NOW = new Date("2027-01-04T14:43:10.000Z")
const html = (node: ReactNode) =>
  renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>)
const noop = () => {}

describe("thẻ đơn chờ", () => {
  const review = (order = pendingOrder()) =>
    html(<PendingOrderReview order={order} now={NOW} busy={false} error={null} onApprove={noop} onCancel={noop} />)

  it("leader thấy bàn, người gọi, chờ bao lâu, món, ghi chú, nút Duyệt và Huỷ đơn", () => {
    const order = pendingOrder({ tableCodes: ["A1", "A2"] })
    order.lines[0]!.note = "ít đá"
    const markup = review(order)
    for (const text of ["A1 + A2", "Hoa", "3 phút", "Bia", "ít đá", "Khoai", "Huỷ đơn"]) expect(markup).toContain(text)
    expect(markup).toMatch(/Duyệt · 180\.000/)
  })

  it("giá đổi và món hết hiện ngay trên dòng món", () => {
    const markup = review(
      pendingOrder({
        warnings: {
          variants: [
            { variantId: 102, itemName: "Khoai", variantDisplayName: "Ly", reason: "TEMPORARILY_UNAVAILABLE" },
          ],
          changes: [
            {
              variantId: 101,
              itemName: "Bia",
              variantDisplayName: "Ly",
              submittedPriceId: 1,
              submittedPriceVersion: 1,
              currentPriceId: 5,
              currentPriceVersion: 2,
              currentAmountVnd: 60_000,
            },
          ],
        },
      }),
    )
    expect(markup).toMatch(/Giá vừa đổi: 50\.000[^<]*→ 60\.000/)
    expect(markup).toContain("Món vừa hết")
    expect(markup).toContain("Khoai vừa hết. Bỏ món này rồi duyệt.")
  })

  it("người gọi thấy đang chờ bao lâu và rút lại được; người khác chỉ xem", () => {
    const mine = html(
      <WaitingOrderCard
        order={pendingOrder({ canDecide: false, canWithdraw: true })}
        now={NOW}
        busy={false}
        error={null}
        onWithdraw={noop}
      />,
    )
    expect(mine).toContain("Chờ leader · 3 phút")
    expect(mine).toContain("Rút lại")
    const other = html(
      <WaitingOrderCard
        order={pendingOrder({ canDecide: false })}
        now={NOW}
        busy={false}
        error={null}
        onWithdraw={noop}
      />,
    )
    expect(other).not.toContain("Rút lại")
    expect(other).not.toContain("Duyệt")
  })
})

describe("trả đồ", () => {
  const beer = {
    lineNo: 1,
    lineVersion: 1,
    netQuantity: 2,
    itemName: "Bia",
    variantDisplayName: "Ly",
    preparationStatus: "SUBMITTED" as const,
    unitCode: "GLASS",
  }
  const form = (access: { canDecide: boolean; mayUseVenueFault: boolean }, line = beer) =>
    html(<ReturnForm line={line} access={access} submitting={false} error={null} onCancel={noop} onSubmit={noop} />)

  it("leader chọn món ra sao, bằng câu nói rõ khách trả tiền hay không", () => {
    const markup = form({ canDecide: true, mayUseVenueFault: false })
    expect(markup).toContain("Chưa pha")
    expect(markup).toContain("Đã pha hoặc đã mở")
    expect(markup).toContain("Khách vẫn trả tiền")
    expect(markup).not.toContain("Lỗi của quán")
    expect(markup).not.toContain("Chai còn nguyên")
  })

  it("chai mới có Chai còn nguyên; chỉ quản lý có Lỗi của quán", () => {
    expect(returnKindsFor(["BOTTLE"], false)).toEqual(["NOT_MADE", "UNOPENED", "MADE"])
    expect(returnKindsFor(["BOTTLE", "GLASS"], true)).toEqual(["NOT_MADE", "MADE", "VENUE_FAULT"])
  })

  it("phục vụ chỉ xin trả, không thấy chỗ chọn", () => {
    const markup = form({ canDecide: false, mayUseVenueFault: false })
    expect(markup).toContain("Gửi leader")
    expect(markup).toContain("vẫn tính tiền")
    expect(markup).not.toContain("Chưa pha")
  })

  it("quầy đã nhận mà chọn Chưa pha thì phải xác nhận thêm một lần", () => {
    expect(needsMismatchConfirm("NOT_MADE", ["SUBMITTED", null])).toBe(false)
    expect(needsMismatchConfirm("NOT_MADE", ["SUBMITTED", "ACCEPTED"])).toBe(true)
    expect(needsMismatchConfirm("MADE", ["READY"])).toBe(false)
    const draft = { reason: "khách đổi ý", returnKind: "NOT_MADE" as const, confirmMismatch: false }
    expect(returnDraftBlocker(draft, { canDecide: true, mismatch: true })).toBe(true)
    expect(returnDraftBlocker({ ...draft, confirmMismatch: true }, { canDecide: true, mismatch: true })).toBe(false)
    expect(returnDraftBlocker({ ...draft, returnKind: undefined }, { canDecide: true, mismatch: false })).toBe(true)
    expect(returnDraftBlocker({ ...draft, returnKind: undefined }, { canDecide: false, mismatch: false })).toBe(false)
    expect(returnDraftBlocker({ ...draft, reason: " " }, { canDecide: false, mismatch: false })).toBe(true)
  })

  const entry: CancellationQueueEntry = {
    cancellationId: 5,
    groupId: null,
    status: "PENDING",
    policy: "STANDARD",
    version: 1,
    visitId: 42,
    tableCodes: ["A1"],
    orderId: 3,
    visitSequence: 2,
    lineNo: 1,
    itemName: "Bia",
    variantDisplayName: "Ly",
    station: "BAR",
    ticketStatusAtRequest: "PREPARING",
    quantity: 1,
    unitPriceVnd: 50_000,
    amountVnd: 50_000,
    reason: "khách đổi ý",
    requestedByUserId: 9,
    requestedByDisplayName: "Hoa",
    requestedAt: "2027-01-04T14:40:00.000Z",
    decidedByUserId: null,
    decidedByDisplayName: null,
    decidedAt: null,
    decisionNote: null,
    unitCode: "GLASS",
    returnKind: null,
    canDecide: true,
    mayUseVenueFault: false,
  }
  const card = (patch: Partial<CancellationQueueEntry> = {}) =>
    html(
      <ReturnRequestCard
        item={groupCancellationEntries([{ ...entry, ...patch }])[0]!}
        busy={false}
        error={null}
        onDecide={noop}
      />,
    )

  it("yêu cầu xin trả: thấy bàn, món, lý do, người xin và chỗ chọn", () => {
    const markup = card()
    for (const text of ["A1", "Bia", "khách đổi ý", "Hoa", "Chưa pha", "Không nhận trả"]) expect(markup).toContain(text)
  })

  it("bill đã thu thì chỉ còn từ chối; không phải khu mình thì chỉ xem", () => {
    expect(card({ blockedReason: "PAID" })).not.toContain("Chưa pha")
    expect(card({ blockedReason: "PAID" })).toContain("Không nhận trả")
    expect(card({ canDecide: false })).not.toContain("Không nhận trả")
  })
})

describe("người phụ trách bàn", () => {
  const people = [
    { membershipId: 1, displayName: "Hoa" },
    { membershipId: 2, displayName: "Lan" },
  ]
  const view = (assignee: { membershipId: number; name: string } | null, assignable: boolean, me = 1) =>
    html(
      <TableAssigneeView
        assignee={assignee}
        me={me}
        people={assignable ? people : null}
        busy={false}
        onAssign={noop}
      />,
    )

  it("phục vụ thấy bàn của mình; leader có chỗ chọn người", () => {
    expect(view({ membershipId: 1, name: "Hoa" }, false)).toContain("Bàn của bạn")
    expect(view({ membershipId: 2, name: "Lan" }, false)).toContain("Phụ trách: Lan")
    expect(view(null, false)).toBe("")
    const picker = view(null, true)
    expect(picker).toContain("Chưa giao ai")
    expect(picker).toContain("Lan")
  })
})

describe("tin leader đã xử lý đơn", () => {
  const notice = (patch: Partial<StaffNotification>): StaffNotification => ({
    notificationId: 1,
    kind: "PENDING_ORDER_DECIDED",
    visitId: 42,
    orderId: 3,
    cancellationGroupId: null,
    cancellationId: null,
    decision: "APPROVED",
    lineCount: 2,
    quantity: 3,
    wasteQuantity: 0,
    amountVnd: 180_000,
    reason: null,
    decisionNote: null,
    decidedByUserId: 1,
    decidedByDisplayName: "Lan",
    decidedAt: "2027-01-04T14:43:00.000Z",
    tableCodes: ["A1"],
    visitSequence: 1,
    createdAt: "2027-01-04T14:43:00.000Z",
    acknowledgedAt: null,
    pendingOrderId: 7,
    items: [
      { itemName: "Bia", variantDisplayName: "Ly", quantity: 2, approvedQuantity: 1, dropReason: "Khách đổi ý" },
      { itemName: "Khoai", variantDisplayName: "Phần", quantity: 1, approvedQuantity: 1, dropReason: null },
    ],
    ...patch,
  })
  const card = (patch: Partial<StaffNotification>) =>
    html(<PendingDecisionCard notification={notice(patch)} busy={false} onOpen={noop} onAcknowledge={noop} />)

  it("duyệt đủ, duyệt bớt, huỷ và tự huỷ đọc ra bốn câu khác nhau", () => {
    expect(card({})).toContain("Leader đã duyệt đơn · A1")
    const partial = card({ decision: "APPROVED_PARTIAL" })
    expect(partial).toContain("Leader duyệt bớt món · A1")
    expect(partial).toContain("Bia (Ly): 2 còn 1. Khách đổi ý")
    expect(partial).not.toContain("Khoai (")
    const cancelled = card({ decision: "CANCELLED", reason: "Gọi nhầm bàn", orderId: null })
    expect(cancelled).toContain("Leader huỷ đơn · A1")
    expect(cancelled).toContain("Gọi nhầm bàn")
    const expired = card({ decision: "EXPIRED", reason: "Bàn đã thu tiền", decidedByDisplayName: null, orderId: null })
    expect(expired).toContain("Đơn tự huỷ, chưa ai duyệt · A1")
  })
})

describe("bản web giả lập", () => {
  it("từ chối như luồng gửi đơn, không giả vờ thành công", async () => {
    for (const call of [
      () => fetchPendingOrders({ scope: "zone" }),
      () => approvePendingOrder(pendingOrder(), { lines: [] }, "khoa-12345"),
      () => fetchMyService(),
      () => assignTable(1, null),
    ]) {
      const error = await call().catch((cause: unknown) => cause)
      expect(error).toBeInstanceOf(ApiError)
      expect((error as ApiError).status).toBe(501)
    }
  })
})
