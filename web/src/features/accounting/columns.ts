/**
 * MỌI cột của khu Kế toán nằm ở file này, dùng chung cho bảng trên màn hình và file Excel.
 *
 * Quán chưa có mẫu của kế toán nên đây là bộ cột phổ biến. Khi có mẫu thật: đổi tên, đổi thứ tự, thêm hoặc bỏ dòng ở đây
 * là cả hai nơi đổi theo.
 */
import { itemRefundMethodText, refundedItemsText } from "@/features/cashier-tools/refund-model"
import type { RefundMethod } from "@/services/payment"
import type { AccountingBill, LeftOut, ReceiptLine, Reconciliation, RevenueDay } from "./accounting-data"
import type { CellKind, CellValue, Sheet } from "./xlsx"

export interface Column<Row> {
  header: string
  kind: CellKind
  value: (row: Row) => CellValue
}

const METHOD_LABEL: Readonly<Record<string, string>> = {
  CASH: "Tiền mặt",
  BANK_TRANSFER: "Chuyển khoản",
  CARD: "Thẻ",
  CREDIT: "Ghi nợ (chưa có tiền)",
  OTHER: "Hình thức khác",
}
/** Hình thức mới chưa có tên thì hiện mã của nó, không giấu đi. */
export const methodLabel = (method: string | null) => (method === null ? null : (METHOD_LABEL[method] ?? method))

const BILL_STATUS: Readonly<Record<string, string>> = {
  PAID: "Đã thu",
  AWAITING_PAYMENT: "Chưa thu",
  VOIDED: "Đã hủy",
  SUPERSEDED: "Đã thay bằng bill khác",
}
export const billStatusLabel = (status: string) => BILL_STATUS[status] ?? status

type Sourced = Pick<RevenueDay, "source" | "discountVnd" | "feeVnd">
/** Chỉ thêm khi kỳ đang xem có số iPOS, và luôn đứng cuối để cột kế toán đang dùng không đổi chỗ trong file Excel. */
const IPOS_EXTRA_COLUMNS: readonly Column<Sourced>[] = [
  { header: "Nguồn", kind: "text", value: (row) => (row.source === "IPOS" ? "iPOS" : "App") },
  { header: "Giảm giá", kind: "money", value: (row) => row.discountVnd ?? 0 },
  { header: "Phí dịch vụ", kind: "money", value: (row) => row.feeVnd ?? 0 },
]
export const hasIposRows = (rows: readonly Sourced[]) => rows.some((row) => row.source === "IPOS")

/** Câu báo phần chưa có trong số đang hiện; `null` khi không thiếu gì. */
export function leftOutText({ missingNights = 0, ignoredAppBills = 0, hiddenOpenBills = 0 }: LeftOut): string | null {
  const parts = [
    missingNights ? `Còn ${missingNights} đêm chưa có file iPOS, số đang thiếu.` : null,
    ignoredAppBills ? `App có ${ignoredAppBills} bill ở đêm lấy số iPOS, chưa tính vào doanh thu.` : null,
    hiddenOpenBills ? `App có ${hiddenOpenBills} bill chưa thu ở đêm lấy số iPOS, xem ở thẻ Đối soát.` : null,
  ].filter((part) => part !== null)
  return parts.length ? parts.join(" ") : null
}

export const revenueColumns = (methods: readonly string[], hasIpos = false): Column<RevenueDay>[] => [
  { header: "Ngày", kind: "date", value: (row) => row.businessDate },
  { header: "Số bill", kind: "number", value: (row) => row.paidBills },
  { header: "Trước VAT", kind: "money", value: (row) => row.subtotalVnd },
  { header: "VAT", kind: "money", value: (row) => row.vatVnd },
  { header: "Làm tròn", kind: "money", value: (row) => row.roundingVnd },
  { header: "Doanh thu", kind: "money", value: (row) => row.totalVnd },
  ...methods.map((method): Column<RevenueDay> => ({
    header: methodLabel(method)!,
    kind: "money",
    value: (row) => row.methods[method] ?? 0,
  })),
  ...(hasIpos ? IPOS_EXTRA_COLUMNS : []),
]

export const BILL_COLUMNS: readonly Column<AccountingBill>[] = [
  { header: "Ngày", kind: "date", value: (row) => row.businessDate },
  { header: "Số bill", kind: "text", value: (row) => row.billCode },
  { header: "Bàn", kind: "text", value: (row) => row.tables },
  { header: "Trạng thái", kind: "text", value: (row) => billStatusLabel(row.status) },
  { header: "Trước VAT", kind: "money", value: (row) => row.subtotalVnd },
  { header: "VAT (%)", kind: "number", value: (row) => (row.source === "IPOS" ? null : row.vatRateBasisPoints / 100) },
  { header: "Tiền VAT", kind: "money", value: (row) => row.vatVnd },
  { header: "Làm tròn", kind: "money", value: (row) => row.roundingVnd },
  { header: "Tổng tiền", kind: "money", value: (row) => row.totalVnd },
  { header: "Hình thức", kind: "text", value: (row) => methodLabel(row.method) },
  { header: "Giờ thu", kind: "datetime", value: (row) => row.paidAt },
  { header: "Người thu", kind: "text", value: (row) => row.paidBy },
  { header: "Giờ xuất bill", kind: "datetime", value: (row) => row.closedAt },
  { header: "Người xuất", kind: "text", value: (row) => row.closedBy },
  // Đứng cuối để các cột kế toán đang dùng không đổi chỗ trong file Excel.
  { header: "Đã hoàn món", kind: "money", value: (row) => row.refundedVnd ?? 0 },
]
export const billColumns = (hasIpos: boolean): readonly Column<AccountingBill>[] =>
  hasIpos ? [...BILL_COLUMNS, ...IPOS_EXTRA_COLUMNS] : BILL_COLUMNS

export const RECEIPT_COLUMNS: readonly Column<ReceiptLine>[] = [
  { header: "Ngày", kind: "date", value: (row) => row.businessDate },
  { header: "Số phiếu", kind: "number", value: (row) => row.documentId },
  { header: "Nhà cung cấp", kind: "text", value: (row) => row.supplierName },
  { header: "Mã hàng", kind: "text", value: (row) => row.itemCode },
  { header: "Tên hàng", kind: "text", value: (row) => row.itemName },
  { header: "Nhóm", kind: "text", value: (row) => row.category },
  { header: "Đơn vị", kind: "text", value: (row) => row.unitName },
  { header: "Số lượng", kind: "number", value: (row) => row.quantity },
  { header: "Thành tiền trước VAT", kind: "money", value: (row) => row.amountVnd },
  { header: "Người nhập", kind: "text", value: (row) => row.createdBy },
  { header: "Giờ nhập", kind: "datetime", value: (row) => row.createdAt },
  {
    header: "Ghi chú",
    kind: "text",
    value: (row) => (row.isVoided ? `Đã hủy${row.voidReason ? `: ${row.voidReason}` : ""}` : null),
  },
]

export const RECONCILIATION_SUMMARY: readonly {
  label: string
  value: (row: Reconciliation) => number
}[] = [
  { label: "Phải thu (bill đã thu)", value: (row) => row.expectedVnd },
  { label: "Đã thu (giao dịch)", value: (row) => row.collectedVnd },
  { label: "Lệch", value: (row) => row.differenceVnd },
  { label: "Bill chưa thu", value: (row) => row.outstandingVnd },
  { label: "Món chưa lên bill (ước tính)", value: (row) => row.unbilledVnd },
  { label: "Bill đã hủy", value: (row) => row.voidedVnd },
]
export const METHOD_COLUMNS: readonly Column<Reconciliation["byMethod"][number]>[] = [
  { header: "Hình thức", kind: "text", value: (row) => methodLabel(row.method) },
  { header: "Số giao dịch", kind: "number", value: (row) => row.capturedCount },
  { header: "Đã thu", kind: "money", value: (row) => row.capturedVnd },
]
export const CASHIER_COLUMNS: readonly Column<Reconciliation["byCashier"][number]>[] = [
  { header: "Thu ngân", kind: "text", value: (row) => row.displayName },
  { header: "Hình thức", kind: "text", value: (row) => methodLabel(row.method) },
  { header: "Số giao dịch", kind: "number", value: (row) => row.capturedCount },
  { header: "Đã thu", kind: "money", value: (row) => row.capturedVnd },
]
const MISMATCH_REASON: Readonly<Record<string, string>> = {
  MISSING_PAYMENT: "Ghi đã thu nhưng không có giao dịch",
  BILL_NOT_PAID: "Có giao dịch nhưng bill chưa ghi đã thu",
  DATE_MISMATCH: "Giao dịch ghi ở ngày khác",
  AMOUNT_MISMATCH: "Số tiền giao dịch khác bill",
}
export const MISMATCH_COLUMNS: readonly Column<Reconciliation["mismatches"][number]>[] = [
  { header: "Số bill", kind: "text", value: (row) => row.billCode },
  { header: "Lý do", kind: "text", value: (row) => MISMATCH_REASON[row.reason] ?? row.reason },
  { header: "Phải thu", kind: "money", value: (row) => row.expectedVnd },
  { header: "Đã thu", kind: "money", value: (row) => row.collectedVnd },
  { header: "Lệch", kind: "money", value: (row) => row.differenceVnd },
]
type ItemRefund = NonNullable<Reconciliation["refunds"]>["items"][number]
export const REFUND_COLUMNS: readonly Column<ItemRefund>[] = [
  { header: "Số bill", kind: "text", value: (row) => row.billCode },
  { header: "Ngày của bill", kind: "date", value: (row) => row.billBusinessDate },
  { header: "Ngày hoàn", kind: "date", value: (row) => row.refundBusinessDate },
  { header: "Món", kind: "text", value: (row) => refundedItemsText(row.items) },
  { header: "Cách hoàn", kind: "text", value: (row) => itemRefundMethodText(row.refundMethod as RefundMethod) },
  { header: "Số tiền", kind: "money", value: (row) => row.amountVnd },
  { header: "Người hoàn", kind: "text", value: (row) => row.refundedBy },
  { header: "Lý do", kind: "text", value: (row) => row.reason },
]
export const OPEN_BILL_COLUMNS: readonly Column<Reconciliation["openBills"][number]>[] = [
  { header: "Số bill", kind: "text", value: (row) => row.billCode },
  { header: "Bàn", kind: "text", value: (row) => row.socialLabel ?? row.tableCodes.join(", ") },
  { header: "Giờ xuất bill", kind: "datetime", value: (row) => row.closedAt },
  { header: "Tổng tiền", kind: "money", value: (row) => row.totalVnd },
]

export function toSheet<Row>(
  name: string,
  columns: readonly Column<Row>[],
  rows: readonly Row[],
  total?: readonly CellValue[],
): Sheet {
  return { name, columns, rows: rows.map((row) => columns.map((column) => column.value(row))), total }
}

/** Dòng tổng: cộng mọi cột số, ô đầu ghi "Tổng". */
export function totalRow<Row>(columns: readonly Column<Row>[], rows: readonly Row[]): CellValue[] {
  return columns.map((column, index) => {
    if (index === 0) return "Tổng"
    if (column.kind !== "money" && column.kind !== "number") return null
    const values = rows.map((row) => column.value(row)).filter((value) => value !== null)
    // Cột không có số nào thì để trống: 0 sẽ bị đọc thành "không lệch".
    return values.length ? values.reduce<number>((sum, value) => sum + Number(value), 0) : null
  })
}

export function reconciliationSheets(data: Reconciliation): Sheet[] {
  return [
    toSheet(
      "Tổng hợp",
      [
        { header: "Khoản", kind: "text", value: (row: (typeof RECONCILIATION_SUMMARY)[number]) => row.label },
        { header: "Số tiền", kind: "money", value: (row) => row.value(data) },
      ],
      RECONCILIATION_SUMMARY,
    ),
    toSheet("Theo hình thức", METHOD_COLUMNS, data.byMethod),
    toSheet("Theo thu ngân", CASHIER_COLUMNS, data.byCashier),
    toSheet("Bill lệch", MISMATCH_COLUMNS, data.mismatches),
    toSheet("Bill chưa thu", OPEN_BILL_COLUMNS, data.openBills),
    ...(data.refunds?.items.length ? [toSheet("Hoàn món", REFUND_COLUMNS, data.refunds.items)] : []),
  ]
}
