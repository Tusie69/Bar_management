import type { QueryClient } from "@tanstack/react-query"

const NAME_KEYS = new Set(["displayName", "guestName", "contactName", "customerName"])
const MAX_NODES = 60_000
/** Dữ liệu sơ đồ đôi khi để mã bàn (B3, Bàn B3, Bar10) ở ô tên; che mất mã bàn thì dòng nhật ký vô dụng. */
const TABLE_CODE = /^(bàn |ghế )?[a-z]{0,4} ?\d{1,3}$/i

/**
 * Mọi tên khách đang có trong dữ liệu trên máy, để che khỏi nhật ký sự cố.
 *
 * `name` trần là tên món, tên khu, tên bàn; nó chỉ là tên người khi object đó có thêm trường điện thoại.
 * Trả `null` khi dữ liệu quá lớn để duyệt hết: thà không ghi chữ còn hơn ghi sót một cái tên.
 */
export function customerNames(client: Pick<QueryClient, "getQueryCache">): string[] | null {
  const names = new Set<string>()
  const stack: unknown[] = client
    .getQueryCache()
    .getAll()
    .map((query) => query.state.data)
  const seen = new Set<object>()
  while (stack.length) {
    const node = stack.pop()
    if (!node || typeof node !== "object" || seen.has(node)) continue
    if (seen.size >= MAX_NODES) return null
    seen.add(node)
    const values = node instanceof Map ? [...node.values()] : Object.values(node)
    const record = node as Record<string, unknown>
    const person = !Array.isArray(node) && Object.keys(node).some((key) => /phone/i.test(key))
    for (const [key, value] of Object.entries(record)) {
      if (typeof value === "string" && (NAME_KEYS.has(key) || (person && key === "name"))) {
        const name = value.replace(/\s+/g, " ").trim()
        if (name.length >= 2 && !TABLE_CODE.test(name)) names.add(name)
      }
    }
    for (const value of values) if (value && typeof value === "object") stack.push(value)
  }
  return [...names]
}
