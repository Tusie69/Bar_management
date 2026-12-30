import { describe, expect, it, vi } from "vitest"
import { ApiError } from "@/services"
import { cartItemCount, cartPayload, emptyCart, mergeLines, type CartLine } from "./cart-model"
import { createOrderOutbox, sendOutcome, type OutboxDeps, type SentOrder } from "./order-outbox"

const KEY = "outbox:1:1"
const line = (variantId: number, quantity = 1, note = ""): CartLine => ({
  cartLineId: `line-${variantId}-${note || "x"}`,
  variantId,
  itemId: variantId,
  itemName: `Món ${variantId}`,
  variantDisplayName: "Ly",
  unitCode: "GLASS" as CartLine["unitCode"],
  preparationStation: "BAR",
  amountVnd: 100_000,
  priceId: variantId,
  priceVersion: 1,
  quantity,
  note,
})
const order = (orderId = 1): SentOrder => ({ orderId, submittedAt: "2026-12-26T14:00:00.000Z" })
const offline = () => new ApiError(0, "NETWORK_ERROR", "Mất mạng")
const soldOut = () => new ApiError(409, "MENU_ITEM_UNAVAILABLE", "Gin Tonic vừa hết", { variants: [{ variantId: 1 }] })

function memoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  }
}

function device(storage = memoryStorage()) {
  const clock = { now: 1_000_000 }
  const send = vi.fn<OutboxDeps["send"]>(async () => order())
  const onSent = vi.fn<OutboxDeps["onSent"]>()
  let keys = 0
  const open = (owner = "tab-a") =>
    createOrderOutbox({
      send,
      onSent,
      storage,
      storageKey: KEY,
      owner,
      now: () => clock.now,
      newKey: () => `order-key-${(keys += 1)}`,
    })
  return { clock, send, onSent, storage, open }
}
const A = { visitId: 1, place: "A1 + A2", lines: [line(1, 2), line(2)] }
const B = { visitId: 2, place: "B4", lines: [line(3)] }
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("đơn chờ gửi", () => {
  it("đủ 5 giây mới gửi, đúng món và đúng mã", async () => {
    const d = device()
    const box = d.open()
    const entry = box.add(A)
    d.clock.now += 4_900
    box.tick()
    expect(d.send).not.toHaveBeenCalled()
    d.clock.now += 100
    box.tick()
    box.tick()
    await settle()
    expect(d.send).toHaveBeenCalledTimes(1)
    expect(d.send.mock.calls[0]![0]).toEqual(cartPayload({ visitId: 1, lines: A.lines, submitKey: entry.key }))
    expect(d.onSent).toHaveBeenCalledTimes(1)
    expect(box.getSnapshot()).toEqual([])
    expect(d.storage.getItem(KEY)).toBeNull()
  })

  it("đơn chờ leader là đã gửi thành công: rời hàng đợi, không gửi lại", async () => {
    const d = device()
    const box = d.open()
    const waiting = { orderId: null, submittedAt: "2027-01-04T14:40:00.000Z" }
    d.send.mockResolvedValueOnce(waiting)
    const entry = box.add(A)
    await box.flush()
    expect(d.send.mock.calls[0]![0]).toMatchObject({ acceptsPending: true })
    expect(d.onSent).toHaveBeenCalledWith(expect.objectContaining({ key: entry.key }), waiting)
    d.clock.now += 60_000
    box.tick()
    box.resume()
    await settle()
    expect(d.send).toHaveBeenCalledTimes(1)
    expect(box.getSnapshot()).toEqual([])
  })

  it("Hoàn tác ở giây 4,9 trả đủ món và không bao giờ gửi; đã gửi rồi thì trả null", async () => {
    const d = device()
    const box = d.open()
    const first = box.add(A)
    d.clock.now += 4_900
    expect(box.undo(first.key)).toEqual(A.lines)
    d.clock.now += 60_000
    box.tick()
    box.resume()
    await box.flush()
    expect(d.send).not.toHaveBeenCalled()

    const second = box.add(A)
    const sending = box.flush()
    expect(box.undo(second.key)).toBeNull()
    await sending
    expect(d.send).toHaveBeenCalledTimes(1)
  })

  it("thêm đơn khác thì đơn trước gửi ngay; gửi sớm một bàn không đụng bàn khác", async () => {
    const d = device()
    const box = d.open()
    box.add(A)
    box.add(B)
    await settle()
    expect(d.send.mock.calls.map(([payload]) => payload.visitId)).toEqual([1])
    await box.flush({ visitId: 1 })
    expect(d.send).toHaveBeenCalledTimes(1)
    await box.flush({ visitId: 2, keepalive: true })
    expect(d.send.mock.calls[1]![0].visitId).toBe(2)
    expect(d.send.mock.calls[1]![1]).toBe(true)
  })

  it("mất mạng: giữ nguyên đơn, gửi lại đúng mã cũ, chỉ báo đã gửi một lần", async () => {
    const d = device()
    const box = d.open()
    d.send.mockRejectedValueOnce(offline())
    const entry = box.add(A)
    await box.flush()
    expect(box.getSnapshot()).toMatchObject([{ key: entry.key, status: "unknown" }])
    expect(box.undo(entry.key)).toBeNull()
    await box.retry(entry.key)
    expect(d.send.mock.calls[1]![0]).toEqual(d.send.mock.calls[0]![0])
    expect(d.onSent).toHaveBeenCalledTimes(1)
    expect(box.getSnapshot()).toEqual([])
  })

  it("chưa rõ: có mạng lại trong 2 phút thì tự gửi; quá 2 phút thì hỏi", async () => {
    const d = device()
    const box = d.open()
    d.send.mockRejectedValue(offline())
    const entry = box.add(A)
    await box.flush()
    box.resume()
    await settle()
    expect(d.send).toHaveBeenCalledTimes(2)
    d.clock.now += 9_000
    box.tick()
    expect(d.send).toHaveBeenCalledTimes(2)
    d.clock.now += 1_000
    box.tick()
    await settle()
    expect(d.send).toHaveBeenCalledTimes(3)
    d.clock.now += 120_000
    box.tick()
    box.resume()
    await box.flush()
    expect(d.send).toHaveBeenCalledTimes(3)
    expect(box.getSnapshot()).toMatchObject([{ status: "stale", unsure: true }])
    d.send.mockResolvedValue(order())
    await box.retry(entry.key)
    expect(d.send.mock.calls[3]![0].idempotencyKey).toBe(entry.key)
    expect(box.getSnapshot()).toEqual([])
  })

  it("lời gửi ném lỗi ngay lập tức cũng không làm đơn kẹt ở 'đang gửi'", async () => {
    const d = device()
    const box = d.open()
    d.send.mockImplementationOnce(() => {
      throw new Error("hỏng")
    })
    const entry = box.add(A)
    await box.flush()
    expect(box.getSnapshot()).toMatchObject([{ status: "unknown", unsure: true }])
    await box.retry(entry.key)
    expect(box.getSnapshot()).toEqual([])
  })

  it("bị từ chối: trả món đúng một lần, không tự gửi lại", async () => {
    const d = device()
    const box = d.open()
    d.send.mockRejectedValueOnce(soldOut())
    box.add(A)
    await box.flush()
    expect(box.getSnapshot()).toMatchObject([
      { status: "refused", refusal: { code: "MENU_ITEM_UNAVAILABLE", message: "Gin Tonic vừa hết", orderable: true } },
    ])
    d.clock.now += 20_000
    box.tick()
    box.resume()
    await box.flush()
    expect(d.send).toHaveBeenCalledTimes(1)
    expect(box.takeRefused(2)).toBeNull()
    expect(box.takeRefused(1)?.lines).toEqual(A.lines)
    expect(box.takeRefused(1)).toBeNull()
  })

  it("bàn đã trả tiền thì không có giỏ để mở, món nằm lại trong dòng báo", async () => {
    const d = device()
    const box = d.open()
    d.send.mockRejectedValueOnce(new ApiError(409, "VISIT_NOT_ORDERABLE", "Bàn đã thanh toán"))
    const entry = box.add(A)
    await box.flush()
    expect(box.getSnapshot()[0]?.refusal?.orderable).toBe(false)
    expect(box.takeRefused(1)).toBeNull()
    box.discard(entry.key)
    expect(box.getSnapshot()).toEqual([])
  })

  it.each([
    [offline(), "unknown"],
    [new ApiError(0, "REQUEST_TIMEOUT", ""), "unknown"],
    [new ApiError(200, "INVALID_RESPONSE", ""), "unknown"],
    [new ApiError(503, "HTTP_ERROR", ""), "unknown"],
    [new ApiError(401, "SESSION_EXPIRED", ""), "unknown"],
    [new ApiError(429, "RATE_LIMITED", ""), "unknown"],
    [new ApiError(403, "CSRF_TOKEN_INVALID", ""), "unknown"],
    [new ApiError(409, "IDEMPOTENCY_IN_PROGRESS", ""), "unknown"],
    [new Error("?"), "unknown"],
    [soldOut(), "refused"],
    [new ApiError(403, "FORBIDDEN", ""), "refused"],
    [new ApiError(422, "VALIDATION_ERROR", ""), "refused"],
  ])("lỗi %o là %s", (error, outcome) => {
    expect(sendOutcome(error)).toBe(outcome)
  })
})

describe("đơn chờ gửi khi app đóng, mở lại", () => {
  it("1 phút: tự gửi cùng mã. 3 phút: hỏi, và nhớ là chưa từng gửi", async () => {
    const d = device()
    const entry = d.open().add(A)
    d.clock.now += 60_000
    const reopened = d.open("tab-moi")
    reopened.resume()
    await settle()
    expect(d.send.mock.calls[0]![0].idempotencyKey).toBe(entry.key)
    expect(reopened.getSnapshot()).toEqual([])

    d.open().add(B)
    d.clock.now += 180_000
    const later = d.open("tab-khac")
    later.resume()
    await settle()
    expect(d.send).toHaveBeenCalledTimes(1)
    expect(later.getSnapshot()).toMatchObject([{ status: "stale", unsure: false }])
  })

  it("đóng giữa lúc đang gửi: mở lại là chưa rõ, gửi lại cùng mã", async () => {
    const d = device()
    d.send.mockReturnValueOnce(new Promise(() => {}))
    const box = d.open()
    const entry = box.add(A)
    void box.flush({ keepalive: true })
    const reopened = d.open()
    expect(reopened.getSnapshot()).toMatchObject([{ status: "unknown", unsure: true }])
    reopened.resume()
    await settle()
    expect(d.send.mock.calls[1]![0].idempotencyKey).toBe(entry.key)
  })

  it("dữ liệu lưu bị hỏng thì coi như không có đơn", () => {
    const d = device()
    for (const broken of [
      "{",
      "null",
      '{"a":1}',
      '[{"key":"x"}]',
      JSON.stringify([{ key: "order-key-9", visitId: 1 }]),
    ]) {
      d.storage.setItem(KEY, broken)
      expect(d.open().getSnapshot()).toEqual([])
    }
  })

  it("máy không cho lưu thì vẫn gửi được", async () => {
    const d = device({
      getItem: () => null,
      setItem: () => {
        throw new Error("đầy")
      },
      removeItem: () => {},
    })
    const box = d.open()
    box.add(A)
    d.clock.now += 5_000
    box.tick()
    await settle()
    expect(d.onSent).toHaveBeenCalledTimes(1)
  })

  it("tab thứ hai để yên đơn mới của tab đầu, chỉ nhận khi đã quá 10 giây", async () => {
    const d = device()
    const first = d.open("tab-a")
    const entry = first.add(A)
    const second = d.open("tab-b")
    d.clock.now += 9_000
    second.tick()
    second.resume()
    await second.flush()
    expect(d.send).not.toHaveBeenCalled()
    expect(first.undo(entry.key)).toEqual(A.lines)

    first.add(B)
    d.clock.now += 11_000
    second.refresh()
    second.tick()
    await settle()
    expect(d.send).toHaveBeenCalledTimes(1)
    // Tab đầu tỉnh lại: đơn đã đi, không gửi và không hoàn tác được nữa.
    first.tick()
    await settle()
    expect(d.send).toHaveBeenCalledTimes(1)
    expect(first.getSnapshot()).toEqual([])
  })

  it("đồng hồ máy lùi trước lúc bấm Gửi: hỏi lại, không treo và không tự gửi", async () => {
    const d = device()
    const box = d.open()
    box.add(A)
    d.clock.now -= 60_000
    box.tick()
    await settle()
    expect(box.getSnapshot()).toMatchObject([{ status: "stale" }])
    expect(d.send).not.toHaveBeenCalled()
  })

  it("settled: chờ đơn đang gửi; còn đơn chưa rõ hay bị từ chối thì false", async () => {
    const d = device()
    const box = d.open()
    expect(await box.settled(1)).toBe(true)
    box.add(A)
    expect(await box.settled(1)).toBe(true)
    expect(d.send).toHaveBeenCalledTimes(1)
    d.send.mockRejectedValue(offline())
    box.add(A)
    expect(await box.settled(1)).toBe(false)
    expect(await box.settled(2)).toBe(true)
  })
})

describe("trả món về giỏ", () => {
  const base = { ...emptyCart(1, "cu"), lines: [line(1, 98), line(2, 1, "ít đá")] }

  it("cùng món cùng ghi chú thì cộng; phần không nhét vừa được trả ra", () => {
    const { cart, overflow } = mergeLines(base, [line(1, 3), line(2, 1), line(2, 2, "Ít  Đá")], "moi")
    expect(cart.submitKey).toBe("moi")
    expect(cart.lines.map((l) => [l.variantId, l.note, l.quantity])).toEqual([
      [1, "", 99],
      [2, "ít đá", 3],
      [2, "", 1],
    ])
    expect(overflow.map((l) => [l.variantId, l.quantity])).toEqual([[1, 2]])
    expect(new Set(cart.lines.map((l) => l.cartLineId)).size).toBe(3)
  })

  it("quá 50 dòng thì dòng thừa được trả ra", () => {
    const full = { ...emptyCart(1, "cu"), lines: Array.from({ length: 50 }, (_, i) => line(i + 1)) }
    const { cart, overflow } = mergeLines(full, [line(99, 4)], "moi")
    expect(cartItemCount(cart)).toBe(50)
    expect(overflow).toHaveLength(1)
    expect(overflow[0]!.quantity).toBe(4)
  })
})
