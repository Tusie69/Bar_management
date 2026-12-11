/**
 * Mở số theo đường nào. Ở bản HTTP: có booking thì đi đường booking; không có
 * ngữ cảnh gì (trang Khách hàng) thì mở theo mã hồ sơ khách. Mục chờ chưa có
 * booking thì chưa mở được.
 */
export function revealTarget(
  mode: string,
  customerId: number | null,
  context?: { reservationId?: number; entryId?: number },
): { kind: "reservation" | "customer"; id: number } | null {
  if (mode !== "http") {
    // Bản mock mở theo mã khách, nhưng vẫn ghi ngữ cảnh booking/mục chờ vào nhật ký.
    if (!customerId) return null
    return context?.reservationId || context?.entryId ? { kind: "reservation", id: customerId } : { kind: "customer", id: customerId }
  }
  if (context?.reservationId) return { kind: "reservation", id: context.reservationId }
  if (!context?.entryId && customerId) return { kind: "customer", id: customerId }
  return null
}
