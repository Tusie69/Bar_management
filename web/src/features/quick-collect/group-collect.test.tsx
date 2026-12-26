import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { FloorTableState } from "@/domain/models"
import { ApiError } from "@/services"
import type { BillGroup, GroupPreview, PayBill, PayBillSummary, PreviewBill, SessionBills } from "@/services/payment"
import { CashierLegendBody } from "./cashier-legend"
import { cashierTones, freshlyAsking, openableTables, tablesOfVisits } from "./cashier-tones"
import { createGroupCollector, type GroupCollectorDeps, type GroupProblem, type GroupRow } from "./group-collector"
import { SelectionBar, toGroupPay } from "./group-collect-screen"
import { addVisits, canJoin, toggleVisit } from "./use-collect-selection"

const summary = (visitId: string, tables: string[], dueVnd: number, patch: Partial<PayBillSummary> = {}) =>
  ({
    visitId,
    code: tables.join(" + ") || "Nhóm Minh",
    tables,
    dueVnd,
    status: "SERVING",
    hasOrderLines: dueVnd > 0,
    unpaidBillCount: 0,
    ...patch,
  }) as PayBillSummary
const seat = (tableId: number, visitId: number | null) =>
  [tableId, { tableId, state: visitId ? "seated" : "free", claim: visitId ? { visitId } : null }] as unknown as [
    number,
    FloorTableState,
  ]

describe("sơ đồ Thu ngân", () => {
  const states = new Map([seat(1, 7), seat(2, 7), seat(3, 8), seat(4, 9), seat(5, null), seat(6, 10)])
  const asked = { requestedAt: "2026-12-26T14:40:00.000Z", byName: "Lan" }
  const sessions = [
    summary("7", ["A1", "A2"], 620_000, { billRequest: asked }),
    summary("8", ["A3"], 1_150_000, { status: "AWAITING_PAYMENT" }),
    summary("9", ["A4"], 0),
  ]

  it("ghi số tiền gọn, màu theo bước: đã báo, chờ thu, đang dùng, đã trả", () => {
    const tones = cashierTones(states, sessions)
    expect([1, 2, 3, 4, 6].map((id) => tones.get(id)?.short)).toEqual(["620k", "620k", "1,15tr", "chưa gọi", "đã trả"])
    expect(tones.has(5)).toBe(false)
    expect(new Set([1, 3, 4, 6].map((id) => tones.get(id)?.color)).size).toBe(4)
  })

  it("bàn trống và bàn đã trả không chạm được; bàn chưa gọi món vẫn mở được", () => {
    expect([...openableTables(states, sessions)]).toEqual([1, 2, 3, 4])
    expect(tablesOfVisits(states, ["7"])).toEqual([1, 2])
  })

  it("chỉ nhấp nháy lúc vừa báo", () => {
    expect(freshlyAsking(states, sessions, new Date("2026-12-26T14:40:05.000Z"))).toEqual([1, 2])
    expect(freshlyAsking(states, sessions, new Date("2026-12-26T14:41:00.000Z"))).toEqual([])
  })

  it("chú giải chỉ kể cử chỉ dùng được", () => {
    const html = renderToStaticMarkup(<CashierLegendBody canGroup />)
    expect(html).toContain("Đã báo tính tiền")
    expect(html).toContain("Thao tác")
  })
})

describe("chọn bàn để thu chung", () => {
  it("quẹt lại bàn cũ không nhân đôi, chạm lại thì bỏ, giữ thứ tự chọn", () => {
    expect(addVisits(["8"], ["7", "8", "7"])).toEqual(["8", "7"])
    expect(toggleVisit(["8", "7"], "8")).toEqual(["7"])
    expect(toggleVisit(["7"], "8")).toEqual(["7", "8"])
  })

  it("bàn chưa gọi món không vào thu chung", () => {
    expect(canJoin(summary("9", ["A4"], 0))).toBe(false)
    expect(canJoin(summary("7", ["A1"], 10_000))).toBe(true)
  })

  it("thanh chọn đếm bàn và tổng; một bàn thì chưa thu chung được", () => {
    const bar = (rows: PayBillSummary[]) =>
      renderToStaticMarkup(<SelectionBar sessions={rows} onStop={() => {}} onCollect={() => {}} />)
    const one = summary("7", ["A1"], 620_000)
    expect(bar([one, summary("8", [], 80_000)])).toContain("2 bàn · 700.000đ")
    expect(bar([one])).toMatch(/disabled=""[^>]*>Thu chung/)
  })
})

describe("thu chung một lần", () => {
  const rows: GroupRow[] = [summary("7", ["A1", "A2"], 620_000), summary("8", ["B4"], 380_000)]
  const bill = (billId: number, dueVnd: number, patch: Partial<PayBill> = {}) =>
    ({ billId, dueVnd, status: "AWAITING_PAYMENT", billStatus: "UNPAID", ...patch }) as PayBill
  const visit = (visitId: string, unbilledLineCount: number, bills: PayBill[]) =>
    ({ visitId, unbilledLineCount, bills }) as SessionBills
  const cash = { method: "CASH" as const, tenderedAmountVnd: 1_000_000 }
  const lost = () => new ApiError(0, "NETWORK_ERROR", "Mất mạng.")

  function setup(patch: Partial<Omit<GroupCollectorDeps, "api">> & { api?: Partial<GroupCollectorDeps["api"]> } = {}) {
    const calls: string[] = []
    const problems: (GroupProblem | null)[] = []
    let keys = 0
    const visits: Record<string, SessionBills> = { 7: visit("7", 1, []), 8: visit("8", 0, [bill(80, 380_000)]) }
    const { api, ...rest } = patch
    const deps: GroupCollectorDeps = {
      api: {
        getSessionBills: async (id) => visits[id]!,
        previewBill: async (visitId) => ({ visitId, version: 3, dueVnd: 620_000 }) as PreviewBill,
        issueInvoice: async (visitId, _version, key, total) => {
          calls.push(`xuất ${visitId} ${total} ${key}`)
          visits[visitId] = visit(visitId, 0, [bill(70, 620_000)])
          return bill(70, 620_000)
        },
        ...api,
      },
      fetchPreview: async (billIds) => {
        calls.push(`xem ${billIds.join()}`)
        return { totalVnd: 1_000_000, bills: billIds.map((billId) => ({ billId })) } as GroupPreview
      },
      collectGroup: vi.fn(async (input, key) => {
        calls.push(`thu ${input.billIds.join()} ${input.expectedTotalVnd} ${key}`)
        return { id: 1 } as BillGroup
      }),
      newKey: () => `k${++keys}`,
      setBusy: () => {},
      setProblem: (problem) => problems.push(problem),
      refresh: async () => void calls.push("tải lại"),
      ...rest,
    }
    return { calls, problems, deps, visits, box: createGroupCollector(deps) }
  }

  it("xuất tờ còn thiếu rồi thu đủ mọi tờ, đúng tổng đang hiện", async () => {
    const { calls, box } = setup()
    await expect(box.collect(rows, cash, null)).resolves.toMatchObject({ id: 1 })
    expect(calls).toEqual(["xuất 7 620000 k1", "xem 70,80", "thu 70,80 1000000 k2"])
  })

  it("một bàn vừa gọi thêm: dừng trước khi xuất tờ nào, nói tên bàn", async () => {
    const { calls, problems, visits, deps, box } = setup()
    visits["8"] = visit("8", 0, [bill(80, 380_000), bill(81, 90_000)])
    await expect(box.collect(rows, cash, null)).resolves.toBeNull()
    expect(problems.at(-1)).toEqual({
      text: "B4: vừa đổi số tiền thành 470.000đ. Chưa thu bàn nào.",
      uncertain: false,
    })
    expect(calls).toEqual(["tải lại"])
    expect(deps.collectGroup).not.toHaveBeenCalled()
  })

  it("một bàn không xuất được hóa đơn: nêu tên bàn, không gọi thu", async () => {
    const { problems, deps, box } = setup({
      api: {
        issueInvoice: async () => {
          throw new ApiError(409, "BILL_BLOCKED", "Còn yêu cầu hủy món chờ duyệt.")
        },
      },
    })
    await box.collect(rows, cash, null)
    expect(problems.at(-1)?.text).toBe(
      "A1 + A2: chưa xuất được hóa đơn. Còn yêu cầu hủy món chờ duyệt. Chưa thu bàn nào.",
    )
    expect(deps.collectGroup).not.toHaveBeenCalled()
  })

  it("món vừa hủy ở một bàn: phải mở riêng bàn đó", async () => {
    const { problems, visits, box } = setup()
    visits["8"] = visit("8", 0, [bill(80, 380_000, { needsRecalculation: true })])
    await box.collect(rows, cash, null)
    expect(problems.at(-1)?.text).toContain("B4: có món vừa hủy")
  })

  it("mất trả lời lúc thu: gửi lại y hệt, cùng mã, không xuất hay xem lại gì", async () => {
    let first = true
    const sent: string[] = []
    const { calls, problems, box } = setup({
      collectGroup: async (input, key) => {
        sent.push(JSON.stringify([input, key]))
        if (first) {
          first = false
          throw lost()
        }
        return { id: 1 } as BillGroup
      },
    })
    await expect(box.collect(rows, cash, null)).resolves.toBeNull()
    expect(problems.at(-1)?.uncertain).toBe(true)
    const before = calls.length
    await expect(box.retry()).resolves.toMatchObject({ id: 1 })
    expect(calls).toHaveLength(before)
    expect(sent[1]).toBe(sent[0])
  })

  it("mất mạng lúc xuất: giữ lại dùng cùng mã, chưa phải là chưa rõ đã thu", async () => {
    const keys: string[] = []
    const { problems, box } = setup({
      api: {
        issueInvoice: async (_visit, _version, key) => {
          keys.push(key)
          throw lost()
        },
      },
    })
    await box.collect(rows, cash, null)
    await box.collect(rows, cash, null)
    expect(keys).toEqual(["k1", "k1"])
    expect(problems.at(-1)?.uncertain).toBe(false)
  })

  it("giữ hai lần liền chỉ là một khoản", async () => {
    const { deps, box } = setup()
    await Promise.all([box.collect(rows, cash, null), box.collect(rows, cash, null)])
    expect(deps.collectGroup).toHaveBeenCalledTimes(1)
  })

  it("chuyển khoản: giữ nút là lời xác nhận đã thấy tiền; giữ tài khoản và lý do không có ảnh", () => {
    expect(toGroupPay({ method: "TRANSFER" })).toEqual({
      method: "BANK_TRANSFER",
      account: "PRIMARY",
      observedTransfer: true,
    })
    expect(
      toGroupPay({ method: "TRANSFER", transfer: { account: "BACKUP", proofSkipReason: "Máy hết pin" } }),
    ).toMatchObject({ account: "BACKUP", proofSkipReason: "Máy hết pin", observedTransfer: true })
  })
})
