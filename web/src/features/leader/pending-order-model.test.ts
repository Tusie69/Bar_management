import { describe, expect, it } from "vitest"
import { decideLine, oldestFirst, reviewPendingOrder, waitingLabel, zoneNames } from "./pending-order-model"
import { pendingOrder } from "./pending-order-test-data"

const AT = pendingOrder().submittedAt
const later = (minutes: number, seconds = 0) => new Date(Date.parse(AT) + (minutes * 60 + seconds) * 1000)

const beerChanged = {
  variantId: 101,
  itemName: "Bia",
  variantDisplayName: "Ly",
  submittedPriceId: 1,
  submittedPriceVersion: 1,
  currentPriceId: 5,
  currentPriceVersion: 2,
  currentAmountVnd: 60_000,
}

describe("đơn chờ leader", () => {
  it("nói đã chờ bao lâu; đồng hồ máy chạy chậm hơn máy chủ cũng không ra số âm", () => {
    expect(waitingLabel(AT, later(0, 59))).toBe("Chờ leader · vừa gửi")
    expect(waitingLabel(AT, later(3, 40))).toBe("Chờ leader · 3 phút")
    expect(waitingLabel(new Date(AT), later(-2))).toBe("Chờ leader · vừa gửi")
  })

  it("đơn cũ nhất đứng trên, cùng giờ thì đơn vào trước", () => {
    const orders = [
      pendingOrder({ id: 3, submittedAt: later(5).toISOString() }),
      pendingOrder({ id: 2 }),
      pendingOrder({ id: 1 }),
    ]
    expect(oldestFirst(orders).map((order) => order.id)).toEqual([1, 2, 3])
  })

  it("không đụng gì thì duyệt đủ mọi dòng", () => {
    expect(reviewPendingOrder(pendingOrder(), {})).toEqual({
      lines: [
        { lineNo: 1, quantity: 2 },
        { lineNo: 2, quantity: 1 },
      ],
      totalVnd: 180_000,
      itemCount: 3,
      changed: false,
      blocker: null,
    })
  })

  it("giảm hoặc bỏ món phải có lý do; trả lại đủ số thì hết đòi lý do", () => {
    const [beer] = pendingOrder().lines
    const fewer = decideLine({}, beer!, { quantity: 1 })
    expect(reviewPendingOrder(pendingOrder(), fewer).blocker).toBe("Chọn lý do bỏ bớt Bia.")
    const explained = decideLine(fewer, beer!, { reason: "Khách đổi ý" })
    expect(reviewPendingOrder(pendingOrder(), explained)).toMatchObject({
      lines: [
        { lineNo: 1, quantity: 1, reason: "Khách đổi ý" },
        { lineNo: 2, quantity: 1 },
      ],
      totalVnd: 130_000,
      itemCount: 2,
      changed: true,
      blocker: null,
    })
    expect(decideLine(explained, beer!, { quantity: 2 })).toEqual({})
  })

  it("không tăng quá số đã gọi và không xuống dưới 0", () => {
    const [beer] = pendingOrder().lines
    expect(decideLine({}, beer!, { quantity: 9 })).toEqual({})
    expect(decideLine({}, beer!, { quantity: -1 })[1]).toEqual({ quantity: 0, reason: "" })
  })

  it("bỏ hết món thì phải dùng Huỷ đơn", () => {
    const order = pendingOrder()
    const none = order.lines.reduce((all, entry) => decideLine(all, entry, { quantity: 0, reason: "Hết món" }), {})
    expect(reviewPendingOrder(order, none).blocker).toBe("Đã bỏ hết món. Bấm Huỷ đơn.")
  })

  it("giá đổi trong lúc chờ: tính theo giá mới và gửi kèm giá leader đã thấy, chỉ cho món còn giữ", () => {
    const order = pendingOrder({ warnings: { variants: [], changes: [beerChanged] } })
    expect(reviewPendingOrder(order, {})).toMatchObject({
      totalVnd: 200_000,
      confirmedPrices: [{ variantId: 101, priceId: 5, priceVersion: 2 }],
    })
    const dropped = decideLine({}, order.lines[0]!, { quantity: 0, reason: "Khách đổi ý" })
    expect(reviewPendingOrder(order, dropped)).not.toHaveProperty("confirmedPrices")
  })

  it("món vừa hết thì phải bỏ mới duyệt được", () => {
    const order = pendingOrder({
      warnings: {
        variants: [{ variantId: 102, itemName: "Khoai", variantDisplayName: "Ly", reason: "TEMPORARILY_UNAVAILABLE" }],
        changes: [],
      },
    })
    expect(reviewPendingOrder(order, {}).blocker).toBe("Khoai vừa hết. Bỏ món này rồi duyệt.")
    const dropped = decideLine({}, order.lines[1]!, { quantity: 0, reason: "Hết món" })
    expect(reviewPendingOrder(order, dropped).blocker).toBeNull()
  })

  it("gọi tên khu như trên sàn", () => {
    expect(zoneNames(["A", "BAR"])).toBe("Khu A, Quầy Bar")
  })
})
