/**
 * Xuất hóa đơn rồi ghi nhận tiền trong một lần giữ.
 *
 * Mỗi bước giữ khóa chống trùng của mình tới khi biết chắc kết quả, nên mất mạng ở bất cứ chỗ nào rồi giữ lại vẫn là
 * một hóa đơn và một khoản thu.
 */
import { isOutcomeUnknown, submitPaymentConfirm, toPaymentError, type IdempotencySlot } from "../payment/payment-submit"
import type { PaymentErrorState } from "../payment/pay-actions"
import type { PayBill, PaymentApi, Receipt, TransferOptions } from "@/services/payment"
import type { CollectTarget } from "./quick-collect-model"

export type CollectInput = (
  { method: "CASH"; givenVnd: number } | { method: "TRANSFER"; transfer?: TransferOptions }
) & {
  /** Chỉ với bill tách. */
  keepSeated?: boolean
}

export interface CollectorDeps {
  api: Pick<PaymentApi, "issueInvoice" | "confirmCash" | "confirmTransfer" | "recalculateBill">
  newKey: () => string
  setBusy: (busy: boolean) => void
  setProblem: (problem: PaymentErrorState | null) => void
  /** Tải lại số liệu tiền của bàn. */
  refresh: () => Promise<void>
}

type Payable = Extract<CollectTarget, { kind: "bill" | "unbilled" }>

export function createCollector(deps: CollectorDeps) {
  let running = false
  let billSlot: IdempotencySlot | null = null
  const paySlot: { current: IdempotencySlot | null } = { current: null }

  const billKey = (signature: string) => {
    if (billSlot?.signature !== signature) billSlot = { key: deps.newKey(), signature }
    return billSlot.key
  }

  /** Một việc một lúc: cú giữ thứ hai trong lúc đang ghi không làm gì. */
  async function exclusive<T>(work: () => Promise<T | null>): Promise<T | null> {
    if (running) return null
    running = true
    deps.setBusy(true)
    deps.setProblem(null)
    try {
      return await work()
    } finally {
      running = false
      deps.setBusy(false)
    }
  }

  /** Thao tác trên tờ hóa đơn. Máy chủ từ chối thì tải lại để người thu thấy số mới. */
  async function onBill<T>(signature: string, run: (key: string) => Promise<T>): Promise<T | null> {
    try {
      const result = await run(billKey(signature))
      billSlot = null
      return result
    } catch (error) {
      deps.setProblem(toPaymentError(error))
      if (!isOutcomeUnknown(error)) {
        billSlot = null
        await deps.refresh()
      }
      return null
    }
  }

  async function issued(target: Payable): Promise<PayBill | null> {
    if (target.kind === "bill") return target.bill
    const { visitId, version, dueVnd } = target.preview
    return onBill(`issue:${visitId}:${version}:${dueVnd}`, (key) =>
      deps.api.issueInvoice(visitId, version, key, dueVnd),
    )
  }

  return {
    /** Có hóa đơn để thu: tờ đang có, hoặc xuất ngay tờ mới đúng bằng tổng đang hiện. */
    issue: (target: Payable): Promise<PayBill | null> =>
      exclusive(async () => {
        const bill = await issued(target)
        if (bill && target.kind === "unbilled") await deps.refresh()
        return bill
      }),

    /** `onPaid` chạy ngay khi máy chủ ghi xong, trước lúc tải lại số liệu. */
    collect: (target: Payable, input: CollectInput, onPaid: (receipt: Receipt) => void): Promise<Receipt | null> =>
      exclusive(async () => {
        const bill = await issued(target)
        if (!bill) return null
        let paid = false
        const receipt = await submitPaymentConfirm({
          api: deps.api,
          bill,
          canCollect: true,
          method: input.method,
          ...(input.method === "CASH" ? { givenVnd: input.givenVnd } : { transfer: input.transfer }),
          keepSeated: input.keepSeated,
          busy: false,
          inFlightRef: { current: false },
          idempotencyKeyRef: paySlot,
          setBusy: () => {},
          setPayError: deps.setProblem,
          setReceipt: () => {
            paid = true
          },
          invalidate: async () => {
            if (!paid) await deps.refresh()
          },
          onSuccess: onPaid,
        })
        // Thu xong thì tải lại; hỏng sau khi đã xuất hóa đơn cũng phải tải lại, vì bàn giờ có tờ chờ thu.
        if (paid || target.kind === "unbilled") await deps.refresh()
        return receipt
      }),

    recalculate: (bill: PayBill): Promise<{ bill: PayBill | null } | null> =>
      exclusive(async () => {
        const { billId } = bill
        const { recalculateBill } = deps.api
        if (billId === undefined || !recalculateBill) return null
        const next = await onBill(`recalculate:${billId}`, async (key) => ({
          bill: await recalculateBill(billId, key),
        }))
        if (next) await deps.refresh()
        return next
      }),
  }
}

export type Collector = ReturnType<typeof createCollector>
