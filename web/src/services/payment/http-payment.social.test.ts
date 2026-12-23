import { beforeEach, describe, expect, it, vi } from "vitest"

const fetchOpenBills = vi.hoisted(() => vi.fn())
vi.mock("./bills-http-client", async (load) => ({ ...(await load<object>()), fetchOpenBills }))

import { buildSuccessFeedbackText } from "@/features/payment/payment-page"
import type { Receipt, SessionBills } from "./contracts"
import { httpPaymentApi } from "./http-payment"

const item = (patch: object) => ({
  visitId: 7,
  sessionCode: "S-0007",
  code: "SOCIAL",
  label: "Nam",
  tableCodes: ["SOCIAL"],
  groupSymbol: null,
  status: "SERVING",
  startedAt: "2026-12-22T16:10:00.000Z",
  itemCount: 1,
  ...patch,
})

beforeEach(() => fetchOpenBills.mockReset())

describe("Thu ngân với nhóm khu Social", () => {
  it("phiên hiện tên nhóm và không giữ bàn nào; khách ngồi bàn giữ nguyên", async () => {
    const items = [item({}), item({ visitId: 8, code: "A1", label: null, tableCodes: ["A1"] })]
    fetchOpenBills.mockResolvedValue({ bills: items, items, sessions: items })
    const [social, table] = await httpPaymentApi.listOpen()
    expect(social).toMatchObject({ code: "Social · Nam", tables: [], social: true })
    expect(table).toMatchObject({ code: "A1", tables: ["A1"] })
    expect(table).not.toHaveProperty("social")
  })

  it("thu xong nói tên nhóm, không nói bàn về Trống", () => {
    const session = {
      status: "PAID",
      unbilledLineCount: 0,
      bills: [{ status: "PAID" }],
    } as unknown as SessionBills
    const receipt = { billCode: "B1", sessionCode: "S-0007", code: "Social · Nam", tables: [], social: true }
    expect(buildSuccessFeedbackText(receipt as unknown as Receipt, session)).toBe(
      "Đã ghi nhận thanh toán. Social · Nam đã trả xong.",
    )
  })
})
