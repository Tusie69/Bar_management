import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { FloorTableState } from "@/domain/models"
import { waiterCartKey, readWaiterCartDraft } from "@/domain/waiter-cart-storage"
import { waiterCellTones } from "@/features/waiter/waiter-phase"
import { parseCart, type CartLine } from "./cart-model"
import type { PendingOrder } from "./order-outbox"
import { OrderOutboxLines } from "./order-outbox-bar"
import { needsAttention, outboxLine, unsentVisitIds, waitingText } from "./order-outbox-text"
import { readRefusal } from "./order-refusal"
import { restoreToDraft } from "./use-waiter-cart"

const line = (variantId: number, itemName: string, quantity = 1, note = ""): CartLine => ({
  cartLineId: `l${variantId}`,
  variantId,
  itemId: variantId,
  itemName,
  variantDisplayName: "Ly",
  unitCode: "GLASS" as CartLine["unitCode"],
  preparationStation: "BAR",
  amountVnd: 140_000,
  priceId: variantId,
  priceVersion: 1,
  quantity,
  note,
})
const lines = [line(1, "Gin Tonic", 2), line(2, "Coca-Cola", 1, "ít đá")]
const entry = (patch: Partial<PendingOrder> = {}): PendingOrder => ({
  key: "order-key-1",
  visitId: 7,
  place: "A1 + A2",
  lines,
  payload: { visitId: 7, idempotencyKey: "order-key-1", lines: [] },
  status: "waiting",
  unsure: false,
  pressedAt: 100_000,
  touchedAt: 100_000,
  owner: "tab",
  ...patch,
})
const refused = (patch: Partial<NonNullable<PendingOrder["refusal"]>> = {}) =>
  entry({
    status: "refused",
    refusal: {
      code: "ORDER_LINES_REJECTED",
      message: "Đơn chưa gửi được.",
      details: { variants: [{ variantId: 1, itemName: "Gin Tonic", variantDisplayName: "Ly" }], changes: [] },
      orderable: true,
      ...patch,
    },
  })
const html = (entries: PendingOrder[]) =>
  renderToStaticMarkup(<OrderOutboxLines entries={entries} onAction={() => {}} />)

afterEach(() => vi.unstubAllGlobals())

describe("dòng báo đơn chờ gửi", () => {
  it("đếm lùi từ 5, hết giờ thì nói đang gửi", () => {
    expect(waitingText(entry(), 100_000)).toBe("A1 + A2 · 3 món, gửi sau 5 giây")
    expect(waitingText(entry(), 104_200)).toBe("A1 + A2 · 3 món, gửi sau 1 giây")
    expect(waitingText(entry(), 105_000)).toBe("A1 + A2 · 3 món, đang gửi")
    expect(waitingText(entry(), 99_000)).toBe("A1 + A2 · 3 món, gửi sau 5 giây")
  })

  it("đơn đang chờ và lần gửi đầu không phải là sự cố", () => {
    expect(needsAttention(entry())).toBe(false)
    expect(needsAttention(entry({ status: "sending" }))).toBe(false)
    expect(needsAttention(entry({ status: "sending", unsure: true }))).toBe(true)
    expect(html([entry()])).toBe("")
  })

  it("bị từ chối: nói món nào hết, có Mở giỏ", () => {
    expect(outboxLine(refused())).toEqual({
      title: "A1 + A2 · 3 món CHƯA GỬI",
      detail: "Gin Tonic (Ly) vừa hết",
      actions: ["open"],
    })
  })

  it("bàn đã thanh toán: không có giỏ để mở, liệt kê món chưa gửi", () => {
    const { detail, actions } = outboxLine(
      refused({ code: "VISIT_NOT_ORDERABLE", message: "Bàn đã thanh toán.", details: {}, orderable: false }),
    )
    expect(detail).toBe("Bàn đã thanh toán. Chưa gửi: 2× Gin Tonic (Ly), 1× Coca-Cola (Ly · ít đá)")
    expect(actions).toEqual(["dismiss"])
  })

  it("không có trả lời: nói chưa rõ, có Gửi lại; quá 2 phút thì Gửi hoặc Bỏ", () => {
    const unknown = outboxLine(entry({ status: "unknown", unsure: true }))
    expect(unknown.title).toBe("A1 + A2 · 3 món, chưa rõ đã gửi chưa")
    expect(unknown.actions).toEqual(["retry"])
    expect(outboxLine(entry({ status: "stale", unsure: true }))).toMatchObject({
      title: "A1 + A2 · 3 món, chưa rõ đã gửi chưa",
      actions: ["drop", "send"],
    })
    // Chưa từng gửi thì chắc chắn chưa có đơn, không được nói "chưa rõ".
    expect(outboxLine(entry({ status: "stale" })).title).toBe("A1 + A2 · 3 món CHƯA GỬI")
  })

  it("nhiều bàn cùng lỗi thì mỗi bàn một dòng", () => {
    const out = html([refused(), entry({ key: "order-key-2", place: "B4", status: "unknown", unsure: true })])
    expect(out.match(/<li/g)).toHaveLength(2)
    expect(out).toContain("Mở giỏ")
    expect(out).toContain("Gửi lại")
  })

  it("ô bàn ghi 'chưa gửi', đè lên 'đã báo'", () => {
    const table = (tableId: number, visitId: number) =>
      ({
        tableId,
        waiterPhase: "DINING",
        billRequest: { requestedAt: new Date(), byName: "Lan" },
        claim: { visitId },
      }) as unknown as FloorTableState
    const states = new Map([table(1, 7), table(2, 8)].map((state) => [state.tableId, state]))
    const tones = waiterCellTones(states, unsentVisitIds([refused(), entry({ visitId: 8 })]))
    expect(tones.get(1)?.short).toBe("chưa gửi")
    expect(tones.get(2)?.short).toBe("đã báo")
  })
})

describe("đọc lý do từ chối", () => {
  it("món hết và giá đổi trong cùng một lỗi, kèm giá khách đã nghe", () => {
    const view = readRefusal(
      refused({
        details: {
          variants: [{ variantId: 1 }, "rác", null],
          changes: [{ variantId: 2, itemName: "Coca-Cola", currentAmountVnd: 150_000 }, { variantId: "x" }],
        },
      }).refusal!,
      lines,
    )
    expect(view.dropVariantIds).toEqual([1])
    expect(view.dropped).toEqual(["Gin Tonic (Ly)"])
    expect(view.changes).toMatchObject([{ variantId: 2, previousAmountVnd: 140_000, currentAmountVnd: 150_000 }])
  })

  it("giá vượt khoảng tính được thì bỏ đúng món đó", () => {
    const { refusal } = refused({ code: "MENU_PRICE_OUT_OF_RANGE", message: "Giá sai.", details: { variantId: 2 } })
    expect(readRefusal(refusal!, lines).dropVariantIds).toEqual([2])
    expect(
      outboxLine(refused({ code: "MENU_PRICE_OUT_OF_RANGE", message: "Giá sai.", details: { variantId: 2 } })).detail,
    ).toBe("Giá sai.")
  })
})

it("Hoàn tác: món về giỏ nháp của đúng bàn, cộng với món đang có", () => {
  const map = new Map<string, string>()
  vi.stubGlobal("sessionStorage", {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  })
  const target = { userId: 6, venueId: 1, visitId: 7 }
  restoreToDraft({ ...target, lines })
  restoreToDraft({ ...target, lines: [line(1, "Gin Tonic")] })
  const draft = parseCart(readWaiterCartDraft(waiterCartKey(6, 1, 7)), 7, "khoa-moi-1")
  expect(draft?.lines.map((l) => [l.variantId, l.quantity])).toEqual([
    [1, 3],
    [2, 1],
  ])
  expect(map.size).toBe(1)
})
