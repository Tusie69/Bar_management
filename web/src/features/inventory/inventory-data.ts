/**
 * Việc 505 — hợp đồng với `/api/v1/inventory`, dùng chung cho màn thủ kho (/kho) và Tổng kho (/admin/inventory).
 *
 * Kiểu ở đây phải khớp `api/src/modules/inventory/`. Số lượng luôn theo đơn vị chứa (chai, lon), tối đa ba số lẻ.
 * Trường có dấu `?` về tồn và số lệch chỉ có khi tài khoản có `stock.variance.read`; thủ kho không bao giờ nhận được.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { httpClient } from "@/services"
import { useSession } from "@/state/session"

export type BaseUnit = "ML" | "G" | "PIECE"
export type CountCycle = "SHIFT" | "WEEK"
export type DocumentKind = "RECEIPT" | "WASTE" | "OTHER_OUT"
/** `UNKNOWN` = chưa đếm đầu kỳ. */
export type StockLevel = "UNKNOWN" | "OUT" | "LOW" | "OK"

/**
 * Khoảng giữa hai lần đếm đã trừ đủ hàng bán chưa. `OFF`: chưa trừ; `PARTIAL`: bắt đầu trừ ở giữa khoảng; `MISSING`: có
 * món đã bán mà chưa có công thức; `FULL`: đã trừ đủ.
 */
export type SalesCheck = "OFF" | "PARTIAL" | "MISSING" | "FULL"

export interface StockItem {
  id: number
  code: string
  name: string
  category: string
  baseUnit: BaseUnit
  unitName: string
  unitContent: number
  countsTenths: boolean
  countCycle: CountCycle
  minQuantity: number | null
  /** 800 = 8%; `null` = theo mức chung của quán. */
  vatRateBasisPoints: number | null
  isActive: boolean
  version: number
  level: StockLevel
  due: boolean
  lastCount: { id: number; countedAt: string } | null
  lastUnitPriceVnd: number | null
  estimate?: number | null
  openVariances?: number
  salesCheck?: SalesCheck
  missingRecipes?: string[]
}

export interface StockItemList {
  businessDate: string
  salesDeducted: boolean
  unfinishedTickets: number
  items: StockItem[]
}

export interface StockMovementEntry {
  type: DocumentKind
  id: number
  at: string
  by: string
  /** Có dấu: nhập dương, hao và xuất khác âm. */
  quantity: number
  amountVnd: number | null
  supplierName: string | null
  reason: string | null
}

export interface StockCountEntry {
  type: "COUNT"
  id: number
  lineId: number
  at: string
  by: string
  quantity: number
  expected?: number | null
  variance?: number | null
  needsReview?: boolean
  reviewedAt?: string | null
  reviewNote?: string | null
  salesCheck?: SalesCheck | null
  missingRecipes?: string[]
}

/** Hàng đã dùng cho món bán giữa hai lần đếm, theo công thức. Thủ kho không nhận dòng này. */
export interface StockSalesEntry {
  type: "SALES"
  at: string
  /** Âm. */
  quantity: number
  dishes: { name: string; made: number; quantity: number }[]
}

export interface StockItemDetail {
  salesDeducted: boolean
  item: StockItem
  entries: (StockMovementEntry | StockCountEntry | StockSalesEntry)[]
}

export interface StockHistoryLine {
  itemId: number
  itemName: string
  unitName: string
  quantity: number
  amountVnd: number | null
}

interface Voidable {
  id: number
  voidedAt: string | null
  voidReason: string | null
  version: number
  lines: StockHistoryLine[]
}

export interface StockDocument extends Voidable {
  kind: DocumentKind
  createdAt: string
  createdBy: string
  supplierName: string | null
  reason: string | null
}

export interface StockCount extends Voidable {
  countedAt: string
  countedBy: string
  note: string | null
}

export interface StockHistory {
  suppliers: string[]
  documents: StockDocument[]
  counts: StockCount[]
}

export interface StockItemInput {
  code?: string
  name: string
  category: string
  baseUnit: BaseUnit
  unitName: string
  unitContent: number
  countsTenths: boolean
  countCycle: CountCycle
  minQuantity: number | null
  /** Khác mức đang lưu thì cần `stock.vat.manage`. */
  vatRateBasisPoints: number | null
}

export interface StockDocumentLineInput {
  itemId: number
  quantity: number
  /** Bắt buộc với phiếu nhập (trước VAT, 0 = hàng tặng); không gửi với hao và xuất khác. */
  amountVnd?: number
  timing?: "BEFORE_LAST_COUNT" | "AFTER_LAST_COUNT"
  lastCountId?: number
}

export interface StockDocumentInput {
  kind: DocumentKind
  supplierName?: string | null
  /** Bắt buộc với hao và xuất khác. */
  reason?: string | null
  lines: StockDocumentLineInput[]
}

export interface StockCountInput {
  note?: string | null
  lines: { itemId: number; fullUnits: number; openTenths: number }[]
}

/** `details` của lỗi 409 `STOCK_TIMING_REQUIRED`: hỏi từng mặt hàng rồi gửi lại với `timing` và `lastCountId`. */
export interface StockTimingRequired {
  items: { itemId: number; itemName: string; lastCountId: number; countedAt: string }[]
}

export interface CombinedInventoryRow {
  code: string
  name: string
  category: string
  unitName: string
  venues: { venueId: number; itemId: number; estimate: number | null; level: StockLevel; openVariances: number }[]
  /** `null` khi có quán chưa đếm đầu kỳ hoặc các quán khai khác dung tích. */
  total: number | null
  unitConflict: boolean
}

export interface CombinedInventory {
  salesDeducted: boolean
  venues: { venueId: number; venueName: string; salesDeducted: boolean }[]
  rows: CombinedInventoryRow[]
  lowCount: number
  uncountedCount: number
  openVariances: number
  /** Các mã khác nhau nhưng trùng tên hàng, để Admin sửa cho khớp. */
  sameNameCodes: string[][]
}

/**
 * `INCONCLUSIVE`: đếm thiếu nhưng chưa trừ đủ hàng đã bán. `SMALL`: nhỏ hơn mức người đếm phân biệt được bằng mắt.
 */
export type VarianceStatus = "OPEN" | "REVIEWED" | "INCONCLUSIVE" | "SMALL"

/** Một lần đếm khác sổ. */
export interface StockVariance {
  venueId: number
  itemId: number
  lineId: number
  code: string
  name: string
  category: string
  unitName: string
  isActive: boolean
  countedAt: string
  countedBy: string
  counted: number
  expected: number
  variance: number
  lastUnitPriceVnd: number | null
  salesCheck: SalesCheck
  missingRecipes: string[]
  status: VarianceStatus
}

export interface StockVarianceList {
  days: number
  venues: {
    venueId: number
    venueName: string
    salesDeducted: boolean
    /** Số lần cần xem đã cũ hơn khoảng đang chọn. */
    olderOpen: number
  }[]
  rows: StockVariance[]
}

const KEY = "inventory"

function client() {
  if (!httpClient) throw new Error("Kho cần kết nối máy chủ.")
  return httpClient
}

function useInventoryQuery<T>(path: string, enabled = true) {
  const venueId = useSession((state) => state.principal?.venueId ?? null)
  return useQuery({
    queryKey: [KEY, venueId, path],
    queryFn: () => client().get<T>(`/inventory${path}`),
    enabled: enabled && httpClient !== null,
    staleTime: 10_000,
  })
}

export const useStockItems = () => useInventoryQuery<StockItemList>("/items")
export const useStockItem = (itemId: number | null) =>
  useInventoryQuery<StockItemDetail>(`/items/${itemId}`, itemId !== null)
export const useStockHistory = () => useInventoryQuery<StockHistory>("/history")

/** Gộp mọi quán tài khoản này xem được; chạy ngoài hub thì chỉ có quán hiện tại. */
export const useInventoryOverview = () => useInventoryQuery<CombinedInventory>("/overview?scope=all")

export const useStockVariances = (days: number) =>
  useInventoryQuery<StockVarianceList>(`/variances?scope=all&days=${days}`)

export type InventoryWrite =
  | { type: "item.create"; body: StockItemInput }
  | { type: "item.update"; id: number; body: StockItemInput & { code: string; version: number; isActive: boolean } }
  | { type: "document.create"; body: StockDocumentInput }
  | { type: "count.submit"; body: StockCountInput }
  | { type: "document.void" | "count.void"; id: number; body: { version: number; reason: string } }
  | { type: "variance.review"; lineId: number; body: { varianceSeen: number; note?: string | null } }

function target(write: InventoryWrite): ["POST" | "PUT", string] {
  switch (write.type) {
    case "item.create":
      return ["POST", "/items"]
    case "item.update":
      return ["PUT", `/items/${write.id}`]
    case "document.create":
      return ["POST", "/documents"]
    case "count.submit":
      return ["POST", "/counts"]
    case "document.void":
      return ["POST", `/documents/${write.id}/void`]
    case "count.void":
      return ["POST", `/counts/${write.id}/void`]
    case "variance.review":
      return ["POST", `/count-lines/${write.lineId}/review`]
  }
}

/**
 * Ghi kho. `idempotencyKey` do màn hình giữ: bấm lại CÙNG nội dung (mạng rớt) thì gửi lại cùng mã để không ra hai phiếu;
 * sửa nội dung rồi gửi thì phải là mã mới.
 */
export function useInventoryWrite() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ write, idempotencyKey }: { write: InventoryWrite; idempotencyKey: string }) => {
      const [method, path] = target(write)
      return client().request<{ id?: number }>(method, `/inventory${path}`, write.body, { idempotencyKey })
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [KEY] }),
  })
}

const QUANTITY = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 3 })
export const formatQuantity = (value: number): string => QUANTITY.format(value)

export const DOCUMENT_KIND_LABEL: Readonly<Record<DocumentKind, string>> = {
  RECEIPT: "Nhập hàng",
  WASTE: "Ghi hao",
  OTHER_OUT: "Xuất khác",
}

export const STOCK_LEVEL_LABEL: Readonly<Record<StockLevel, string>> = {
  UNKNOWN: "Chưa đếm đầu kỳ",
  OUT: "Hết",
  LOW: "Sắp hết",
  OK: "Còn hàng",
}
