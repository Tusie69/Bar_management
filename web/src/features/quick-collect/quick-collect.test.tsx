import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { PaymentFlowWorkspace } from "@/features/payment/payment-page"
import { paymentFeaturesKey } from "@/features/payment/use-payment-features"
import { ApiError } from "@/services"
import {
  PAYMENT_FEATURES_OFF,
  type PayBill,
  type PaymentApi,
  type PreviewBill,
  type Receipt,
  type SessionBills,
} from "@/services/payment"
import { createCollector, type CollectorDeps } from "./collector"
import { COLLECT_HOLD_MS, createHoldPress } from "./hold-press"
import {
  cashLock,
  collectedMessage,
  collectTarget,
  holdLabel,
  needsPreview,
  targetDueVnd,
  targetLock,
} from "./quick-collect-model"

const line = {
  orderRound: 1,
  name: "Gin Tonic",
  unit: "Ly",
  qty: 6,
  unitPriceVnd: 100_000,
  lineTotalVnd: 600_000,
  state: "SERVED" as const,
}
const money = { subtotalVnd: 600_000, vatVnd: 20_000, preRoundVnd: 620_000, roundingVnd: 0, dueVnd: 620_000 }
const place = { visitId: "7", sessionCode: "S7", code: "A1 + A2", tables: ["A1", "A2"] }
const bill = (patch: Partial<PayBill> = {}): PayBill => ({
  ...place,
  ...money,
  billId: 70,
  billCode: "B70",
  status: "AWAITING_PAYMENT",
  billStatus: "UNPAID",
  lines: [line],
  version: 1,
  openedAt: "20:00",
  waiterName: "Lan",
  guests: 4,
  roundCount: 1,
  qr: null,
  backupQr: null,
  ...patch,
})
const preview: PreviewBill = { ...place, ...money, lines: [line], version: 3 }
const session = (patch: Partial<SessionBills> = {}): SessionBills => ({
  ...place,
  status: "SERVING",
  unbilledLineCount: 1,
  bills: [],
  version: 3,
  ...patch,
})
const receipt: Receipt = {
  ...place,
  billCode: "B70",
  method: "CASH",
  manual: false,
  givenVnd: 1_000_000,
  changeVnd: 380_000,
  preRoundVnd: 620_000,
  dueVnd: 620_000,
  confirmedAt: "21:45",
  confirmedBy: "Thu ngân",
}

describe("nút giữ", () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())
  const setup = () => {
    const onHold = vi.fn()
    const states: boolean[] = []
    return { onHold, states, hold: createHoldPress({ onHold, onHolding: (value) => states.push(value) }) }
  }

  it("nhả ở 799 ms thì không có gì xảy ra", () => {
    const { hold, onHold, states } = setup()
    hold.press("pointer-1")
    vi.advanceTimersByTime(COLLECT_HOLD_MS - 1)
    hold.cancel()
    vi.advanceTimersByTime(5_000)
    expect(onHold).not.toHaveBeenCalled()
    expect(states).toEqual([true, false])
  })

  it("máy khựng rồi đồng hồ nổ dồn: chỉ tính một nhịp, kịp nhận cú nhả tay", () => {
    const due: (() => void)[] = []
    const timer = vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void) => due.push(run)) as never)
    const { hold, onHold } = setup()
    hold.press("pointer-1")
    due.shift()!()
    hold.cancel()
    while (due.length) due.shift()!()
    timer.mockRestore()
    expect(onHold).not.toHaveBeenCalled()
  })

  it("đủ 800 ms thì chạy đúng một lần, giữ tiếp không chạy thêm", () => {
    const { hold, onHold } = setup()
    hold.press("pointer-1")
    vi.advanceTimersByTime(COLLECT_HOLD_MS)
    expect(onHold).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(5_000)
    hold.cancel()
    expect(onHold).toHaveBeenCalledTimes(1)
  })

  it("ngón thứ hai chạm vào thì hủy; phím tự lặp thì không hủy", () => {
    const fingers = setup()
    fingers.hold.press("pointer-1")
    fingers.hold.press("pointer-2")
    vi.advanceTimersByTime(5_000)
    expect(fingers.onHold).not.toHaveBeenCalled()

    const key = setup()
    key.hold.press("key-Enter")
    vi.advanceTimersByTime(400)
    key.hold.press("key-Enter")
    vi.advanceTimersByTime(400)
    expect(key.onHold).toHaveBeenCalledTimes(1)
  })
})

describe("thu tờ nào", () => {
  it("chưa tải xong thì chưa có gì để thu, không phải 0đ", () => {
    expect(collectTarget(undefined, undefined)).toBeNull()
    expect(needsPreview(session())).toBe(true)
    expect(collectTarget(session(), undefined)).toBeNull()
    expect(targetLock(null)).toBe("Đang tải số tiền…")
    expect(targetDueVnd(null)).toBeNull()
  })

  it("tờ chưa thu cũ nhất trước, đếm cả món chưa lên hóa đơn", () => {
    const bills = [bill({ billCode: "B1", billStatus: "PAID" }), bill({ billCode: "B2" }), bill({ billCode: "B3" })]
    expect(collectTarget(session({ bills }), undefined)).toMatchObject({ bill: { billCode: "B2" }, later: 2 })
    expect(collectTarget(session({ bills, unbilledLineCount: 0 }), undefined)).toMatchObject({ later: 1 })
  })

  it("tờ trước đã thu, khách gọi thêm: thu phần mới", () => {
    const later = session({ bills: [bill({ billStatus: "PAID" })] })
    expect(needsPreview(later)).toBe(true)
    expect(collectTarget(later, preview)).toEqual({ kind: "unbilled", preview })
  })

  it("chưa gọi món, hoặc mọi món đã hủy: khóa và nói rõ", () => {
    expect(targetLock(collectTarget(session({ unbilledLineCount: 0 }), undefined))).toBe("Chưa có món")
    expect(targetLock(collectTarget(session(), { ...preview, dueVnd: 0 }))).toBe("Chưa có món")
  })

  it("món bị hủy sau khi xuất: phải tính lại trước; bill ca trước vẫn thu được", () => {
    const lock = (patch: Partial<PayBill>) => targetLock(collectTarget(session({ bills: [bill(patch)] }), undefined))
    expect(lock({ needsRecalculation: true })).toBe("Tính lại bill trước")
    expect(lock({ status: "CLOSED_UNPAID" })).not.toBeNull()
    expect(lock({ status: "CLOSED_UNPAID", lateCollection: true })).toBeNull()
  })

  it("chữ trên nút và dòng báo", () => {
    expect(holdLabel("CASH", 620_000)).toBe("Giữ để thu 620.000đ")
    expect(holdLabel("TRANSFER", 620_000)).toBe("Giữ khi đã thấy 620.000đ về")
    expect(cashLock(620_000, null)).toBe("Chọn số tiền khách đưa")
    expect(cashLock(620_000, 500_000)).toBe("Còn thiếu 120.000đ")
    expect(cashLock(620_000, 620_000)).toBeNull()
    const paid = { dueVnd: 620_000, place: "A1 + A2" }
    expect(collectedMessage({ ...paid, changeVnd: 380_000 })).toBe("Đã thu 620.000đ · A1 + A2 · thối 380.000đ")
    expect(collectedMessage({ ...paid, changeVnd: 0 })).toBe("Đã thu 620.000đ · A1 + A2")
  })
})

describe("giữ một lần: xuất hóa đơn rồi thu", () => {
  function setup(patch: Partial<CollectorDeps["api"]> = {}) {
    const calls: string[] = []
    const problems: unknown[] = []
    const payKeys: string[] = []
    let keys = 0
    const deps: CollectorDeps = {
      api: {
        issueInvoice: vi.fn(async (_visit, _version, key, total) => {
          calls.push(`xuất ${total} ${key}`)
          return bill()
        }),
        confirmCash: vi.fn(async (_visit, given, _version, key, code) => {
          payKeys.push(key)
          calls.push(`thu ${code} ${given}`)
          return receipt
        }),
        confirmTransfer: vi.fn(async () => receipt),
        ...patch,
      },
      newKey: () => `k${++keys}`,
      setBusy: () => {},
      setProblem: (problem) => problems.push(problem),
      refresh: async () => void calls.push("tải lại"),
    }
    return { calls, payKeys, problems, deps, box: createCollector(deps) }
  }
  const unbilled = { kind: "unbilled" as const, preview }
  const issuedBill = { kind: "bill" as const, bill: bill(), later: 0 }
  const cash = { method: "CASH" as const, givenVnd: 1_000_000 }
  const lost = () => new ApiError(0, "NETWORK_ERROR", "Mất mạng.")

  it("bàn chưa có hóa đơn: xuất đúng tổng đang hiện, thu đúng tờ đó, báo xong rồi mới tải lại", async () => {
    const { calls, payKeys, box } = setup()
    await box.collect(unbilled, cash, () => void calls.push("báo đã thu"))
    expect(payKeys).not.toContain("k1")
    expect(calls).toEqual(["xuất 620000 k1", "thu B70 1000000", "báo đã thu", "tải lại"])
  })

  it("khách gọi thêm đúng lúc đó: không thu, tải lại để hiện số mới", async () => {
    const { calls, problems, deps, box } = setup({
      issueInvoice: async () => {
        throw new ApiError(409, "BILL_TOTAL_CHANGED", "Tổng tiền đã thay đổi.")
      },
    })
    const onPaid = vi.fn()
    await expect(box.collect(unbilled, cash, onPaid)).resolves.toBeNull()
    expect(deps.api.confirmCash).not.toHaveBeenCalled()
    expect(onPaid).not.toHaveBeenCalled()
    expect(problems.at(-1)).toMatchObject({ kind: "conflict" })
    expect(calls).toEqual(["tải lại"])
  })

  it("mất mạng lúc xuất hóa đơn: giữ lại dùng cùng mã", async () => {
    const keys: string[] = []
    let first = true
    const { box } = setup({
      issueInvoice: async (_visit, _version, key) => {
        keys.push(key)
        if (first) {
          first = false
          throw lost()
        }
        return bill()
      },
    })
    await box.collect(unbilled, cash, () => {})
    await box.collect(unbilled, cash, () => {})
    expect(keys).toEqual(["k1", "k1"])
  })

  it("mất mạng lúc thu, sau khi đã xuất: giữ lại thu đúng tờ đó, cùng mã, không xuất tờ thứ hai", async () => {
    const keys: string[] = []
    const { deps, box } = setup({
      confirmCash: async (_visit, _given, _version, key) => {
        keys.push(key)
        if (keys.length === 1) throw lost()
        return receipt
      },
    })
    await box.collect(unbilled, cash, () => {})
    // Sau khi tải lại, bàn đã có tờ B70 chờ thu.
    await box.collect(issuedBill, cash, () => {})
    expect(deps.api.issueInvoice).toHaveBeenCalledTimes(1)
    expect(keys).toHaveLength(2)
    expect(keys[1]).toBe(keys[0])
  })

  it("giữ hai lần liền chỉ là một khoản", async () => {
    const { deps, box } = setup()
    const onPaid = vi.fn()
    await Promise.all([box.collect(issuedBill, cash, onPaid), box.collect(issuedBill, cash, onPaid)])
    expect(deps.api.confirmCash).toHaveBeenCalledTimes(1)
    expect(onPaid).toHaveBeenCalledTimes(1)
  })

  it("chọn Chuyển khoản: xuất hóa đơn ngay; đã có tờ thì không xuất thêm", async () => {
    const { deps, box } = setup()
    await expect(box.issue(unbilled)).resolves.toMatchObject({ billCode: "B70" })
    await box.issue(issuedBill)
    expect(deps.api.issueInvoice).toHaveBeenCalledTimes(1)
  })
})

describe("màn thu trong trang Thu tiền", () => {
  function render(input: {
    on: boolean
    step?: string
    data?: SessionBills
    unbilled?: PreviewBill
    features?: Partial<typeof PAYMENT_FEATURES_OFF>
  }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    client.setQueryData(paymentFeaturesKey, { ...PAYMENT_FEATURES_OFF, quickCollect: input.on, ...input.features })
    if (input.data) client.setQueryData(["payment-session-bills", "7"], input.data)
    if (input.unbilled) client.setQueryData(["payment-preview", "7"], input.unbilled)
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <PaymentFlowWorkspace
            visitIdParam="7"
            stepParam={input.step}
            api={{} as PaymentApi}
            accessOverride={{ role: "CASHIER", canCollect: true }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }
  const issued = session({ status: "AWAITING_PAYMENT", unbilledLineCount: 0, bills: [bill()] })

  it("công tắc tắt: các bước thu tiền như cũ", () => {
    const html = render({ on: false, data: issued })
    expect(html).toContain("Các bước thanh toán")
    expect(html).not.toContain("qc-hold")
  })

  it("công tắc bật: địa chỉ cũ của chi tiết, tiền mặt, chuyển khoản đều mở màn mới", () => {
    for (const step of [undefined, "method", "cash", "qr"]) {
      const html = render({ on: true, step, data: issued })
      expect(html).toContain("Khách cần trả")
      expect(html).toContain("620.000đ")
      expect(html).toContain("6 món")
      expect(html).toContain("Chọn số tiền khách đưa")
      expect(html).toContain("thối 380.000")
      expect(html).not.toContain("Các bước thanh toán")
    }
  })

  it("bàn chưa xuất hóa đơn vẫn chọn được tiền ngay; bàn chưa có món thì khóa", () => {
    expect(render({ on: true, data: session(), unbilled: preview })).toContain("Vừa đủ")
    expect(render({ on: true, data: session({ unbilledLineCount: 0 }) })).toContain("Chưa có món")
  })

  it("chưa tải xong: khung chờ, nút khóa, không có 0đ", () => {
    const html = render({ on: true })
    expect(html).toContain("Đang tải số tiền")
    expect(html).not.toContain("0đ")
  })

  it("nhắc người đang gọi thêm món, ai báo tính tiền, món đang làm", () => {
    const html = render({
      on: true,
      data: {
        ...issued,
        bills: [bill({ lines: [{ ...line, state: "MAKING", qty: 1 }] })],
        orderingBy: "Minh",
        billRequest: { requestedAt: "2026-12-26T14:40:00.000Z", byName: "Lan" },
      },
    })
    expect(html).toContain("Đang có người gọi thêm món cho bàn này (Minh)")
    expect(html).toContain("Lan báo tính tiền 21:40")
    expect(html).toContain("1 món đang làm, vẫn tính vào bill")
  })

  it("món vừa hủy: chỉ có Tính lại bill, nút giữ khóa", () => {
    const html = render({ on: true, data: { ...issued, bills: [bill({ needsRecalculation: true })] } })
    expect(html).toContain("Tính lại bill trước")
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Tiền mặt/)
  })

  it("Khác chỉ có khi quán bật thẻ hoặc ghi nợ", () => {
    expect(render({ on: true, data: issued })).not.toContain(">Khác<")
    expect(render({ on: true, data: issued, features: { card: true } })).toContain(">Khác<")
  })

  it("phiên đã thu xong vẫn mở màn chi tiết cũ", () => {
    const paid = session({
      status: "PAID",
      unbilledLineCount: 0,
      bills: [bill({ status: "PAID", billStatus: "PAID" })],
    })
    expect(render({ on: true, data: paid })).toContain("Các bước thanh toán")
  })
})
