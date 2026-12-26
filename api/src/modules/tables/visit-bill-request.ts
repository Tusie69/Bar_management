/** Báo tính tiền của một lượt khách, dạng mà cả sơ đồ Phục vụ lẫn danh sách bill của Thu ngân trả ra. */
export interface VisitBillRequest {
  requestedAt: string
  /** Tên hiển thị của nhân viên đã báo. Không phải dữ liệu khách. */
  byName: string
}

/** Đọc hai cột báo của một dòng SQL (migration 0103); trống là chưa báo. */
export function toBillRequest(requestedAt: Date | string | null, byName: string | null): VisitBillRequest | null {
  if (requestedAt === null || byName === null) return null
  const at = requestedAt instanceof Date ? requestedAt : new Date(`${requestedAt}Z`)
  return { requestedAt: at.toISOString(), byName }
}
