/** Đợt 2 — luật của các mục cấu hình lưu riêng. Khớp `api/src/modules/venues/venue-*.ts`; máy chủ vẫn kiểm lại. */
import { formatVnd, roundDueVnd, vatLabelOf } from "@/services/payment/calc"

const MAX_VAT_BASIS_POINTS = 2_000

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
