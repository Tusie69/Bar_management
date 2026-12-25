/** Q35 — câu chữ của hàng chờ duyệt. Tách khỏi `ready-cancel.ts` để thẻ render được trong test không có DOM. */
export const CANCELLATION_BLOCKED_LABEL = {
  PAID: "Món này đã thu tiền nên không hủy được nữa. Từ chối để đóng yêu cầu.",
  VISIT_CLOSED: "Bàn đã đóng nên không hủy được nữa. Từ chối để đóng yêu cầu.",
} as const

export const WASTE_DECISION_DENIED = "Chờ người có quyền duyệt hủy món đã làm xong quyết định."
