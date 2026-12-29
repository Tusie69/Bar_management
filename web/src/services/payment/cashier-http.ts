/**
 * Đợt 3 — các API tiền mới của Thu ngân. Mỗi tính năng có công tắc riêng theo quán và mặc định tắt; bản mô phỏng không
 * có máy chủ nên coi như tắt hết.
 */
import { httpClient } from "@/services"
import { requireHttp, type BillQr, type PaymentMethod, type ReceivingAccount } from "./bills-http-client"
import { acknowledgingPending } from "./pending-acknowledgement"

export interface PaymentFeatures {
  transferProof: boolean
  voidPaid: boolean
  cashDrawer: boolean
  credit: boolean
  groupCollect: boolean
  card: boolean
  /** Thu nhanh một màn. */
  quickCollect: boolean
  /** Gộp và tách bill. */
  splitMerge: boolean
}

export const PAYMENT_FEATURES_OFF: PaymentFeatures = {
  transferProof: false,
  voidPaid: false,
  cashDrawer: false,
  credit: false,
  groupCollect: false,
  card: false,
  quickCollect: false,
  splitMerge: false,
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
  CARD: "Thẻ",
}

export const REFUND_TEXT: Record<RefundMethod, string> = {
  CASH: "Hoàn tiền mặt",
  BANK_TRANSFER: "Hoàn chuyển khoản",
  CARD: "Hoàn trên máy thẻ",
  DEBT_CANCEL: "Xoá khoản nợ",
}

/** Dạng ngắn, để ghép vào câu hoặc làm nhãn nút. */
export const REFUND_SHORT_TEXT: Record<RefundMethod, string> = {
  CASH: "Tiền mặt",
  BANK_TRANSFER: "Chuyển khoản",
  CARD: "Máy thẻ",
  DEBT_CANCEL: "Giảm nợ",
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
  cardReference?: string | null
  /** Có khi bill thu chung với bill khác; chỉ huỷ được cả lần thu. */
  groupId?: number | null
  void: BillVoid | null
  /** Đợt 4: hoàn tiền từng món. `totalVnd` vẫn là số lúc thu. Vắng ở máy chủ cũ. */
  refunds?: BillRefund[]
  refundedVnd?: number
}

export interface SettledBills {
  businessDate: string
  currentBusinessDate: string
  canVoid: boolean
  /** Đợt 4: quản lý, ở quán bật leader duyệt đơn. Vắng ở máy chủ cũ. */
  canRefund?: boolean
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

/* --------------------------- hoàn tiền từng món --------------------------- */

/** Món đã pha hoặc đã mở thì khách vẫn trả, nên không có ở đây. */
export type RefundKind = "NOT_MADE" | "UNOPENED" | "VENUE_FAULT"

export interface BillRefund {
  id: number
  billId: number
  billCode: string
  /** Ca đang chạy lúc hoàn, có thể sau ngày của bill. */
  businessDate: string
  method: RefundMethod
  amountVnd: number
  reason: string
  refundedBy: string
  refundedAt: string
  items: {
    orderLineId: number
    itemName: string
    variantDisplayName: string
    quantity: number
    returnKind: RefundKind
  }[]
}

export interface RefundOptionItem {
  orderLineId: number
  itemName: string
  variantDisplayName: string
  note: string | null
  orderRound: number
  unitCode: string
  unitPriceVnd: number
  /** Số còn hoàn được ở chính bill này. */
  quantity: number
  ticketStatus: "SUBMITTED" | "ACCEPTED" | "PREPARING" | "READY" | "COLLECTED" | null
}

export interface RefundOptions {
  billId: number
  billCode: string
  /** Khách còn đang trả bao nhiêu, đã trừ các lần hoàn trước. */
  netTotalVnd: number
  methods: RefundMethod[]
  items: RefundOptionItem[]
}

export interface RefundItemInput {
  orderLineId: number
  quantity: number
  returnKind: RefundKind
  confirmMismatch?: boolean
}

export interface RefundPreview {
  amountVnd: number
  keptTotalVnd: number
  methods: RefundMethod[]
}

export async function fetchRefundOptions(billId: number): Promise<RefundOptions> {
  return (await requireHttp().get<{ options: RefundOptions }>(`/bills/${billId}/refund-options`)).options
}

export async function previewItemRefund(billId: number, items: RefundItemInput[]): Promise<RefundPreview> {
  return (await requireHttp().post<{ preview: RefundPreview }>(`/bills/${billId}/refunds/preview`, { items })).preview
}

export async function refundBillItems(
  billId: number,
  /** `expectedAmountVnd` là số người bấm đang nhìn; khác số thật thì máy chủ từ chối. */
  input: { items: RefundItemInput[]; method: RefundMethod; reason: string; expectedAmountVnd: number },
  idempotencyKey: string,
): Promise<BillRefund> {
  return (await requireHttp().post<{ refund: BillRefund }>(`/bills/${billId}/refunds`, { ...input, idempotencyKey }))
    .refund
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
  /** Khách trả nợ cũ bằng tiền mặt. */
  debtRepaidVnd: number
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

/* ----------------------------------- ghi nợ ---------------------------------- */

export interface DebtPayment {
  id: number
  method: PaymentMethod
  cardReference?: string | null
  amountVnd: number
  businessDate: string
  collectedBy: string
  collectedAt: string
  voided: { by: string; at: string; reason: string } | null
}

export interface Debt {
  id: number
  billCode: string
  businessDate: string
  customerName: string
  phoneLast3: string
  /** Cùng số điện thoại thì cùng khoá. */
  customerKey: string
  referrerId: number
  referrerLabel: string
  amountVnd: number
  repaidVnd: number
  remainingVnd: number
  status: "OPEN" | "PAID" | "CANCELLED"
  recordedBy: string
  recordedAt: string
  overLimitVnd: number | null
  approvedBy: string | null
  approvalReason: string | null
  payments: DebtPayment[]
}

export interface DebtStaff {
  referrerId: number
  label: string
  isActive: boolean
  /** `null` = chưa khai, chưa đứng ra được. */
  limitVnd: number | null
  outstandingVnd: number
  overLimit: boolean
}

export interface DebtRequest {
  id: number
  billId: number
  billCode: string
  referrerId: number
  referrerLabel: string
  amountVnd: number
  reason: string
  status: "PENDING" | "APPROVED"
  requestedBy: string
  requestedAt: string
}

export interface DebtBook {
  canApprove: boolean
  staff: DebtStaff[]
  debts: Debt[]
  requests: DebtRequest[]
}

export async function fetchDebtBook(): Promise<DebtBook> {
  return requireHttp().get("/debts")
}

export async function payByCredit(
  {
    billId,
    keepSeated,
    ...credit
  }: {
    billId: number
    referrerId: number
    customerName: string
    phoneNumber: string
    overLimitReason?: string
    keepSeated?: boolean
  },
  idempotencyKey: string,
): Promise<void> {
  await acknowledgingPending(idempotencyKey, (ack) =>
    requireHttp().post(`/bills/${billId}/payments`, {
      method: "CREDIT",
      credit,
      ...(keepSeated === undefined ? {} : { keepSeated }),
      idempotencyKey,
      ...ack,
    }),
  )
}

export async function payByCard(
  { billId, ...body }: { billId: number; cardReference: string; keepSeated?: boolean },
  idempotencyKey: string,
): Promise<void> {
  await acknowledgingPending(idempotencyKey, (ack) =>
    requireHttp().post(`/bills/${billId}/payments`, { method: "CARD", ...body, idempotencyKey, ...ack }),
  )
}

export async function setDebtLimit(input: { referrerId: number; limitVnd: number | null }): Promise<void> {
  await requireHttp().put(`/debts/limits/${input.referrerId}`, { limitVnd: input.limitVnd })
}

export async function requestDebtApproval(input: {
  billId: number
  referrerId: number
  reason: string
}): Promise<void> {
  await requireHttp().post("/debts/requests", input)
}

export async function decideDebtRequest({
  requestId,
  ...decision
}: {
  requestId: number
  approve: boolean
  reason: string
}): Promise<void> {
  await requireHttp().post(`/debts/requests/${requestId}/decide`, decision)
}

export async function setUnpaidNote(input: { visitId: number; note: string | null }): Promise<void> {
  await requireHttp().put(`/debts/unpaid-notes/${input.visitId}`, { note: input.note })
}

export async function repayDebt(
  {
    debtId,
    ...input
  }: { debtId: number; method: PaymentMethod; amountVnd: number; observedTransfer?: boolean; cardReference?: string },
  idempotencyKey: string,
): Promise<Debt> {
  return (await requireHttp().post<{ debt: Debt }>(`/debts/${debtId}/payments`, { ...input, idempotencyKey })).debt
}

export async function voidDebtPayment(
  { debtId, paymentId, reason }: { debtId: number; paymentId: number; reason: string },
  idempotencyKey: string,
): Promise<Debt> {
  const path = `/debts/${debtId}/payments/${paymentId}/void`
  return (await requireHttp().post<{ debt: Debt }>(path, { reason, idempotencyKey })).debt
}

export async function revealDebtPhone(debtId: number): Promise<string> {
  return (await requireHttp().post<{ phoneNumber: string }>(`/debts/${debtId}/phone:reveal`, {})).phoneNumber
}

/* ------------------------------ thu chung nhiều bàn ----------------------------- */

export type GroupMethod = Exclude<PaymentMethod, "CREDIT">

export interface GroupBill {
  billId: number
  billCode: string
  visitId: number
  tableLabel: string
  businessDate: string
  totalVnd: number
  /** Đợt 4: bill tách; vắng ở máy chủ cũ. */
  isSplit?: boolean
}

export interface GroupPreview {
  totalVnd: number
  bills: GroupBill[]
  qr: BillQr | null
  backupQr: BillQr | null
}

export interface BillGroup {
  id: number
  businessDate: string
  method: GroupMethod
  receivingAccount: ReceivingAccount | null
  totalVnd: number
  /** Đợt 4: đã hoàn từng món sau khi thu; huỷ cả lần thu chỉ trả phần còn lại. Vắng ở máy chủ cũ. */
  refundedVnd?: number
  tenderedVnd: number | null
  changeVnd: number
  overpaidVnd: number
  cardReference?: string | null
  collectedBy: string
  collectedAt: string
  bills: GroupBill[]
  void: { by: string; at: string; reason: string; refundMethod: RefundMethod } | null
}

export interface CollectGroupInput {
  billIds: number[]
  /** Tổng người thu đang nhìn; khác tổng thật thì máy chủ từ chối. */
  expectedTotalVnd: number
  method: GroupMethod
  tenderedAmountVnd?: number
  account?: ReceivingAccount
  observedTransfer?: boolean
  receivedAmountVnd?: number
  proofSkipReason?: string
  cardReference?: string
  /** Chỉ áp cho bàn có bill tách trong nhóm. */
  keepSeated?: boolean
}

export async function fetchGroupCandidates(): Promise<GroupBill[]> {
  return (await requireHttp().get<{ bills: GroupBill[] }>("/bill-groups/candidates")).bills
}

export async function fetchGroupPreview(billIds: readonly number[]): Promise<GroupPreview> {
  return requireHttp().get(`/bill-groups/preview?billIds=${billIds.join(",")}`)
}

export async function fetchBillGroup(groupId: number): Promise<BillGroup> {
  return (await requireHttp().get<{ group: BillGroup }>(`/bill-groups/${groupId}`)).group
}

export async function collectGroup(input: CollectGroupInput, idempotencyKey: string): Promise<BillGroup> {
  const response = await acknowledgingPending(idempotencyKey, (ack) =>
    requireHttp().post<{ group: BillGroup }>("/bill-groups", { ...input, idempotencyKey, ...ack }),
  )
  return response.group
}

export async function voidBillGroup(
  { groupId, ...input }: { groupId: number; refundMethod: RefundMethod; reason: string },
  idempotencyKey: string,
): Promise<BillGroup> {
  return (await requireHttp().post<{ group: BillGroup }>(`/bill-groups/${groupId}/void`, { ...input, idempotencyKey }))
    .group
}
