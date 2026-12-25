/** Việc 505 — phần tính thuần của màn thủ kho: đọc số, lọc danh sách, dựng nội dung gửi, giữ mã chống trùng. */
import { foldVietnamese } from "@/lib/text"
import type {
  BaseUnit,
  CountCycle,
  DocumentKind,
  StockCount,
  StockCountInput,
  StockDocument,
  StockDocumentInput,
  StockDocumentLineInput,
  StockHistory,
  StockItem,
  StockItemInput,
  StockTimingRequired,
} from "./inventory-data"
import { parseVat, vatInputText } from "./vat-model"

const MAX_UNITS = 100_000
const MAX_LINES = 300
const MAX_AMOUNT_VND = 1_000_000_000_000

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }
type Built<T, E> = { ok: true; body: T } | { ok: false; errors: E }

const clean = (text: string) => text.normalize("NFC").trim().replace(/\s+/g, " ")

// ---------------------------------------------------------------- đọc số ----------------------------------------------

export function parseQuantity(text: string, { allowZero = false } = {}): Parsed<number> {
  const value = text.trim()
  if (!value) return { ok: false, error: "Ghi số lượng." }
  // Ở Việt Nam "1.500" thường là một nghìn rưỡi, còn máy đọc là 1,5: hỏi lại, không đoán.
  if (/^[1-9]\d{0,2}\.\d{3}$/.test(value)) {
    const [whole, rest] = value.split(".") as [string, string]
    return { ok: false, error: `Ghi ${whole}${rest} hoặc ${whole},${rest.replace(/0+$/, "") || "0"} cho rõ.` }
  }
  if (!/^\d+([.,]\d{1,3})?$/.test(value)) return { ok: false, error: "Chỉ ghi số, tối đa 3 số lẻ." }
  const parsed = Number(value.replace(",", "."))
  if (parsed > MAX_UNITS) return { ok: false, error: "Số quá lớn." }
  if (parsed === 0 && !allowZero) return { ok: false, error: "Số phải lớn hơn 0." }
  return { ok: true, value: parsed }
}

/** Số nguyên, có thể chấm hàng nghìn. `null` khi không đọc được. */
function parseWhole(text: string): number | null {
  const value = text.trim()
  return /^(\d+|\d{1,3}(\.\d{3})+)$/.test(value) ? Number(value.replaceAll(".", "")) : null
}

export function formatAmountInput(text: string): string {
  const digits = text.replace(/\D/g, "").replace(/^0+(?=\d)/, "")
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".")
}

export function parseAmount(text: string): Parsed<number> {
  const value = parseWhole(text)
  if (value === null) return { ok: false, error: "Ghi thành tiền. Hàng tặng ghi 0." }
  return value > MAX_AMOUNT_VND ? { ok: false, error: "Số tiền quá lớn." } : { ok: true, value }
}

export function unitPrice(quantity: string, amount: string): number | null {
  const units = parseQuantity(quantity)
  const money = parseAmount(amount)
  return units.ok && money.ok ? Math.round(money.value / units.value) : null
}

// --------------------------------------------------------------- danh sách --------------------------------------------

function matches(item: StockItem, query: string): boolean {
  const text = foldVietnamese(`${item.name} ${item.category} ${item.code}`)
  return foldVietnamese(query)
    .split(/\s+/)
    .every((word) => text.includes(word))
}

export function searchItems(items: readonly StockItem[], query: string, { hidden = false } = {}): StockItem[] {
  return items.filter((item) => item.isActive !== hidden && matches(item, query))
}

export function filterCountItems(
  items: readonly StockItem[],
  { query, all, draft }: { query: string; all: boolean; draft: CountDraft },
): StockItem[] {
  const shown = searchItems(items, query).filter((item) => all || item.due || item.id in draft)
  return [...shown.filter((item) => item.due), ...shown.filter((item) => !item.due)]
}

export function shortages(items: readonly StockItem[]): StockItem[] {
  const active = items.filter((item) => item.isActive)
  return [...active.filter((item) => item.level === "OUT"), ...active.filter((item) => item.level === "LOW")]
}

// ----------------------------------------------------------------- phiếu ----------------------------------------------

type Timing = NonNullable<StockDocumentLineInput["timing"]>
export type TimingAnswers = Record<number, Timing>

export interface DocumentDraftLine {
  itemId: number
  itemName: string
  quantity: string
  amount: string
  timing: { answer: Timing; lastCountId: number } | null
}
export interface DocumentDraft {
  supplierName: string
  reason: string
  lines: DocumentDraftLine[]
}
export interface DocumentErrors {
  form?: string
  reason?: string
  lines: Record<number, { item?: string; quantity?: string; amount?: string }>
}

export const emptyDocument = (): DocumentDraft => ({ supplierName: "", reason: "", lines: [] })
export const documentIsBlank = (draft: DocumentDraft) =>
  !draft.lines.length && !draft.supplierName.trim() && !draft.reason.trim()

/** Chạm để chọn, chạm lại để bỏ. Dòng đã ghi số thì không bỏ bằng một lần chạm nhầm. */
export function toggleLine(draft: DocumentDraft, item: StockItem): DocumentDraft {
  const existing = draft.lines.find((line) => line.itemId === item.id)
  if (existing && (existing.quantity || existing.amount)) return draft
  return {
    ...draft,
    lines: existing
      ? draft.lines.filter((line) => line !== existing)
      : [...draft.lines, { itemId: item.id, itemName: item.name, quantity: "", amount: "", timing: null }],
  }
}

export function documentTotal(draft: DocumentDraft): number {
  return draft.lines.reduce((total, line) => {
    const amount = parseAmount(line.amount)
    return total + (amount.ok ? amount.value : 0)
  }, 0)
}

export function buildDocument(
  kind: DocumentKind,
  draft: DocumentDraft,
  items: readonly StockItem[],
): Built<StockDocumentInput, DocumentErrors> {
  const receipt = kind === "RECEIPT"
  const active = new Set(items.filter((item) => item.isActive).map((item) => item.id))
  const errors: DocumentErrors = { lines: {} }
  const reason = clean(draft.reason)
  if (!receipt && !reason) errors.reason = "Ghi lý do."
  if (!draft.lines.length) errors.form = "Chọn ít nhất một mặt hàng."
  if (draft.lines.length > MAX_LINES) errors.form = `Mỗi phiếu tối đa ${MAX_LINES} mặt hàng.`

  const lines = draft.lines.map((line): StockDocumentLineInput => {
    const quantity = parseQuantity(line.quantity)
    const amount = parseAmount(line.amount)
    const found = {
      ...(active.has(line.itemId) ? {} : { item: "Hàng này đã ẩn. Hãy bỏ khỏi phiếu." }),
      ...(quantity.ok ? {} : { quantity: quantity.error }),
      ...(!receipt || amount.ok ? {} : { amount: amount.error }),
    }
    if (Object.keys(found).length) errors.lines[line.itemId] = found
    return {
      itemId: line.itemId,
      quantity: quantity.ok ? quantity.value : 0,
      ...(receipt ? { amountVnd: amount.ok ? amount.value : 0 } : {}),
      ...(line.timing ? { timing: line.timing.answer, lastCountId: line.timing.lastCountId } : {}),
    }
  })
  if (errors.form || errors.reason || Object.keys(errors.lines).length) return { ok: false, errors }
  const supplierName = clean(draft.supplierName)
  return {
    ok: true,
    body: receipt ? { kind, ...(supplierName ? { supplierName } : {}), lines } : { kind, reason, lines },
  }
}

export function answerTimings(
  draft: DocumentDraft,
  asked: StockTimingRequired["items"],
  answers: TimingAnswers,
): DocumentDraft {
  const counts = new Map(asked.map((entry) => [entry.itemId, entry.lastCountId]))
  return {
    ...draft,
    lines: draft.lines.map((line) => {
      const lastCountId = counts.get(line.itemId)
      const answer = answers[line.itemId]
      return lastCountId !== undefined && answer ? { ...line, timing: { answer, lastCountId } } : line
    }),
  }
}

/** Có lần đếm mới thì câu trả lời cũ hết đúng; bỏ đi để máy chủ hỏi lại, nếu không phiếu sẽ bị từ chối mãi. */
export const clearTimings = (draft: DocumentDraft): DocumentDraft => ({
  ...draft,
  lines: draft.lines.map((line) => ({ ...line, timing: null })),
})

// ---------------------------------------------------------------- đếm hàng --------------------------------------------

/** Giữ nguyên chữ người dùng gõ; `null` ở phần mười là chưa chọn. */
export interface CountEntry {
  full: string
  tenths: number | null
}
/** Không có khoá nghĩa là chưa đếm. */
export type CountDraft = Record<number, CountEntry>
export interface CountErrors {
  form?: string
  lines: Record<number, string>
}

export function setCountEntry(draft: CountDraft, itemId: number, change: Partial<CountEntry>): CountDraft {
  const { [itemId]: before = { full: "", tenths: null }, ...rest } = draft
  const next = { ...before, ...change }
  return next.full.trim() === "" && next.tenths === null ? rest : { ...rest, [itemId]: next }
}

function parseEntry(entry: CountEntry): { fullUnits: number; openTenths: number } | null {
  const full = entry.full.trim()
  if (!/^\d{0,5}$/.test(full)) return null
  return { fullUnits: Number(full), openTenths: entry.tenths ?? 0 }
}

export function countEntryText(entry: CountEntry | undefined, item: StockItem): string | null {
  const parsed = entry && parseEntry(entry)
  if (!parsed) return null
  return `${parsed.fullUnits}${parsed.openTenths ? `,${parsed.openTenths}` : ""} ${item.unitName}`
}

/** Mặt hàng đã ghi số nhưng vừa bị ẩn ở máy khác. */
export function staleItemIds(draft: CountDraft, items: readonly StockItem[]): number[] {
  const active = new Set(items.filter((item) => item.isActive).map((item) => item.id))
  return Object.keys(draft)
    .map(Number)
    .filter((id) => !active.has(id))
}

export function buildCount(
  draft: CountDraft,
  note: string,
  items: readonly StockItem[],
): Built<StockCountInput, CountErrors> {
  const byId = new Map(items.map((item) => [item.id, item]))
  const stale = new Set(staleItemIds(draft, items))
  const errors: CountErrors = { lines: {} }
  const lines: StockCountInput["lines"] = []
  for (const [key, entry] of Object.entries(draft)) {
    const itemId = Number(key)
    const parsed = parseEntry(entry)
    if (stale.has(itemId)) errors.form = "Có mặt hàng đã ẩn. Hãy bỏ số của hàng đó."
    else if (!parsed) errors.lines[itemId] = "Chai nguyên phải là số nguyên, tối đa 5 chữ số."
    else if (parsed.openTenths && !byId.get(itemId)?.countsTenths) errors.lines[itemId] = "Hàng này chỉ đếm số nguyên."
    else lines.push({ itemId, ...parsed })
  }
  const total = Object.keys(draft).length
  if (!total) errors.form = "Chưa ghi số mặt hàng nào."
  if (total > MAX_LINES) errors.form = `Mỗi lần lưu tối đa ${MAX_LINES} mặt hàng.`
  if (errors.form || Object.keys(errors.lines).length) return { ok: false, errors }
  const cleanNote = clean(note)
  return { ok: true, body: { ...(cleanNote ? { note: cleanNote } : {}), lines } }
}

// ---------------------------------------------------------------- mặt hàng --------------------------------------------

export interface ItemDraft {
  code: string
  name: string
  category: string
  baseUnit: BaseUnit
  unitName: string
  unitContent: string
  countsTenths: boolean
  countCycle: CountCycle
  minQuantity: string
  vat: string
}
export type ItemErrors = Partial<Record<keyof ItemDraft, string>>

export const emptyItemDraft = (): ItemDraft => ({
  code: "",
  name: "",
  category: "",
  baseUnit: "ML",
  unitName: "Chai",
  unitContent: "",
  countsTenths: true,
  countCycle: "WEEK",
  minQuantity: "",
  vat: "",
})

export const itemDraftOf = (item: StockItem): ItemDraft => ({
  code: item.code,
  name: item.name,
  category: item.category,
  baseUnit: item.baseUnit,
  unitName: item.unitName,
  unitContent: String(item.unitContent),
  countsTenths: item.countsTenths,
  countCycle: item.countCycle,
  minQuantity: item.minQuantity === null ? "" : String(item.minQuantity).replace(".", ","),
  vat: vatInputText(item.vatRateBasisPoints),
})

export function buildItem(draft: ItemDraft): Built<StockItemInput, ItemErrors> {
  const errors: ItemErrors = {}
  const code = draft.code.trim().toUpperCase()
  const name = clean(draft.name)
  const category = clean(draft.category)
  const unitName = clean(draft.unitName)
  const content = parseWhole(draft.unitContent)
  const min = draft.minQuantity.trim() ? parseQuantity(draft.minQuantity, { allowZero: true }) : null
  const vat = parseVat(draft.vat)
  if (code && !/^[A-Z0-9][A-Z0-9-]{0,39}$/.test(code)) errors.code = "Chỉ dùng chữ không dấu, số và dấu gạch."
  if (!name) errors.name = "Ghi tên hàng."
  if (!category) errors.category = "Ghi nhóm hàng."
  if (!unitName) errors.unitName = "Ghi đơn vị đếm."
  if (content === null || content < 1 || content > 1_000_000) errors.unitContent = "Ghi số nguyên từ 1 đến 1.000.000."
  if (min && !min.ok) errors.minQuantity = min.error
  if (!vat.ok) errors.vat = vat.error
  if (Object.keys(errors).length || content === null) return { ok: false, errors }
  return {
    ok: true,
    body: {
      ...(code ? { code } : {}),
      name,
      category,
      baseUnit: draft.baseUnit,
      unitName,
      unitContent: content,
      countsTenths: draft.countsTenths,
      countCycle: draft.countCycle,
      minQuantity: min?.ok ? min.value : null,
      vatRateBasisPoints: vat.ok ? vat.value : null,
    },
  }
}

// ------------------------------------------------------------- mã chống trùng -----------------------------------------

/**
 * Mỗi nội dung một mã, nhớ tới khi lưu xong: mạng rớt giữa chừng thì không biết máy chủ đã nhận hay chưa, nên gửi lại
 * đúng nội dung đó (kể cả sau khi sửa đi sửa lại) phải dùng mã cũ. `reset` khi đã lưu hoặc bỏ nháp.
 */
export interface KeyKeeper {
  keyFor: (content: unknown) => string
  reset: () => void
}
export function createKeyKeeper(newKey: () => string): KeyKeeper {
  const keys = new Map<string, string>()
  return {
    keyFor(content) {
      const text = JSON.stringify(content)
      const key = keys.get(text) ?? newKey()
      keys.set(text, key)
      return key
    },
    reset: () => keys.clear(),
  }
}

// ---------------------------------------------------------------- gần đây ---------------------------------------------

export type HistoryEntry =
  | { key: string; at: string; type: "document"; entry: StockDocument }
  | { key: string; at: string; type: "count"; entry: StockCount }

export function mergeHistory(history: StockHistory): HistoryEntry[] {
  return [
    ...history.documents.map((entry) => ({
      key: `document-${entry.id}`,
      at: entry.createdAt,
      type: "document" as const,
      entry,
    })),
    ...history.counts.map((entry) => ({
      key: `count-${entry.id}`,
      at: entry.countedAt,
      type: "count" as const,
      entry,
    })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}
