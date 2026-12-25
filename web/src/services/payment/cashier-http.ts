/**
 * Đợt 3 — các API tiền mới của Thu ngân. Mỗi tính năng có công tắc riêng theo quán và mặc định tắt; bản mô phỏng không
 * có máy chủ nên coi như tắt hết.
 */
import { httpClient } from "@/services"
import { requireHttp, type PaymentMethod, type ReceivingAccount } from "./bills-http-client"

export interface PaymentFeatures {
  transferProof: boolean
  voidPaid: boolean
  cashDrawer: boolean
}

export const PAYMENT_FEATURES_OFF: PaymentFeatures = {
  transferProof: false,
  voidPaid: false,
  cashDrawer: false,
}

export async function fetchPaymentFeatures(): Promise<PaymentFeatures> {
  if (!httpClient) return PAYMENT_FEATURES_OFF
  return { ...PAYMENT_FEATURES_OFF, ...(await httpClient.get<Partial<PaymentFeatures>>("/settings/payment-features")) }
}

export async function updatePaymentFeatures(input: Partial<PaymentFeatures>): Promise<void> {
  await requireHttp().put("/settings/payment-features", input)
}

/* ---------------------------- ảnh chuyển khoản ---------------------------- */

export interface TransferProof {
  id: number
  billId: number
  uploadedBy: string
  uploadedAt: string
}

export async function fetchTransferProofs(billId: number): Promise<TransferProof[]> {
  return (await requireHttp().get<{ proofs: TransferProof[] }>(`/bills/${billId}/proofs`)).proofs
}

export async function addTransferProof(billId: number, dataBase64: string): Promise<TransferProof[]> {
  return (
    await requireHttp().post<{ proofs: TransferProof[] }>(
      `/bills/${billId}/proofs`,
      { dataBase64 },
      { timeoutMs: 60_000 },
    )
  ).proofs
}

/** Địa chỉ `data:` của ảnh, dùng thẳng cho thẻ `img`. */
export async function fetchTransferProofImage(billId: number, proofId: number): Promise<string> {
  const { proof } = await requireHttp().get<{ proof: { contentType: string; dataBase64: string } }>(
    `/bills/${billId}/proofs/${proofId}`,
  )
  return `data:${proof.contentType};base64,${proof.dataBase64}`
}

/* --------------------------- tài khoản dự phòng --------------------------- */

export interface BackupAccountView {
  bankBin: string
  accountNumberMasked: string
  accountName: string
  isDemo: boolean
}

export interface BackupAccountInput {
  bankBin: string
  /** Vắng = giữ số đang lưu. */
  accountNumber?: string
  accountName: string
  isDemo: boolean
}

export async function fetchBackupAccount(): Promise<BackupAccountView | null> {
  if (!httpClient) return null
  return (await httpClient.get<{ account: BackupAccountView | null }>("/settings/backup-payment-account")).account
}

export async function updateBackupAccount(account: BackupAccountInput | null): Promise<void> {
  await requireHttp().put("/settings/backup-payment-account", { account })
}

/* ------------------------------ huỷ bill đã thu ----------------------------- */

export type RefundMethod = "CASH" | "BANK_TRANSFER" | "CARD" | "DEBT_CANCEL"

export const METHOD_TEXT: Record<PaymentMethod, string> = {
  CASH: "Tiền mặt",
  BANK_TRANSFER: "Chuyển khoản",
  CREDIT: "Ghi nợ",
}

export const REFUND_TEXT: Record<RefundMethod, string> = {
  CASH: "Hoàn tiền mặt",
  BANK_TRANSFER: "Hoàn chuyển khoản",
  CARD: "Hoàn trên máy thẻ",
  DEBT_CANCEL: "Xoá khoản nợ",
}

export interface BillVoid {
  billId: number
  billCode: string
  refundMethod: RefundMethod
  refundAmountVnd: number
  reason: string
  voidedBy: string
  voidedAt: string
}

export interface SettledBill {
  billId: number
  billCode: string
  visitId: number
  tableLabel: string
  totalVnd: number
  method: PaymentMethod
  receivingAccount: ReceivingAccount | null
  paidAt: string
  paidBy: string
  void: BillVoid | null
}

export interface SettledBills {
  businessDate: string
  currentBusinessDate: string
  canVoid: boolean
  items: SettledBill[]
}

export async function fetchSettledBills(businessDate?: string): Promise<SettledBills> {
  return requireHttp().get(`/bills/settled${businessDate ? `?businessDate=${encodeURIComponent(businessDate)}` : ""}`)
}

export async function voidBill(
  billId: number,
  input: { refundMethod: RefundMethod; reason: string },
  idempotencyKey: string,
): Promise<BillVoid> {
  return (await requireHttp().post<{ void: BillVoid }>(`/bills/${billId}/void`, { ...input, idempotencyKey })).void
}

/* -------------------------------- két tiền mặt ------------------------------- */

export interface CashExpense {
  id: number
  categoryCode: string
  categoryLabel: string
  amountVnd: number
  reason: string
  recordedBy: string
  recordedAt: string
  voided: { by: string; at: string; reason: string } | null
}

export interface CashShift {
  id: number
  businessDate: string
  status: "OPEN" | "COUNTED" | "RECEIVED"
  openingVnd: number
  openedBy: string
  openedAt: string
  cashInVnd: number
  /** Phần của `cashInVnd` thu cho bill của ca trước. */
  cashInForEarlierVnd: number
  refundVnd: number
  overpaidReturnedVnd: number
  expenseVnd: number
  expectedVnd: number
  countedVnd: number | null
  differenceVnd: number | null
  differenceReason: string | null
  countedBy: string | null
  countedByUserId: number | null
  countedAt: string | null
  receivedBy: string | null
  receivedAt: string | null
  expenses: CashExpense[]
}

export interface CashDrawer {
  businessDate: string
  current: CashShift | null
  awaitingReceipt: CashShift[]
  lastCountedVnd: number | null
  /** Tiền mặt ca này thu lúc chưa mở két. */
  outsideDrawer: { count: number; amountVnd: number }
  categories: { code: string; label: string }[]
}

export async function fetchCashDrawer(): Promise<CashDrawer> {
  return requireHttp().get("/cash-drawer")
}

const postShift = async (path: string, body: object, idempotencyKey: string): Promise<CashShift> =>
  (await requireHttp().post<{ shift: CashShift }>(`/cash-drawer/shifts${path}`, { ...body, idempotencyKey })).shift

export const openCashShift = (input: { openingVnd: number }, key: string) => postShift("", input, key)

export const recordCashExpense = (
  { shiftId, ...input }: { shiftId: number; categoryCode: string; amountVnd: number; reason: string },
  key: string,
) => postShift(`/${shiftId}/expenses`, input, key)

export const voidCashExpense = (
  { shiftId, expenseId, reason }: { shiftId: number; expenseId: number; reason: string },
  key: string,
) => postShift(`/${shiftId}/expenses/${expenseId}/void`, { reason }, key)

export const countCashShift = (
  { shiftId, ...input }: { shiftId: number; countedVnd: number; reason?: string },
  key: string,
) => postShift(`/${shiftId}/count`, input, key)

export const receiveCashShift = ({ shiftId }: { shiftId: number }, key: string) =>
  postShift(`/${shiftId}/receive`, {}, key)
