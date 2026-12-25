/** Việc 505 — phần tính của màn Tổng kho. Thuần, không gọi máy chủ. */
import {
  formatQuantity,
  type CombinedInventory,
  type CombinedInventoryRow,
  type SalesCheck,
  type StockCount,
  type StockCountEntry,
  type StockHistory,
} from "@/features/inventory/inventory-data"
import { venues } from "@/config/admin-hub"
import { foldVietnamese } from "@/lib/text"
import { ApiError } from "@/services/contracts"

export type StockFocus = "ALL" | "LOW" | "VARIANCE" | "UNCOUNTED"
export interface StockFilter {
  search: string
  /** Rỗng = mọi nhóm. */
  category: string
  only: StockFocus
}

type Cell = CombinedInventoryRow["venues"][number]

const FOCUS: Readonly<Record<StockFocus, (cell: Cell) => boolean>> = {
  ALL: () => true,
  LOW: (cell) => cell.level === "LOW" || cell.level === "OUT",
  VARIANCE: (cell) => cell.openVariances > 0,
  UNCOUNTED: (cell) => cell.level === "UNKNOWN",
}

export function filterRows(rows: readonly CombinedInventoryRow[], filter: StockFilter): CombinedInventoryRow[] {
  const needle = foldVietnamese(filter.search)
  return rows.filter(
    (row) =>
      (!filter.category || row.category === filter.category) &&
      row.venues.some(FOCUS[filter.only]) &&
      (foldVietnamese(row.name).includes(needle) || foldVietnamese(row.code).includes(needle)),
  )
}

export const categoriesOf = (rows: readonly CombinedInventoryRow[]): string[] =>
  [...new Set(rows.map((row) => row.category))].sort((a, b) => a.localeCompare(b, "vi"))

export const venueNameOf = (venueId: number): string =>
  venues.find((venue) => venue.id === venueId)?.name ?? `Quán ${venueId}`

/**
 * Quán tài khoản đã đăng nhập được nhưng máy chủ không đưa vào bảng: phiên ở đó vừa hết, hoặc thiếu quyền kho. Tổng khi
 * đó thiếu hẳn một quán, nên phải nói ra.
 */
export const absentVenueNames = (
  data: Pick<CombinedInventory, "venues">,
  sessionVenueIds: readonly number[],
): string[] => sessionVenueIds.filter((id) => !data.venues.some((venue) => venue.venueId === id)).map(venueNameOf)

/** Vì sao máy chủ không cho tổng. Web không tự cộng: một tổng thiếu trông y như một tổng đúng. */
export function missingTotalReason(row: CombinedInventoryRow): string | null {
  if (row.total !== null) return null
  return row.unitConflict ? "Khác dung tích" : "Chưa đếm đủ"
}

/** Tiền lệch ước theo giá nhập gần nhất, trước VAT. Chưa có giá thì `null`, không coi là 0 đồng. */
export function varianceAmountVnd(variance: number | null, lastUnitPriceVnd: number | null): number | null {
  return variance === null || lastUnitPriceVnd === null ? null : Math.round(variance * lastUnitPriceVnd)
}

export const signedQuantity = (value: number): string =>
  (value > 0 ? "+" : value < 0 ? "−" : "") + formatQuantity(Math.abs(value))

/** Số lệch là dấu hiệu để hỏi lại, nên câu chữ chỉ nêu chỗ cần kiểm, không kết luận về người. */
export function varianceHint(
  entry: Pick<StockCountEntry, "variance" | "needsReview" | "reviewedAt" | "salesCheck" | "missingRecipes">,
): string {
  const variance = entry.variance ?? 0
  const check = entry.salesCheck ?? "OFF"
  if (variance === 0) return "Khớp sổ."
  if (variance < 0 && check === "PARTIAL")
    return "Chưa kết luận được, vì app bắt đầu trừ hàng đã bán ở giữa hai lần đếm."
  if (variance < 0 && check === "MISSING") return `Chưa kết luận được. ${missingRecipeText(entry.missingRecipes ?? [])}`
  if (check !== "OFF" && !entry.needsReview && !entry.reviewedAt)
    return "Lệch nhỏ, nằm trong mức sai số khi đếm bằng mắt."
  if (variance > 0) return "Đếm nhiều hơn sổ. Nên kiểm lại phiếu nhập còn thiếu hoặc lần đếm trước."
  return check === "FULL"
    ? "Đếm ít hơn sổ. Nên hỏi lại phiếu hao, phiếu xuất và cách đếm."
    : "Đếm ít hơn sổ là bình thường lúc này, vì chưa trừ hàng đã bán."
}

/** Món đã bán mà chưa có công thức, nên app chưa biết đã dùng bao nhiêu hàng. */
export function missingRecipeText(dishes: readonly string[]): string {
  const rest = dishes.length - 3
  return `Món đã bán chưa có công thức: ${dishes.slice(0, 3).join(", ")}${rest > 0 ? ` và ${rest} món khác` : ""}.`
}

/** Vì sao số "đáng lẽ còn" chưa chắc; `null` khi đã trừ đủ hàng bán. */
export function estimateCaution(check: SalesCheck | undefined, missing: readonly string[]): string | null {
  if (check === "FULL") return null
  if (check === "MISSING") return `Số đáng lẽ còn có thể cao hơn thực tế. ${missingRecipeText(missing)}`
  if (check === "PARTIAL")
    return "App bắt đầu trừ hàng đã bán sau lần đếm gần nhất, nên số đáng lẽ còn chưa trừ hết. Đếm lại là đúng."
  return "Chưa trừ hàng đã bán, nên số đáng lẽ còn có thể cao hơn thực tế và đếm ít hơn sổ là bình thường."
}

export interface SameNameGroup {
  name: string
  codes: { code: string; venueNames: string[] }[]
}

export function sameNameGroups(data: CombinedInventory): SameNameGroup[] {
  const rows = new Map(data.rows.map((row) => [row.code, row]))
  const venueNames = new Map(data.venues.map((venue) => [venue.venueId, venue.venueName]))
  return data.sameNameCodes.map((codes) => ({
    name: rows.get(codes[0])?.name ?? codes[0],
    codes: codes.map((code) => ({
      code,
      venueNames: (rows.get(code)?.venues ?? []).map((cell) => venueNames.get(cell.venueId) ?? `Quán ${cell.venueId}`),
    })),
  }))
}

/** `/history` chỉ trả 50 lần đếm gần nhất, nên lần cũ hơn không có `version` để hủy. */
export type CountLookup = { state: "READY"; count: StockCount } | { state: "VOIDED" } | { state: "TOO_OLD" }

export function findCount(history: StockHistory, countId: number): CountLookup {
  const count = history.counts.find((candidate) => candidate.id === countId)
  if (!count) return { state: "TOO_OLD" }
  return count.voidedAt === null ? { state: "READY", count } : { state: "VOIDED" }
}

/** `reloaded`: đã đọc lại được số mới hay chưa. Không bao giờ để người xem bấm tiếp trên số cũ mà không biết. */
export function writeErrorMessage(error: unknown, reloaded: boolean): string {
  if (error instanceof ApiError && error.code === "VERSION_CONFLICT") {
    return reloaded
      ? "Số vừa đổi vì có phiếu hoặc lần đếm mới. Đã tải lại, hãy xem số mới trước khi bấm tiếp."
      : "Số vừa đổi nhưng chưa tải lại được. Hãy bấm Tải lại trước khi làm tiếp."
  }
  return error instanceof Error ? error.message : "Chưa lưu được. Hãy thử lại."
}
