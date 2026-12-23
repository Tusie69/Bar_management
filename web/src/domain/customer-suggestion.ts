import { foldVietnamese } from "@/lib/text"

/**
 * Từ khoá gợi ý khách cũ từ hai ô của form đặt bàn, `null` khi chưa đủ để tra. Máy chủ chỉ tra được 3 số cuối,
 * đủ 10 số, hoặc tên từ 2 ký tự (số điện thoại lưu mã hoá nên không dò được số gõ dở).
 * Ô SĐT đang có số thì chỉ theo ô đó: số là khoá nhận dạng khách, tên thì nhiều người trùng.
 */
export function suggestionQuery(name: string, phone: string): string | null {
  if (phone.trim()) {
    const digits = phone.replace(/[\s().-]/g, "")
    return /^\d{3}$/.test(digits) || /^0\d{9}$/.test(digits) ? digits : null
  }
  const text = name.trim()
  // Số gõ nhầm vào ô tên thì để form tự báo, không đổi sang tra theo số.
  if (text.length > 120 || foldVietnamese(text).length < 2 || /^[\d\s().-]+$/.test(text)) return null
  return text
}

/** `+84901234678` -> `0901234678`, đúng dạng ô SĐT của form nhận. */
export function localPhone(e164: string): string {
  return e164.startsWith("+84") ? `0${e164.slice(3)}` : e164
}
