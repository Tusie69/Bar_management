/** Q47, Q48 — hợp đồng với `/api/v1/accounting`. Kiểu ở đây phải khớp `api/src/modules/accounting/`. */
import { useQuery } from "@tanstack/react-query"
import { httpClient } from "@/services"
import type { ReconciliationView } from "@/services/contracts"
import { useSession } from "@/state/session"

export interface DateRange {
  from: string
  to: string
}

export interface RevenueDay {
  businessDate: string
  paidBills: number
  subtotalVnd: number
  vatVnd: number
  roundingVnd: number
  totalVnd: number
  /** Tiền đã nhận theo hình thức. */
  methods: Record<string, number>
  /** Đêm này lấy số ở đâu; vắng ở máy chủ cũ, khi đó là app. */
  source?: "APP" | "IPOS"
  discountVnd?: number
  feeVnd?: number
}
/** Phần chưa nằm trong các số đang hiện, khi quán còn bán trên iPOS. */
export interface LeftOut {
  missingNights?: number
  ignoredAppBills?: number
  /** Chỉ có ở danh sách bill: bill app còn chờ thu ở đêm lấy số iPOS. */
  hiddenOpenBills?: number
}
export interface RevenueReport extends LeftOut {
  methods: string[]
  days: RevenueDay[]
}

export interface AccountingBill {
  /** Trống ở bill iPOS: không mở được danh sách món. */
  billId: number | null
  source?: "APP" | "IPOS"
  discountVnd?: number
  feeVnd?: number
  billCode: string
  businessDate: string
  status: string
  tables: string
  vatRateBasisPoints: number
  subtotalVnd: number
  vatVnd: number
  roundingVnd: number
  totalVnd: number
  /** Tiền đã hoàn từng món; các số trên đã trừ. Vắng ở máy chủ cũ. */
  refundedVnd?: number
  closedAt: string
  closedBy: string | null
  paidAt: string | null
  paidBy: string | null
  method: string | null
}
export interface AccountingBillLine {
  itemName: string
  variantName: string
  /** Đã trừ phần hoàn tiền. */
  quantity: number
  refundedQuantity?: number
  unitPriceVnd: number
  amountVnd: number
}

export interface ReceiptLine {
  documentId: number
  lineNo: number
  businessDate: string
  createdAt: string
  createdBy: string
  supplierName: string | null
  isVoided: boolean
  voidReason: string | null
  itemCode: string
  itemName: string
  category: string
  unitName: string
  quantity: number
  /** Trước VAT. */
  amountVnd: number
}

type OpenBill = Omit<ReconciliationView["openBills"][number], "closedAt"> & { closedAt: string }
/** Đọc thẳng câu trả lời của máy chủ nên giờ còn là chuỗi, khác `ReconciliationView` của màn Admin. */
export type Reconciliation = Omit<ReconciliationView, "openBills"> & { openBills: OpenBill[] }

export function useAccountingQuery<T>(path: string, enabled = true) {
  const venueId = useSession((state) => state.principal?.venueId ?? null)
  return useQuery({
    queryKey: ["accounting", venueId, path],
    queryFn: () => {
      if (!httpClient) throw new Error("Khu Kế toán cần kết nối máy chủ.")
      return httpClient.get<T>(`/accounting${path}`)
    },
    enabled: enabled && httpClient !== null,
    staleTime: 30_000,
  })
}

export const rangeQuery = ({ from, to }: DateRange) => `?from=${from}&to=${to}`
export const useAccountingToday = () => useAccountingQuery<{ businessDate: string }>("/today")
export const useRevenue = (range: DateRange) => useAccountingQuery<RevenueReport>(`/revenue${rangeQuery(range)}`)
export const useBills = (range: DateRange) =>
  useAccountingQuery<{ bills: AccountingBill[] } & LeftOut>(`/bills${rangeQuery(range)}`)
export const useBillLines = (billId: number) => useAccountingQuery<{ lines: AccountingBillLine[] }>(`/bills/${billId}`)
export const useReceipts = (range: DateRange) =>
  useAccountingQuery<{ lines: ReceiptLine[] }>(`/receipts${rangeQuery(range)}`)
export const useReconciliation = (date: string) => useAccountingQuery<Reconciliation>(`/reconciliation?date=${date}`)
