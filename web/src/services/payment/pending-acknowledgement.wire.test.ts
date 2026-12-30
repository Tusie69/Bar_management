import { beforeEach, expect, it, vi } from "vitest"

const post = vi.hoisted(() => vi.fn())
vi.mock("@/services", async (load) => ({ ...(await load<object>()), httpClient: { post } }))

import { ApiError } from "@/services/contracts"
import { capturePayment, closeBill, confirmPayment } from "./bills-http-client"
import { collectGroup, payByCard, payByCredit } from "./cashier-http"
import { setPendingOrdersAsker } from "./pending-acknowledgement"

const DETAILS = { tables: [{ visitId: 1, tableCodes: ["A1"], pendingOrders: [{ id: 1, itemCount: 1, items: [] }] }] }

beforeEach(() => {
  setPendingOrdersAsker(async () => true)
  post.mockReset().mockImplementation(async (_path: string, body: Record<string, unknown>) => {
    if (body.acknowledgePendingOrders !== true)
      throw new ApiError(409, "PENDING_ORDERS_WAITING", "Còn đơn chờ", DETAILS)
    return { bill: {}, group: {} }
  })
})

it.each([
  ["xuất bill", () => closeBill({ visitId: 1, idempotencyKey: "khoa-1" })],
  ["thu tiền", () => capturePayment({ billId: 1, method: "CASH", idempotencyKey: "khoa-2" })],
  [
    "xác nhận chuyển khoản",
    () => confirmPayment({ billId: 1, paymentId: 2, observedTransfer: true, idempotencyKey: "khoa-3" }),
  ],
  ["thu chung", () => collectGroup({ billIds: [1], expectedTotalVnd: 1, method: "CASH" }, "khoa-4")],
  ["ghi nợ", () => payByCredit({ billId: 1, referrerId: 2, customerName: "Khách", phoneNumber: "0" }, "khoa-5")],
  ["thẻ", () => payByCard({ billId: 1, cardReference: "123" }, "khoa-6")],
])("%s: đều hỏi về đơn chờ rồi gửi lại cùng mã", async (_name, run) => {
  await run()
  expect(post).toHaveBeenCalledTimes(2)
  const [first, second] = post.mock.calls.map(([, body]) => body as Record<string, unknown>)
  expect(second).toEqual({ ...first, acknowledgePendingOrders: true })
})
