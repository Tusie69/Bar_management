import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router"
import { describe, expect, it, vi } from "vitest"
import { collectTarget, hasNextBill, needsPreview, targetLock } from "@/features/quick-collect/quick-collect-model"
import { canJoin } from "@/features/quick-collect/use-collect-selection"
import {
  isCollectionLocked,
  PAYMENT_FEATURES_OFF,
  type BillMerge,
  type BillMergePart,
  type BillMergeRef,
  type PayBill,
  type PayBillSummary,
  type PaymentApi,
  type PaymentFeatures,
  type Receipt,
  type SessionBills,
  type SplitItem,
} from "@/services/payment"
import { BillFacts } from "./bill-facts"
import { MergedNote, MergePaper, NewItemsPrompt } from "./merge-bill"
import { PaymentFlowWorkspace } from "./payment-page"
import { submitPaymentConfirm } from "./payment-submit"
import { SeatedChoice } from "./seated-choice"
import { SplitColumns, UnpaidSplits } from "./split-bill"
import {
  billToolsFor,
  clampPicks,
  keepSeatedFor,
  keptVisitIds,
  mergeableSessions,
  mergeSeats,
  mergedText,
  recalculatedText,
  roundingText,
  seatingOf,
  selectionOf,
  splitIssue,
} from "./split-merge-model"
import { paymentFeaturesKey } from "./use-payment-features"

const at = (time: string) => `2027-01-08T${time}:00+07:00`
const place = { visitId: "6", sessionCode: "S6", code: "B6", tables: ["B6"] }
const line = {
  orderRound: 1,
  name: "Gin Tonic",
  unit: "Ly",
  qty: 2,
  unitPriceVnd: 150_000,
  lineTotalVnd: 300_000,
  state: "SERVED" as const,
}
const bill = (patch: Partial<PayBill> = {}): PayBill => ({
  ...place,
  billId: 60,
  billCode: "B60",
  status: "AWAITING_PAYMENT",
  billStatus: "UNPAID",
  lines: [line],
  subtotalVnd: 300_000,
  vatVnd: 30_000,
  preRoundVnd: 330_000,
  roundingVnd: 0,
  dueVnd: 330_000,
  version: 1,
  openedAt: "20:00",
  waiterName: "Lan",
  guests: 5,
  roundCount: 1,
  qr: null,
  backupQr: null,
  ...patch,
})
const session = (patch: Partial<SessionBills> = {}): SessionBills => ({
  ...place,
  status: "AWAITING_PAYMENT",
  unbilledLineCount: 0,
  bills: [bill()],
  version: 3,
  ...patch,
})
const merge = (patch: Partial<BillMergeRef> = {}): BillMergeRef => ({
  id: 9,
  status: "OPEN",
  payerVisitId: 6,
  payerTableLabel: "B6",
  mergedAt: at("21:35"),
  mergedBy: "Lan",
  ...patch,
})
const items: SplitItem[] = [
  {
    orderLineId: 1,
    orderRound: 1,
    itemName: "Bia",
    variantDisplayName: "Chai",
    note: null,
    unitPriceVnd: 45_500,
    quantity: 3,
  },
  {
    orderLineId: 2,
    orderRound: 1,
    itemName: "Rượu vang",
    variantDisplayName: "Chai",
    note: "ít đá",
    unitPriceVnd: 900_000,
    quantity: 1,
  },
]

describe("tách bill: chọn món", () => {
  it("chỉ gửi phần được chọn, theo từng dòng đơn", () => {
    expect(selectionOf(items, { 1: 1, 2: 0 })).toEqual([{ orderLineId: 1, quantity: 1 }])
  })

  it("chưa chọn món, hoặc đã chọn hết, thì chưa tách được", () => {
    expect(splitIssue(items, {})).toBe("Chọn món khách trả trước.")
    expect(splitIssue(items, { 1: 3, 2: 1 })).toBe("Đã chọn hết món. Bỏ bớt món, hoặc thu cả bill.")
    expect(splitIssue(items, { 1: 3 })).toBeNull()
  })

  it("món vừa bị trả bớt ở máy khác thì phần chọn hạ theo, món đã hết thì bỏ", () => {
    expect(clampPicks([{ ...items[0]!, quantity: 2 }], { 1: 3, 2: 1 })).toEqual({ 1: 2 })
  })

  it("chỉ nói về làm tròn khi tổng thật sự tăng", () => {
    expect(roundingText(1_000)).toBe("Tách bill làm tổng tăng 1.000đ do làm tròn")
    expect(roundingText(0)).toBeNull()
  })

  it("hai cột có tổng riêng, nút cộng trừ có tên món và khoá ở hai đầu", () => {
    const html = renderToStaticMarkup(
      <SplitColumns items={items} picks={{ 1: 3 }} nowVnd={151_000} restVnd={990_000} busy={false} onPick={() => {}} />,
    )
    const [now, rest] = html.split('aria-label="Còn lại"') as [string, string]
    expect(now).toContain('aria-label="Trả bây giờ"')
    expect(now).toContain("151.000đ")
    expect(now).toMatch(/disabled=""[^>]*aria-label="Thêm Bia"|aria-label="Thêm Bia"[^>]*disabled=""/)
    expect(now).toMatch(/disabled=""[^>]*aria-label="Bớt Rượu vang"|aria-label="Bớt Rượu vang"[^>]*disabled=""/)
    expect(rest).toContain("990.000đ")
    expect(rest).toContain("Rượu vang")
    expect(rest).not.toContain("Bia")
  })
})

describe("khách còn ngồi hay trả bàn", () => {
  const split = bill({ isSplit: true })

  it("bill thường và lượt đã đóng thì không hỏi, và không gửi gì thêm", () => {
    expect(seatingOf(bill(), session())).toBeNull()
    expect(seatingOf(bill({ isSplit: true, lateCollection: true }), session())).toBeNull()
    expect(keepSeatedFor(null, false)).toBeUndefined()
  })

  it("bill tách làm bàn hết nợ thì hỏi, chọn sẵn Khách còn ngồi", () => {
    expect(seatingOf(split, session({ bills: [split, bill({ billCode: "B59", billStatus: "PAID" })] }))).toBe("ask")
    expect(keepSeatedFor("ask", null)).toBe(true)
    expect(keepSeatedFor("ask", false)).toBe(false)
  })

  it("bàn còn món chưa thu thì chưa trả bàn được: không hỏi, luôn gửi khách còn ngồi", () => {
    expect(seatingOf(split, session({ bills: [split, bill({ billCode: "B61" })] }))).toBe("held")
    expect(seatingOf(split, session({ bills: [split], unbilledLineCount: 2 }))).toBe("held")
    expect(keepSeatedFor("held", false)).toBe(true)
  })

  it("hai nút, nút đang chọn đọc được bằng máy đọc màn hình", () => {
    const html = renderToStaticMarkup(<SeatedChoice keepSeated onChange={() => {}} />)
    expect(html).toMatch(/aria-pressed="true"[^>]*>Khách còn ngồi/)
    expect(html).toMatch(/aria-pressed="false"[^>]*>Trả bàn/)
  })

  it.each(["CASH", "TRANSFER"] as const)(
    "%s: lựa chọn đi cùng lần thu, đổi lựa chọn là một yêu cầu mới",
    async (method) => {
      const receipt = { ...place, dueVnd: 330_000 } as unknown as Receipt
      const confirmCash = vi.fn().mockRejectedValue(new Error("lỗi"))
      const confirmTransfer = vi.fn().mockRejectedValue(new Error("lỗi"))
      const idempotencyKeyRef = { current: null as { key: string; signature: string } | null }
      const pay = (keepSeated?: boolean) =>
        submitPaymentConfirm({
          api: { confirmCash, confirmTransfer },
          bill: split,
          canCollect: true,
          method,
          givenVnd: 330_000,
          keepSeated,
          busy: false,
          inFlightRef: { current: false },
          idempotencyKeyRef,
          setBusy: () => {},
          setPayError: () => {},
          setReceipt: () => {},
          invalidate: async () => {},
          onSuccess: () => {},
        })
      const sent = method === "CASH" ? confirmCash : confirmTransfer
      await pay(true)
      expect(sent.mock.lastCall!.at(-1)).toEqual({ keepSeated: true })
      sent.mockResolvedValue(receipt)
      await pay(false)
      expect(sent.mock.lastCall!.at(-1)).toEqual({ keepSeated: false })
      expect(sent.mock.calls[0]![3]).not.toBe(sent.mock.calls[1]![3])
      await pay()
      expect(sent.mock.lastCall!.at(-1)).toBe("B60")
    },
  )
})

describe("gộp bill", () => {
  const part = (patch: Partial<BillMergePart>): BillMergePart => ({
    billId: 60,
    billCode: "B60",
    visitId: 6,
    tableLabel: "B6",
    mergedAt: at("21:35"),
    mergedBy: "Lan",
    lines: [
      {
        lineNo: 1,
        orderRound: 1,
        state: "SERVED",
        sourceOrderLineId: 1,
        itemCode: "GT",
        itemName: "Gin Tonic",
        variantDisplayName: "Ly",
        unitCode: "LY",
        note: null,
        quantity: 2,
        unitPriceVnd: 150_000,
        amountVnd: 300_000,
      },
    ],
    subtotalVnd: 300_000,
    vatVnd: 30_000,
    roundingAdjustmentVnd: 0,
    totalVnd: 330_000,
    needsRecalculation: false,
    isSplit: false,
    newItemCount: 0,
    newTotalVnd: 0,
    ...patch,
  })
  const paper: BillMerge = {
    id: 9,
    status: "OPEN",
    payer: { visitId: 6, tableLabel: "B6" },
    createdAt: at("21:35"),
    createdBy: "Lan",
    parts: [
      part({}),
      part({ billId: 70, billCode: "B70", visitId: 7, tableLabel: "B7", newItemCount: 2, newTotalVnd: 165_000 }),
      part({ billId: 71, billCode: "B71", visitId: 7, tableLabel: "B7", newItemCount: 2, newTotalVnd: 165_000 }),
    ],
    subtotalVnd: 900_000,
    vatVnd: 90_000,
    roundingAdjustmentVnd: 500,
    totalVnd: 990_500,
    qr: null,
    backupQr: null,
    collectionGroupId: null,
  }

  it("tờ bill ghi bàn trả, bàn gộp vào lúc nào, ai gộp, món của từng bàn và một tổng", () => {
    const html = renderToStaticMarkup(<MergePaper payer={paper.payer} parts={paper.parts} totals={paper} />)
    expect(html).toContain("BILL GỘP · B6 trả")
    expect(html).toContain("Bàn B7 · gộp vào lúc 21:35 · Lan")
    expect(html).toMatch(/2 × Gin Tonic/)
    expect(html).toContain("990.500đ")
  })

  it("mở B7 thấy đã gộp vào B6 lúc nào; mở B6 thấy bàn này trả hộ", () => {
    expect(mergedText(merge(), "7")).toBe("Đã gộp vào bill bàn B6 lúc 21:35")
    expect(mergedText(merge(), "6")).toBe("Bàn này trả chung bill gộp từ 21:35")
    expect(mergedText(merge({ payerTableLabel: "Social · Nam" }), "7")).toBe("Đã gộp vào bill Social · Nam lúc 21:35")
    const html = renderToStaticMarkup(
      <MergedNote merge={merge()} visitId="7" busy={false} onOpen={() => {}} onRemove={() => {}} />,
    )
    expect(html).toContain("Mở bill gộp")
    expect(html).toContain("Bỏ gộp")
  })

  it("bàn có món mới thì nhắc một lần cho cả bàn, dù bàn có hai bill trong nhóm", () => {
    const seats = mergeSeats(paper)
    expect(seats.map((seat) => [seat.tableLabel, seat.newItemCount])).toEqual([
      ["B6", 0],
      ["B7", 2],
    ])
    const html = renderToStaticMarkup(
      <NewItemsPrompt seat={seats[1]!} busy={false} onAdd={() => {}} onDismiss={() => {}} />,
    )
    expect(html).toContain("B7 có 2 món mới")
    expect(html).toContain("Gộp thêm 165.000đ")
    expect(html).toContain("Để B7 tự trả")
  })

  it("chỉ gộp được bàn khác, còn món chưa thu và chưa ở bill gộp nào", () => {
    const row = (visitId: string, patch: Partial<PayBillSummary> = {}) =>
      ({ ...place, visitId, dueVnd: 100_000, ...patch }) as PayBillSummary
    const rows = [row("6"), row("7"), row("8", { dueVnd: 0 }), row("9", { merge: merge() })]
    expect(mergeableSessions(rows, "6").map((s) => s.visitId)).toEqual(["7"])
    expect(canJoin(rows[3]!)).toBe(false)
  })

  it("bill đang gộp thì không thu lẻ được; món gọi thêm của bàn đó thì thu riêng được", () => {
    const merged = bill({ merge: merge() })
    expect(isCollectionLocked(merged)).toBe(true)
    expect(isCollectionLocked(bill({ merge: merge({ status: "DISSOLVED" }) }))).toBe(false)
    expect(targetLock(collectTarget(session({ bills: [merged] }), undefined))).toBe("Đã gộp, thu ở bill gộp")
    expect(needsPreview(session({ bills: [merged], unbilledLineCount: 1 }))).toBe(true)
  })

  it("đang gộp thì không tách, không gộp tiếp từ bàn này; hết món thì không có gì để tách", () => {
    expect(billToolsFor(session())).toBe(true)
    expect(billToolsFor(session({ bills: [bill({ merge: merge() })] }))).toBe(false)
    expect(billToolsFor(session({ bills: [bill({ billStatus: "PAID", status: "PAID" })] }))).toBe(false)
  })

  it("thu đúng tờ người thu chọn khi bàn có hai tờ sau khi tách", () => {
    const two = session({ bills: [bill({ isSplit: true }), bill({ billId: 61, billCode: "B61" })] })
    expect(collectTarget(two, undefined)).toMatchObject({ bill: { billCode: "B60" }, later: 1 })
    expect(collectTarget(two, undefined, "B61")).toMatchObject({ bill: { billCode: "B61" }, later: 1 })
  })
})

describe("thu xong một tờ thì đi đâu", () => {
  const unpaid = (patch: Partial<PayBill>, later: number) => ({ kind: "bill" as const, bill: bill(patch), later })
  it("tờ tách thu xong thì về sơ đồ dù bàn còn món: khách ở lại trả sau", () =>
    expect(hasNextBill(unpaid({ isSplit: true }, 1))).toBe(false))
  it("tờ thường mà bàn còn tờ khác thì ở lại thu tiếp", () => {
    expect(hasNextBill(unpaid({}, 1))).toBe(true)
    expect(hasNextBill(unpaid({}, 0))).toBe(false)
    expect(hasNextBill(null)).toBe(false)
  })
})

describe("tờ tách chưa thu", () => {
  it("màn tách ghi tờ nào đang chờ khách trả và cho bỏ tách từng tờ", () => {
    const html = renderToStaticMarkup(
      <UnpaidSplits
        bills={[{ billId: 9, billCode: "B9", totalVnd: 51_000, note: "Khách A" }]}
        busy={false}
        onUndo={() => undefined}
      />,
    )
    expect(html).toContain("B9 · Khách A")
    expect(html).toContain('aria-label="Bỏ tách bill B9"')
  })

  it("tính lại: nói đúng bill nào đổi, bill nào giữ nguyên", () => {
    expect(recalculatedText("B9", { billCode: "B9", dueVnd: 51_000 })).toBe(
      "Bill tách B9 giữ nguyên. Món vừa trả đã trừ vào phần còn lại của bàn.",
    )
    expect(recalculatedText("B9", { billCode: "B11", dueVnd: 51_000 })).toContain("Đã thay bill B9 bằng B11")
    expect(recalculatedText("B9", null)).toContain("không còn gì để thu")
  })
})

describe("bill gộp: bàn nào giữ lại", () => {
  it("bàn còn món mới luôn gửi khách còn ngồi, dù món đó vừa thu hoặc trả ở máy khác", () => {
    const seat = (visitId: number, newItemCount: number) => ({
      visitId,
      tableLabel: `B${visitId}`,
      newItemCount,
      newTotalVnd: 0,
    })
    expect(keptVisitIds([seat(6, 0), seat(7, 2), seat(8, 0)], [8])).toEqual([7, 8])
  })
})

describe("lịch sử bill của bàn", () => {
  it("ghi bàn nào, bill thứ mấy, ai thu, lúc nào, cách nào, tách hay gộp", () => {
    const paid = bill({
      billStatus: "PAID",
      status: "PAID",
      isSplit: true,
      splitNote: "hai bạn về trước",
      paidAt: "21:45",
      paidBy: "Thu ngân Hoa",
      settledPayment: { method: "CASH" } as PayBill["settledPayment"],
      merge: merge({ status: "COLLECTED" }),
    })
    const html = renderToStaticMarkup(<BillFacts bill={paid} bills={[bill({ billCode: "B59" }), paid]} />)
    for (const text of [
      "Bill thứ 2 của bàn B6",
      "Bill tách: hai bạn về trước",
      "Thu lúc 21:45 · Thu ngân Hoa · Tiền mặt",
      "Gộp lúc 21:35 · Lan, bàn B6 trả",
    ])
      expect(html).toContain(text)
  })
})

describe("màn Thu ngân", () => {
  function screen(features: Partial<PaymentFeatures>, data: SessionBills, step?: string): string {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(paymentFeaturesKey, { ...PAYMENT_FEATURES_OFF, ...features })
    client.setQueryData(["payment-session-bills", "6"], data)
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <PaymentFlowWorkspace
            visitIdParam="6"
            stepParam={step}
            api={{} as PaymentApi}
            isOfflineOverride={false}
            accessOverride={{ role: "CASHIER", canCollect: true }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }
  const quick = { quickCollect: true }
  const splitOnly = session({ bills: [bill({ isSplit: true })] })

  it.each([
    ["màn cũ", {}],
    ["thu nhanh", quick],
  ])("%s: tắt công tắc thì không có nút nào mới; bật thì có Tách bill và Gộp bill", (_name, base) => {
    const off = screen(base, session())
    expect(off).not.toMatch(/Tách bill|Gộp bill|Khách còn ngồi/)
    const on = screen({ ...base, splitMerge: true }, session())
    expect(on).toContain("Tách bill")
    expect(on).toContain("Gộp bill")
  })

  it.each([
    ["chọn cách trả", {}, "method"],
    ["tiền mặt", {}, "cash"],
    ["chuyển khoản", {}, "qr"],
    ["thu nhanh", quick, undefined],
  ])("%s: thu bill tách thì hỏi khách còn ngồi, chọn sẵn", (_name, base, step) => {
    const features = { ...base, splitMerge: true }
    expect(screen(features, splitOnly, step)).toMatch(/aria-pressed="true"[^>]*>Khách còn ngồi/)
    expect(screen(features, session(), step)).not.toContain("Khách còn ngồi")
  })

  it.each([
    ["màn cũ", {}],
    ["thu nhanh", quick],
  ])("%s: bill đã gộp thì chỉ đường sang bill gộp, không thu lẻ", (_name, base) => {
    const html = screen(
      { ...base, splitMerge: true },
      session({ bills: [bill({ merge: merge({ payerVisitId: 5, payerTableLabel: "B5" }) })] }),
    )
    expect(html).toContain("Đã gộp vào bill bàn B5 lúc 21:35")
    expect(html).toContain("Mở bill gộp")
    expect(html).not.toMatch(/Giữ để thu/)
  })

  it("tắt công tắc thì gõ thẳng địa chỉ màn tách cũng về chi tiết bàn", () => {
    expect(screen({}, session(), "split")).not.toContain("Trả bây giờ")
    expect(screen({ splitMerge: true }, session(), "split")).toContain("Tách bill")
  })
})
