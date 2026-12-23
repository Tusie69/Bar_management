/** Đợt 2 — luật của các mục cấu hình lưu riêng. Khớp `api/src/modules/venues/venue-*.ts`; máy chủ vẫn kiểm lại. */
import type { PaymentAccountView, VenueOrdering } from "@/domain/models"
import { DEFAULT_QUICK_NOTES } from "@/domain/quick-notes"
import type { VenueSectionUpdates } from "@/services/contracts"
import { formatVnd, roundDueVnd, vatLabelOf } from "@/services/payment/calc"

const MAX_VAT_BASIS_POINTS = 2_000

/** Khớp giới hạn của máy chủ. */
export const INVOICE_ADDRESS_MAX = 120

/** Hai giới hạn này khớp `api/src/modules/venues/venue-ordering.ts`. */
const QUICK_NOTES_MAX = 12
const QUICK_NOTE_LENGTH_MAX = 30

export interface OrderingForm {
  categoryCode: string | null
  /** Mỗi dòng một ghi chú. */
  bar: string
  kitchen: string
}

const noteLines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)

export function orderingForm(view: VenueOrdering): OrderingForm {
  const notes = view.quickNotes ?? DEFAULT_QUICK_NOTES
  return { categoryCode: view.defaultCategoryCode, bar: notes.BAR.join("\n"), kitchen: notes.KITCHEN.join("\n") }
}

function noteIssue(text: string): string | undefined {
  const notes = noteLines(text)
  if (notes.length > QUICK_NOTES_MAX) return `Tối đa ${QUICK_NOTES_MAX} ghi chú.`
  if (notes.some((note) => note.length > QUICK_NOTE_LENGTH_MAX))
    return `Mỗi ghi chú tối đa ${QUICK_NOTE_LENGTH_MAX} ký tự.`
  if (notes.some((note) => note.includes("·"))) return "Ghi chú không được có dấu ·."
  if (new Set(notes.map((note) => note.toLowerCase())).size !== notes.length) return "Có ghi chú bị trùng."
  return undefined
}

export function orderingIssues(form: OrderingForm): { bar?: string; kitchen?: string } {
  const [bar, kitchen] = [noteIssue(form.bar), noteIssue(form.kitchen)]
  return { ...(bar ? { bar } : {}), ...(kitchen ? { kitchen } : {}) }
}

/** Bộ ghi chú trùng bộ mặc định thì gửi `null`, để quán vẫn theo mặc định. */
export function orderingUpdate(form: OrderingForm): VenueOrdering {
  const quickNotes = { BAR: noteLines(form.bar), KITCHEN: noteLines(form.kitchen) }
  const isDefault = JSON.stringify(quickNotes) === JSON.stringify(DEFAULT_QUICK_NOTES)
  return { defaultCategoryCode: form.categoryCode, quickNotes: isDefault ? null : quickNotes }
}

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
