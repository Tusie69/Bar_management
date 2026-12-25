/**
 * Đợt 3 — các API tiền mới của Thu ngân. Mỗi tính năng có công tắc riêng theo quán và mặc định tắt; bản mô phỏng không
 * có máy chủ nên coi như tắt hết.
 */
import { httpClient } from "@/services"
import { requireHttp } from "./bills-http-client"

export interface PaymentFeatures {
  transferProof: boolean
}

export const PAYMENT_FEATURES_OFF: PaymentFeatures = { transferProof: false }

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
