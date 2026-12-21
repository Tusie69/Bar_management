export function normalizePhoneText(value: string): string {
  return value.normalize("NFKC")
}

export function countPhoneDigits(value: string): number {
  const folded = normalizePhoneText(value).replace(/\p{Nd}/gu, "0")
  return folded.match(/[0-9]/g)?.length ?? 0
}

/**
 * 21/12/2026 — ô số điện thoại của màn Tra cứu khách: bỏ dấu cách, dấu chấm; `+84…`/`84…` dán từ nơi khác về dạng `0…`.
 */
export function phoneLookupDigits(raw: string): string {
  const digits = normalizePhoneText(raw).replace(/\D/g, "")
  return digits.length === 11 && digits.startsWith("84") ? `0${digits.slice(2)}` : digits
}

/** Đủ để tra: 3 số cuối, hoặc đủ 10 số bắt đầu bằng 0 (cùng luật với máy chủ). */
export function isPhoneLookupReady(digits: string): boolean {
  return /^(?:\d{3}|0\d{9})$/.test(digits)
}

/**
 * NA-53: `+84901234678` -> `0901 234 678`.
 *
 * Backend trả E.164, nhưng Lễ tân đọc số cho khách theo dạng nội địa, nên màn
 * tra cứu hiện dạng này. Số không khớp dạng Việt Nam được trả về nguyên văn:
 * thà hiện một số lạ còn hơn cắt nó thành một số khác.
 */
export function formatNationalPhone(e164: string): string {
  const match = /^\+84(\d{9})$/.exec(e164)
  if (!match) return e164
  const digits = `0${match[1]}`
  return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`
}
