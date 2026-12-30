/** Chữ và cột Excel của trang "Đề xuất chi". */
import { toSheet, type Column } from "@/features/accounting/columns"
import type { Sheet } from "@/features/accounting/xlsx"
import { formatVnd } from "@/services/payment"
import type { Proposal, ProposalStatus, SpendingEvent, StatusTotal } from "./spending-data"

export const STATUSES: readonly ProposalStatus[] = ["PENDING", "APPROVED", "REJECTED", "PAID"]
export const STATUS_LABEL: Readonly<Record<ProposalStatus, string>> = {
  PENDING: "Chờ duyệt",
  APPROVED: "Đã duyệt",
  REJECTED: "Từ chối",
  PAID: "Đã chi",
}
export const UNKNOWN_AMOUNT = "Chưa rõ số tiền"

/** Những điều người xem cần để ý ở một đề xuất. */
export function flagsOf(proposal: Proposal): string[] {
  return [
    proposal.amountVnd === null ? UNKNOWN_AMOUNT : null,
    proposal.paidBeforeApproval ? "Chi trước khi duyệt" : null,
    proposal.editedAfterDecision ? "Tin đã sửa sau khi duyệt" : null,
  ].filter((flag) => flag !== null)
}

/** Tới 100 tỷ, nên không dùng ô tiền của Thu ngân (cắt ở 9 chữ số). */
export function parseAmountDigits(raw: string): number | null {
  const digits = raw.replace(/\D/g, "").slice(0, 12)
  return digits ? Number(digits) : null
}

const textOf = (value: unknown) => (typeof value === "string" && value ? value : null)
const amountText = (value: unknown) => (typeof value === "number" ? formatVnd(value) : UNKNOWN_AMOUNT)

export function eventText({ kind, detail }: SpendingEvent): { title: string; note: string | null } {
  const change = `Trước: ${textOf(detail.contentBefore) ?? ""}\nSau: ${textOf(detail.contentAfter) ?? ""}`
  const text = textOf(detail.text)
  switch (kind) {
    case "PROPOSED":
      return { title: "Gửi đề xuất", note: null }
    case "EDITED":
      return { title: "Sửa tin", note: change }
    case "EDITED_LATE":
      return { title: "Sửa tin sau khi đã quyết định, đề xuất giữ nguyên", note: change }
    case "APPROVED":
      return { title: "Duyệt", note: null }
    case "REJECTED":
      return { title: "Từ chối", note: textOf(detail.reason) }
    case "PAID":
      return {
        title: detail.beforeApproval ? "Gửi ảnh chuyển khoản khi chưa duyệt" : "Gửi ảnh chuyển khoản",
        note: text,
      }
    case "RECEIPT":
      return { title: "Gửi thêm ảnh", note: text }
    case "AMOUNT_SET":
      return {
        title: "Sửa số tiền trên trang này",
        note: `${amountText(detail.amountBefore)} → ${amountText(detail.amountAfter)}`,
      }
    case "DENIED":
      return {
        title: detail.photo ? "Gửi ảnh nhưng chưa được khai là Kế toán" : "Gõ lệnh nhưng không có quyền",
        note: text,
      }
    case "IGNORED":
      return { title: "Lệnh không có tác dụng", note: text }
    default:
      return { title: kind, note: null }
  }
}

const PROPOSAL_COLUMNS: readonly Column<Proposal>[] = [
  { header: "Số", kind: "number", value: (row) => row.code },
  { header: "Giờ gửi", kind: "datetime", value: (row) => row.sentAt },
  { header: "Người gửi", kind: "text", value: (row) => row.senderName },
  { header: "Nội dung", kind: "text", value: (row) => row.content },
  { header: "Số tiền", kind: "money", value: (row) => row.amountVnd },
  { header: "Trạng thái", kind: "text", value: (row) => STATUS_LABEL[row.status] },
  { header: "Người duyệt hoặc từ chối", kind: "text", value: (row) => row.decidedName },
  { header: "Giờ duyệt hoặc từ chối", kind: "datetime", value: (row) => row.decidedAt },
  { header: "Lý do từ chối", kind: "text", value: (row) => row.rejectReason },
  { header: "Người chi", kind: "text", value: (row) => row.paidName },
  { header: "Giờ chi", kind: "datetime", value: (row) => row.paidAt },
  { header: "Số ảnh", kind: "number", value: (row) => row.receiptCount },
  { header: "Cần chú ý", kind: "text", value: (row) => flagsOf(row).join(", ") || null },
]
const TOTAL_COLUMNS: readonly Column<StatusTotal>[] = [
  { header: "Trạng thái", kind: "text", value: (row) => STATUS_LABEL[row.status] },
  { header: "Số đề xuất", kind: "number", value: (row) => row.count },
  { header: "Tổng tiền", kind: "money", value: (row) => row.amountVnd },
  { header: UNKNOWN_AMOUNT, kind: "number", value: (row) => row.unknownCount },
]

export const spendingSheets = (proposals: readonly Proposal[], totals: readonly StatusTotal[]): Sheet[] => [
  toSheet("Đề xuất chi", PROPOSAL_COLUMNS, proposals),
  toSheet("Tổng theo trạng thái", TOTAL_COLUMNS, totals),
]
