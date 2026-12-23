/** Đợt 2 — luật của các mục cấu hình lưu riêng. Khớp `api/src/modules/venues/venue-*.ts`; máy chủ vẫn kiểm lại. */
import type { PaymentAccountView } from "@/domain/models"
import type { VenueSectionUpdates } from "@/services/contracts"
import { formatVnd, roundDueVnd, vatLabelOf } from "@/services/payment/calc"

const MAX_VAT_BASIS_POINTS = 2_000

/** Khớp giới hạn của máy chủ. */
export const INVOICE_ADDRESS_MAX = 120

export interface PaymentAccountForm {
  bankBin: string
  /** Để trống = giữ số đang lưu. */
  accountNumber: string
  accountName: string
  venueShortName: string
  isDemo: boolean
}

export function paymentAccountForm(view: PaymentAccountView): PaymentAccountForm {
  return {
    bankBin: view.bankBin ?? "",
    accountNumber: "",
    accountName: view.accountName ?? "",
    venueShortName: view.venueShortName ?? view.defaultShortName,
    isDemo: view.isDemo,
  }
}

/** Lỗi theo từng ô, hoặc object rỗng khi gửi được. */
export function paymentAccountIssues(form: PaymentAccountForm, view: PaymentAccountView) {
  const issues: Partial<Record<keyof PaymentAccountForm, string>> = {}
  const accountNumber = form.accountNumber.trim()
  if (!/^\d{6}$/.test(form.bankBin.trim())) issues.bankBin = "Mã BIN có 6 chữ số."
  if (accountNumber && !/^\d{4,19}$/.test(accountNumber)) issues.accountNumber = "Số tài khoản có 4–19 chữ số."
  else if (!accountNumber && (view.accountNumberMasked === null || form.bankBin.trim() !== view.bankBin))
    issues.accountNumber = "Nhập số tài khoản khi khai lần đầu hoặc khi đổi ngân hàng."
  if (!/[\p{L}\p{N}]/u.test(form.accountName) || form.accountName.trim().length > 100)
    issues.accountName = "Nhập tên chủ tài khoản như trên app ngân hàng."
  if (!/^[A-Z0-9]{1,12}$/i.test(form.venueShortName.trim()))
    issues.venueShortName = "1–12 chữ không dấu hoặc số, không có khoảng trắng."
  return issues
}

export function paymentAccountUpdate(form: PaymentAccountForm): VenueSectionUpdates["payment-account"] {
  const accountNumber = form.accountNumber.trim()
  return {
    bankBin: form.bankBin.trim(),
    ...(accountNumber ? { accountNumber } : {}),
    accountName: form.accountName.trim(),
    venueShortName: form.venueShortName.trim().toUpperCase(),
    isDemo: form.isDemo,
  }
}

/** "8,5" → 850; `null` khi không phải mức từ 0 đến 20% với tối đa hai số lẻ. */
export function parseVatPercent(raw: string): number | null {
  const match = /^(\d{1,2})(?:[.,](\d{1,2}))?$/.exec(raw.trim())
  if (!match) return null
  const basisPoints = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"))
  return basisPoints <= MAX_VAT_BASIS_POINTS ? basisPoints : null
}

export function vatPercentText(basisPoints: number): string {
  return String(basisPoints / 100).replace(".", ",")
}

/** Câu ví dụ dưới ô VAT, tính như máy chủ: thuế làm tròn nửa lên, tổng làm tròn lên nghìn. */
export function vatExample(basisPoints: number): string {
  const price = 100_000
  const vat = Math.floor((price * basisPoints + 5_000) / 10_000)
  const due = roundDueVnd(price + vat)
  const rounded = due === price + vat ? "" : " (đã làm tròn lên nghìn)"
  return `Món ${formatVnd(price)}: ${vatLabelOf(basisPoints)} là ${formatVnd(vat)}, khách trả ${formatVnd(due)}${rounded}.`
}
