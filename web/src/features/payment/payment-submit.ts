import { isApiError, newIdempotencyKey } from "@/services"
import { fmtTime } from "@/lib/time"
import {
  isCollectionLocked,
  type PayBill,
  type PaymentApi,
  type PaymentMethod,
  type Receipt,
  type TransferOptions,
} from "@/services/payment"
import type { PaymentErrorState } from "./pay-actions"

export interface IdempotencySlot {
  key: string
  signature: string
}

/** Không biết máy chủ đã ghi hay chưa: giữ nguyên khoá để lần bấm sau không ghi thành khoản thứ hai. */
export function isOutcomeUnknown(err: unknown): boolean {
  return isApiError(err) && (err.code === "NETWORK_ERROR" || [0, 500, 502, 503, 504].includes(err.status))
}

export function toPaymentError(err: unknown): PaymentErrorState {
  if (isApiError(err)) {
    if (isOutcomeUnknown(err)) return { kind: "net", message: err.message }
    if (err.code === "BILL_ALREADY_PAID") {
      const { paidBy, paidAt } = err.details
      return {
        kind: "dup",
        message: err.message,
        confirmedBy: typeof paidBy === "string" ? paidBy : undefined,
        confirmedAt: typeof paidAt === "string" ? fmtTime(new Date(paidAt)) : undefined,
      }
    }
    if (err.code === "DUPLICATE_PAYMENT") {
      return {
        kind: "dup",
        message: err.message,
        confirmedBy: typeof err.details.confirmedBy === "string" ? err.details.confirmedBy : undefined,
        confirmedAt: typeof err.details.confirmedAt === "string" ? err.details.confirmedAt : undefined,
      }
    }
    // BILL_NOT_PAYABLE: máy khác vừa tính lại, bill này đã được thay bằng bill mới.
    if (["VERSION_CONFLICT", "BILL_LINES_CHANGED", "BILL_NOT_PAYABLE", "BILL_TOTAL_CHANGED"].includes(err.code)) {
      return { kind: "conflict", message: err.message }
    }
    return { kind: "other", message: err.message }
  }
  return { kind: "other", message: err instanceof Error ? err.message : "Đã có lỗi xảy ra." }
}

/**
 * Shared synchronous-guarded confirm submitter used by PaymentFlowWorkspace
 * and covered directly by unit tests.
 */
export async function submitPaymentConfirm(params: {
  api: Pick<PaymentApi, "confirmCash" | "confirmTransfer">
  bill: PayBill | undefined
  canCollect: boolean
  method: PaymentMethod
  givenVnd?: number
  transfer?: TransferOptions
  /** Bill tách: khách còn ngồi hay trả bàn. Vắng với bill thường. */
  keepSeated?: boolean
  busy: boolean
  inFlightRef: { current: boolean }
  idempotencyKeyRef: { current: IdempotencySlot | null }
  setBusy: (busy: boolean) => void
  setPayError: (err: PaymentErrorState | null) => void
  setReceipt: (rc: Receipt) => void
  invalidate: () => Promise<void>
  onSuccess: (rc: Receipt) => void | Promise<void>
}): Promise<Receipt | null> {
  const {
    api: payApi,
    bill,
    canCollect,
    method,
    givenVnd = 0,
    transfer,
    keepSeated,
    busy,
    inFlightRef,
    idempotencyKeyRef,
    setBusy,
    setPayError,
    setReceipt,
    invalidate,
    onSuccess,
  } = params
  // Synchronous in-flight guard prevents duplicate submissions on fast double clicks.
  if (inFlightRef.current || busy) return null
  if (!bill || isCollectionLocked(bill) || bill.needsRecalculation || !canCollect) return null

  inFlightRef.current = true
  setBusy(true)
  setPayError(null)
  const normalizedGiven = method === "CASH" ? givenVnd : 0
  const seated = keepSeated === undefined ? null : { keepSeated }
  const options = method === "CASH" ? seated : transfer || seated ? { ...transfer, ...seated } : null
  // Đổi tài khoản, lý do, số tiền nhận hay lựa chọn khách còn ngồi là một yêu cầu khác nên phải có khoá khác.
  const signature = `${bill.visitId}:${bill.billCode}:${method}:${normalizedGiven}:${bill.version}:${options ? JSON.stringify(options) : ""}`
  const key = idempotencyKeyRef.current?.signature === signature ? idempotencyKeyRef.current.key : newIdempotencyKey()
  idempotencyKeyRef.current = { key, signature }

  try {
    const rc =
      method === "CASH"
        ? await payApi.confirmCash(
            bill.visitId,
            normalizedGiven,
            bill.version,
            key,
            bill.billCode,
            ...(seated ? [seated] : []),
          )
        : await payApi.confirmTransfer(
            bill.visitId,
            true,
            bill.version,
            key,
            bill.billCode,
            ...(options ? [options] : []),
          )
    idempotencyKeyRef.current = null
    setReceipt(rc)
    await invalidate()
    await onSuccess(rc)
    return rc
  } catch (err) {
    const parsed = toPaymentError(err)
    setPayError(parsed)
    if (parsed.kind !== "net") {
      idempotencyKeyRef.current = null
    }
    if (parsed.kind === "dup" || parsed.kind === "conflict") {
      await invalidate()
    }
    return null
  } finally {
    inFlightRef.current = false
    setBusy(false)
  }
}
