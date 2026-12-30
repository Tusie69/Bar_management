import { beforeEach, describe, expect, it, vi } from "vitest"

const http = vi.hoisted(() => ({
  fetchSessionBills: vi.fn(),
  fetchBillPreview: vi.fn(),
  closeBill: vi.fn(),
  capturePayment: vi.fn(),
  recalculateBill: vi.fn(),
  fetchOutstandingBills: vi.fn(),
}))
vi.mock("./bills-http-client", async (load) => ({ ...(await load<object>()), ...http }))

import { httpPaymentApi } from "./http-payment"

const place = {
  venueName: "MID9",
  venueAddress: "Số 1 Đường Thử",
  sessionCode: "S-0007",
  code: "A1",
  label: null,
  tableCodes: ["A1"],
  groupSymbol: null,
  guests: 2,
  waiterName: "Minh",
  openedAt: "2026-12-22T16:10:00.000Z",
  roundCount: 1,
}
const money = {
  subtotalVnd: 100_000,
  vatRateBasisPoints: 800,
  vatVnd: 8_000,
  preRoundTotalVnd: 108_000,
  roundingAdjustmentVnd: 0,
  totalVnd: 108_000,
}
const bill = (patch: object = {}) => ({
  ...place,
  ...money,
  id: 5,
  billCode: "B1",
  visitId: 7,
  status: "AWAITING_PAYMENT",
  lines: [],
  closedBy: { userId: 1, displayName: "Thu ngân" },
  closedAt: "2026-12-22T17:00:00.000Z",
  paidAt: null,
  paidBy: null,
  qr: null,
  needsRecalculation: false,
  version: 1,
  ...patch,
})
const session = (patch: object = {}) => ({
  ...place,
  visitId: 7,
  status: "AWAITING_PAYMENT",
  unbilledLineCount: 0,
  unbilledLines: [],
  bills: [bill()],
  version: 1,
  ...patch,
})

beforeEach(() => Object.values(http).forEach((mock) => mock.mockReset()))

describe("bill thật trên màn Thu ngân", () => {
  it("mang tên quán và mức VAT của chính bill, giữ nguyên qr trống", async () => {
    http.fetchSessionBills.mockResolvedValue(session())
    const [first] = (await httpPaymentApi.getSessionBills("7")).bills
    expect(first).toMatchObject({
      venueName: "MID9",
      venueAddress: "Số 1 Đường Thử",
      vatLabel: "VAT 8%",
      vatVnd: 8_000,
      dueVnd: 108_000,
      qr: null,
    })
  })

  it("bill đang gộp thì không đưa mã QR riêng cho khách; rã nhóm thì có lại", async () => {
    const qr = { payload: "000201", isDemo: false }
    const merge = {
      id: 3,
      payerVisitId: 6,
      payerTableLabel: "B6",
      mergedAt: "2027-01-08T14:35:00.000Z",
      mergedBy: "Lan",
    }
    const qrOf = async (patch: object) => {
      http.fetchSessionBills.mockResolvedValue(session({ bills: [bill({ qr, backupQr: qr, ...patch })] }))
      const [first] = (await httpPaymentApi.getSessionBills("7")).bills
      return [first!.qr, first!.backupQr]
    }
    expect(await qrOf({ merge: { ...merge, status: "OPEN" } })).toEqual([null, null])
    expect(await qrOf({ merge: null })).toEqual([qr, qr])
  })

  it("dòng bill ghi tên món, biến thể chỉ là chi tiết kèm theo", async () => {
    const line = { orderRound: 1, itemName: "Gin Tonic", variantDisplayName: "Ly", unitCode: "GLASS", quantity: 1 }
    const amount = { unitPriceVnd: 100_000, amountVnd: 100_000, state: "SERVED", note: null }
    http.fetchSessionBills.mockResolvedValue(session({ bills: [bill({ lines: [{ ...line, ...amount }] })] }))
    const [first] = (await httpPaymentApi.getSessionBills("7")).bills
    expect(first!.lines[0]).toMatchObject({ name: "Gin Tonic", unit: "Ly" })
  })

  it("bản xem trước cũng mang tên quán và mức VAT", async () => {
    http.fetchBillPreview.mockResolvedValue({
      ...place,
      ...money,
      vatRateBasisPoints: 850,
      visitId: 7,
      lines: [],
      version: 1,
    })
    expect(await httpPaymentApi.previewBill("7")).toMatchObject({
      venueName: "MID9",
      venueAddress: "Số 1 Đường Thử",
      vatLabel: "VAT 8,5%",
    })
  })

  it("xuất bill gửi kèm tổng người bấm vừa thấy", async () => {
    http.closeBill.mockResolvedValue(bill())
    await httpPaymentApi.issueInvoice("7", 1, "khoa-xuat-1", 108_000)
    expect(http.closeBill).toHaveBeenCalledWith({
      visitId: 7,
      idempotencyKey: "khoa-xuat-1",
      expectedTotalVnd: 108_000,
    })
  })

  it("báo bill cần tính lại và tính lại đúng bill đang mở", async () => {
    http.fetchSessionBills.mockResolvedValue(session({ bills: [bill({ needsRecalculation: true })] }))
    expect((await httpPaymentApi.getSessionBills("7")).bills[0]).toMatchObject({
      billId: 5,
      needsRecalculation: true,
    })

    http.recalculateBill.mockResolvedValue({ bill: bill({ id: 6, billCode: "B2" }), replacedBill: {} })
    expect((await httpPaymentApi.recalculateBill!(5, "khoa-tinh-1"))?.billCode).toBe("B2")
    expect(http.recalculateBill).toHaveBeenCalledWith(5, "khoa-tinh-1")

    http.recalculateBill.mockResolvedValue({ bill: null, replacedBill: {} })
    expect(await httpPaymentApi.recalculateBill!(5, "khoa-tinh-2")).toBeNull()
  })

  it("lượt đã đóng mà còn nợ thì cho thu bù, và biên nhận nói rõ là thu bù", async () => {
    http.fetchSessionBills.mockResolvedValue(session({ status: "CLOSED_UNPAID" }))
    const view = await httpPaymentApi.getSessionBills("7")
    expect(view.lateCollection).toBe(true)
    expect(view.bills[0]).toMatchObject({ status: "CLOSED_UNPAID", lateCollection: true })

    http.capturePayment.mockResolvedValue({
      bill: bill({ status: "PAID", paidAt: "2026-12-23T01:00:00.000Z" }),
      payment: {
        status: "CAPTURED",
        amountVnd: 108_000,
        tenderedAmountVnd: 110_000,
        changeAmountVnd: 2_000,
        collectedBy: { userId: 1, displayName: "Hà" },
        confirmedBy: null,
        confirmedAt: null,
      },
      settlement: null,
    })
    expect(await httpPaymentApi.confirmCash("7", 110_000, 1, "khoa-thu-1", "B1")).toMatchObject({
      lateCollection: true,
      venueName: "MID9",
      changeVnd: 2_000,
    })
  })

  it("liệt kê khoản chưa thu của lượt đã đóng kèm tổng số", async () => {
    http.fetchOutstandingBills.mockResolvedValue({
      totalCount: 120,
      items: [
        {
          ...place,
          ...money,
          visitId: 7,
          billCode: null,
          status: "SERVING",
          itemCount: 1,
          unpaidBillCount: 0,
          dueTotalVnd: 108_000,
          startedAt: place.openedAt,
          closedAt: null,
          version: 1,
          businessDate: "2026-12-22",
          endedAt: "2026-12-22T22:00:00.000Z",
        },
      ],
    })
    const list = await httpPaymentApi.listClosedUnpaid!()
    expect(list.totalCount).toBe(120)
    expect(list.items[0]).toMatchObject({
      visitId: "7",
      code: "A1",
      status: "CLOSED_UNPAID",
      dueVnd: 108_000,
      businessDate: "2026-12-22",
      closedAt: "05:00",
    })

    const { items } = await http.fetchOutstandingBills()
    http.fetchOutstandingBills.mockResolvedValue({
      totalCount: 1,
      items: [{ ...items[0], status: "AWAITING_PAYMENT", endedAt: null }],
    })
    const [stillSeated] = (await httpPaymentApi.listClosedUnpaid!()).items
    expect(stillSeated).toMatchObject({ visitId: "7", status: "AWAITING_PAYMENT", dueVnd: 108_000 })
    expect(stillSeated!.closedAt).toBeUndefined()
  })
})
