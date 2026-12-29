/** Đợt 4 — tách bill theo món và gộp bill nhiều bàn. Chạy sau công tắc `splitMerge`. */
import { requireHttp, type BillLine, type BillMergeRef, type BillQr } from "./bills-http-client"
import type { BillGroup, CollectGroupInput } from "./cashier-http"
import { acknowledgingPending } from "./pending-acknowledgement"

/* ----------------------------------- tách ---------------------------------- */

/** Một dòng đơn còn phần chưa thu. */
export interface SplitItem {
  orderLineId: number
  orderRound: number
  itemName: string
  variantDisplayName: string
  note: string | null
  unitPriceVnd: number
  quantity: number
}

/** Tờ tách chưa thu của bàn; lần tách sau không đụng tới nó. */
export interface UnpaidSplit {
  billId: number
  billCode: string
  totalVnd: number
  note: string | null
}

export interface SplitDraft {
  items: SplitItem[]
  splitBills: UnpaidSplit[]
  /** Tạm tính chưa thu người bấm đã thấy; gửi lại nguyên vẹn để máy chủ biết không ai vừa đổi bill. */
  openBillIds: number[]
}

export interface SplitSelection {
  orderLineId: number
  quantity: number
}

export interface SplitTotals {
  subtotalVnd: number
  vatVnd: number
  roundingAdjustmentVnd: number
  totalVnd: number
}

export interface SplitPreview {
  now: { totals: SplitTotals }
  rest: { totals: SplitTotals }
  extraRoundingVnd: number
}

export interface SplitResult {
  now: { id: number; billCode: string; totalVnd: number }
  rest: { id: number; billCode: string; totalVnd: number } | null
}

export async function fetchSplitDraft(visitId: number): Promise<SplitDraft> {
  return (await requireHttp().get<{ draft: SplitDraft }>(`/bills/session/${visitId}/split`)).draft
}

export async function previewSplit(visitId: number, selection: readonly SplitSelection[]): Promise<SplitPreview> {
  return (await requireHttp().post<{ preview: SplitPreview }>("/bills/split/preview", { visitId, selection })).preview
}

export async function splitBill(
  input: {
    visitId: number
    selection: SplitSelection[]
    openBillIds: number[]
    expectedNowTotalVnd: number
    note?: string
  },
  idempotencyKey: string,
): Promise<SplitResult> {
  return acknowledgingPending(idempotencyKey, (ack) =>
    requireHttp().post<SplitResult>("/bills/split", { ...input, idempotencyKey, ...ack }),
  )
}

/** Bỏ một tờ tách chưa thu: món về lại phần còn lại của bàn. */
export async function undoSplit({ billId }: { billId: number }, idempotencyKey: string): Promise<void> {
  await requireHttp().post(`/bills/${billId}/unsplit`, { idempotencyKey })
}

/* ----------------------------------- gộp ----------------------------------- */

export interface MergeMoney {
  subtotalVnd: number
  vatVnd: number
  roundingAdjustmentVnd: number
  totalVnd: number
}

export interface MergePlace {
  visitId: number
  tableLabel: string
}

export interface MergeTable extends MergeMoney, MergePlace {
  itemCount: number
  lines: BillLine[]
}

export interface MergePreview extends MergeMoney {
  payer: MergePlace
  /** Bàn trả đứng đầu. */
  tables: MergeTable[]
}

export interface BillMergePart extends MergeMoney, MergePlace {
  billId: number
  billCode: string
  mergedAt: string
  mergedBy: string
  lines: BillLine[]
  needsRecalculation: boolean
  isSplit: boolean
  /** Món của bàn này gọi sau khi gộp, chưa nằm trong bill gộp. */
  newItemCount: number
  newTotalVnd: number
}

export interface BillMerge extends MergeMoney {
  id: number
  status: BillMergeRef["status"]
  payer: MergePlace
  createdAt: string
  createdBy: string
  /** Bill của bàn trả đứng đầu, rồi theo giờ gộp. */
  parts: BillMergePart[]
  qr: BillQr | null
  backupQr: BillQr | null
  /** Lần thu của cả tờ, có khi đã thu. */
  collectionGroupId: number | null
}

export async function previewMerge(input: { payerVisitId: number; visitIds: number[] }): Promise<MergePreview> {
  return (await requireHttp().post<{ preview: MergePreview }>("/bill-merges/preview", input)).preview
}

export async function fetchBillMerge(mergeId: number): Promise<BillMerge> {
  return (await requireHttp().get<{ merge: BillMerge }>(`/bill-merges/${mergeId}`)).merge
}

export async function mergeBills(
  input: { payerVisitId: number; visitIds: number[]; expectedTotalVnd: number },
  idempotencyKey: string,
): Promise<BillMerge> {
  const response = await acknowledgingPending(idempotencyKey, (ack) =>
    requireHttp().post<{ merge: BillMerge }>("/bill-merges", { ...input, idempotencyKey, ...ack }),
  )
  return response.merge
}

/** Thêm một bàn, hoặc món bàn đó vừa gọi, vào tờ đang mở. */
export async function addToMerge(
  { mergeId, ...input }: { mergeId: number; visitId: number; expectedAddedVnd: number },
  idempotencyKey: string,
): Promise<BillMerge> {
  const response = await acknowledgingPending(idempotencyKey, (ack) =>
    requireHttp().post<{ merge: BillMerge }>(`/bill-merges/${mergeId}/bills`, { ...input, idempotencyKey, ...ack }),
  )
  return response.merge
}

export async function removeFromMerge(
  { mergeId, billId }: { mergeId: number; billId: number },
  idempotencyKey: string,
): Promise<BillMerge> {
  const path = `/bill-merges/${mergeId}/bills/${billId}/remove`
  return (await requireHttp().post<{ merge: BillMerge }>(path, { idempotencyKey })).merge
}

export interface CollectMergeInput extends Omit<CollectGroupInput, "billIds" | "keepSeated"> {
  mergeId: number
  /** Bàn trả xong mà khách vẫn ngồi; bàn khác hết nợ thì được trả. */
  keepSeatedVisitIds: number[]
}

export async function collectMerge(
  { mergeId, ...input }: CollectMergeInput,
  idempotencyKey: string,
): Promise<{ group: BillGroup; releasedTables: string[] }> {
  return acknowledgingPending(idempotencyKey, (ack) =>
    requireHttp().post(`/bill-merges/${mergeId}/collect`, { ...input, idempotencyKey, ...ack }),
  )
}
