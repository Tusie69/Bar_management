export function normalizePhoneText(value: string): string {
  return value.normalize("NFKC")
}

export function countPhoneDigits(value: string): number {
  const folded = normalizePhoneText(value).replace(/\p{Nd}/gu, "0")
  return folded.match(/[0-9]/g)?.length ?? 0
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
