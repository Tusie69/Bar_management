import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { ApiError } from "@/services"
import type { PayBill, Receipt } from "@/services/payment"
import { MethodActionPane, QrActionPane, SuccessView } from "./pay-actions"
import { submitPaymentConfirm, type IdempotencySlot } from "./payment-submit"
import { EMPTY_TRANSFER_PROOF, SettledPaymentNote, transferProofIssue, transferProofOptions } from "./transfer-proofs"

const qr = (accountName: string) => ({
  provider: "VIETQR" as const,
  payload: "000201",
  transferNote: "21GAM B1",
  beneficiary: { bankBin: "970415", accountNumber: "•••2222", accountName },
  isDemo: false,
  amountVnd: 108_000,
})
const bill = (patch: Partial<PayBill> = {}) =>
  ({
    billId: 5,
    billCode: "B1",
    venueName: "MID9",
    visitId: "7",
    sessionCode: "S-0007",
    code: "A1",
    tables: ["A1"],
    status: "AWAITING_PAYMENT",
    billStatus: "UNPAID",
    lines: [],
    subtotalVnd: 100_000,
    vatVnd: 8_000,
    preRoundVnd: 108_000,
    roundingVnd: 0,
    dueVnd: 108_000,
    vatLabel: "VAT 8%",
    version: 1,
    openedAt: "19:00",
    waiterName: "Minh",
    guests: 2,
    roundCount: 1,
    qr: qr("CHINH"),
    ...patch,
  }) as PayBill

const pane = (b: PayBill) =>
  renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement(QrActionPane, {
        bill: b,
        busy: false,
        error: null,
        onCheckTransfer: async () => ({ found: false }),
        onConfirmManual: () => undefined,
        onToList: () => undefined,
      }),
    ),
  )

describe("Đợt 3 — chuyển khoản", () => {
  it("chỉ hiện nút đổi tài khoản khi quán đã khai tài khoản dự phòng", () => {
    expect(pane(bill())).not.toContain("Tài khoản dự phòng")
    expect(pane(bill({ backupQr: null }))).not.toContain("Tài khoản dự phòng")
    expect(pane(bill({ backupQr: qr("DU PHONG") }))).toContain("Tài khoản dự phòng")
  })

  it("quán chỉ bật két: không bắt ảnh, nhưng chuyển thừa vẫn phải nhập đủ số", () => {
    expect(transferProofIssue(EMPTY_TRANSFER_PROOF, 108_000, false)).toBeNull()
    expect(transferProofIssue({ ...EMPTY_TRANSFER_PROOF, overpaidOpen: true }, 108_000, false)).not.toBeNull()
  })

  it("chỉ có tài khoản dự phòng thì vẫn thu chuyển khoản được, vào tài khoản đó", () => {
    const only = bill({ qr: null, backupQr: qr("DU PHONG") })
    const method = renderToStaticMarkup(
      createElement(MethodActionPane, {
        bill: only,
        onSelectCash: () => undefined,
        onSelectQr: () => undefined,
      } as never),
    )
    expect(method).not.toContain("chưa khai")
    expect(pane(only)).toContain("Nhận vào DU PHONG")
  })

  it("thiếu ảnh và thiếu lý do thì chưa xác nhận được", () => {
    expect(transferProofIssue(EMPTY_TRANSFER_PROOF, 108_000)).toContain("Lưu ảnh")
    expect(transferProofIssue({ ...EMPTY_TRANSFER_PROOF, skipReason: " a " }, 108_000)).toContain("lý do")
    expect(transferProofIssue({ ...EMPTY_TRANSFER_PROOF, proofCount: 1 }, 108_000)).toBeNull()
    const skipped = { ...EMPTY_TRANSFER_PROOF, skipReason: " Máy hết pin " }
    expect(transferProofIssue(skipped, 108_000)).toBeNull()
    expect(transferProofOptions(skipped)).toEqual({ proofSkipReason: "Máy hết pin" })
  })

  it("chuyển thừa: phải nhập số đã nhận, và không được ít hơn bill", () => {
    const open = { ...EMPTY_TRANSFER_PROOF, proofCount: 1, overpaidOpen: true }
    expect(transferProofIssue(open, 108_000)).toContain("Nhập số tiền")
    expect(transferProofIssue({ ...open, receivedVnd: 100_000 }, 108_000)).toContain("chưa đủ")
    const over = { ...open, receivedVnd: 150_000 }
    expect(transferProofIssue(over, 108_000)).toBeNull()
    expect(transferProofOptions(over)).toEqual({ receivedAmountVnd: 150_000 })
  })

  it("gửi lại cùng lựa chọn dùng lại khoá; đổi tài khoản thì khoá khác", async () => {
    const confirmTransfer = vi.fn().mockRejectedValue(new ApiError(502, "BAD_GATEWAY", "x"))
    const slot: { current: IdempotencySlot | null } = { current: null }
    const submit = (transfer?: { account: "BACKUP" }) =>
      submitPaymentConfirm({
        api: { confirmCash: vi.fn(), confirmTransfer } as never,
        bill: bill(),
        canCollect: true,
        method: "TRANSFER",
        transfer,
        busy: false,
        inFlightRef: { current: false },
        idempotencyKeyRef: slot,
        setBusy: () => undefined,
        setPayError: () => undefined,
        setReceipt: () => undefined,
        invalidate: async () => undefined,
      } as never)
    await submit()
    await submit()
    await submit({ account: "BACKUP" })
    const keys = confirmTransfer.mock.calls.map((call) => call[3] as string)
    expect(keys[0]).toBe(keys[1])
    expect(keys[2]).not.toBe(keys[0])
    // Không chọn gì thêm thì gọi đúng như trước đợt 3.
    expect(confirmTransfer.mock.calls[0]).toHaveLength(5)
    expect(confirmTransfer.mock.calls[2]![5]).toEqual({ account: "BACKUP" })
  })

  it("biên nhận ghi tài khoản dự phòng và số tiền mặt phải trả lại", () => {
    const receipt = {
      billCode: "B1",
      visitId: "7",
      code: "A1",
      tables: ["A1"],
      method: "TRANSFER",
      manual: true,
      backupAccount: true,
      overpaidVnd: 42_000,
      givenVnd: 108_000,
      changeVnd: 0,
      preRoundVnd: 108_000,
      dueVnd: 108_000,
      confirmedAt: "21:40",
      confirmedBy: "Hà",
    } as unknown as Receipt
    const html = renderToStaticMarkup(createElement(SuccessView, { receipt, onToList: () => undefined } as never))
    expect(html).toContain("tài khoản dự phòng")
    expect(html).toContain("42.000")
    expect(html).not.toContain("hệ thống đã xác nhận")
  })

  it("bill đã thu ghi tiền vào tài khoản nào; bill cũ không có thông tin thì không hiện gì", () => {
    const settled = {
      paymentId: 1,
      method: "BANK_TRANSFER" as const,
      receivingAccount: "BACKUP" as const,
      accountNumberMasked: "•••7777",
      accountName: "DU PHONG",
      overpaidVnd: 0,
      proofCount: 0,
      proofSkipReason: "Máy hết pin",
    }
    const note = (patch: object) =>
      renderToStaticMarkup(
        createElement(SettledPaymentNote, { bill: bill({ settledPayment: { ...settled, ...patch } }) }),
      )
    expect(note({})).toContain("Tài khoản dự phòng · •••7777 · không có ảnh: Máy hết pin")
    expect(note({ receivingAccount: null })).toBe("")
  })
})
