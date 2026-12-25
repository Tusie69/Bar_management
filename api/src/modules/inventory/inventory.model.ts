/** Việc 505 — kiểm dữ liệu gửi lên của kho. Khoá lạ bị từ chối để `venueId` không bao giờ đi lọt qua body. */
import { AppError } from '../../errors/app-error.js'
import type { CountCycle } from './stock-balance.js'
import { parseItemVat } from './vat-rate.js'

export const BASE_UNITS = ['ML', 'G', 'PIECE'] as const
export type BaseUnit = typeof BASE_UNITS[number]
export const DOCUMENT_KINDS = ['RECEIPT', 'WASTE', 'OTHER_OUT'] as const
export type DocumentKind = typeof DOCUMENT_KINDS[number]

export const MAX_UNITS = 100_000
const MAX_AMOUNT_VND = 1_000_000_000_000

export interface StockItemInput {
  code: string
  name: string
  category: string
  baseUnit: BaseUnit
  unitName: string
  unitContent: number
  countsTenths: boolean
  countCycle: CountCycle
  minQuantity: number | null
  /** Bỏ trống trường (`undefined`) = người gửi không nói gì về VAT: giữ mức đang có. `null` = theo mức chung của quán. */
  vatRateBasisPoints?: number | null
}
export interface StockItemUpdate extends StockItemInput { version: number; isActive: boolean }

export type LineTiming = 'BEFORE_LAST_COUNT' | 'AFTER_LAST_COUNT'
export interface DocumentLineInput {
  itemId: number
  quantity: number
  amountVnd: number | null
  /** Hàng về trước hay sau lần đếm gần nhất. `lastCountId` là lần đếm mà người nhập đã nhìn thấy khi trả lời. */
  timing: { answer: LineTiming; lastCountId: number } | null
}
export interface DocumentInput {
  kind: DocumentKind
  supplierName: string | null
  reason: string | null
  lines: DocumentLineInput[]
}
export interface CountInput {
  note: string | null
  lines: { itemId: number; fullUnits: number; openTenths: number }[]
}

const bad = (code: string, message: string) => new AppError(400, code, message)

export function objectOf(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw bad('INVALID_BODY', 'Dữ liệu gửi lên không hợp lệ.')
  const body = value as Record<string, unknown>
  const unknown = Object.keys(body).find((key) => !required.includes(key) && !optional.includes(key))
  if (unknown !== undefined) throw bad('INVALID_BODY', `Không nhận trường ${unknown}.`)
  const missing = required.find((key) => !(key in body))
  if (missing !== undefined) throw bad('INVALID_BODY', `Thiếu trường ${missing}.`)
  return body
}

function text(value: unknown, label: string, max: number): string {
  const trimmed = typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ') : ''
  if (!trimmed || trimmed.length > max) throw bad('INVALID_STOCK_TEXT', `${label} phải có từ 1 đến ${max} ký tự.`)
  return trimmed
}

function optionalText(value: unknown, label: string, max: number): string | null {
  return value === undefined || value === null || value === '' ? null : text(value, label, max)
}

export function positiveId(value: unknown, label = 'Mã'): number {
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed <= 0) throw bad('INVALID_ID', `${label} không hợp lệ.`)
  return parsed
}

function wholeNumber(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw bad('INVALID_STOCK_NUMBER', `${label} phải là số nguyên từ ${min} đến ${max}.`)
  }
  return value
}

/** Số lượng theo đơn vị chứa, tối đa ba số lẻ. Nhiều hơn ba số lẻ bị từ chối thay vì làm tròn âm thầm. */
function units(value: unknown, label: string, allowZero: boolean): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (!allowZero && value === 0) || value > MAX_UNITS
    || Math.abs(value * 1000 - Math.round(value * 1000)) > 1e-6) {
    throw bad('INVALID_STOCK_QUANTITY', `${label} phải là số ${allowZero ? 'không âm' : 'lớn hơn 0'}, tối đa ba số lẻ.`)
  }
  return value
}

/** "Gin Bombay 700ml" → GIN-BOMBAY-700ML. Cùng tên ở ba quán ra cùng mã, nên Tổng kho tự gộp đúng. */
export function stockCodeFromName(name: string): string {
  return name.normalize('NFD').replace(/\p{M}/gu, '').replace(/[đĐ]/g, 'd').toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '')
}

const ITEM_KEYS = ['name', 'category', 'baseUnit', 'unitName', 'unitContent', 'countsTenths', 'countCycle'] as const

function itemFields(body: Record<string, unknown>): StockItemInput {
  const name = text(body.name, 'Tên hàng', 160)
  const code = body.code === undefined || body.code === null || body.code === ''
    ? stockCodeFromName(name)
    : typeof body.code === 'string' ? body.code.trim().toUpperCase() : ''
  if (!/^[A-Z0-9][A-Z0-9-]{0,39}$/.test(code)) throw bad('INVALID_STOCK_CODE', 'Mã hàng chỉ gồm chữ không dấu, số và dấu gạch, tối đa 40 ký tự.')
  if (!(BASE_UNITS as readonly unknown[]).includes(body.baseUnit)) throw bad('INVALID_STOCK_UNIT', 'Đơn vị gốc phải là ML, G hoặc PIECE.')
  if (body.countCycle !== 'SHIFT' && body.countCycle !== 'WEEK') throw bad('INVALID_COUNT_CYCLE', 'Nhịp đếm phải là SHIFT hoặc WEEK.')
  if (typeof body.countsTenths !== 'boolean') throw bad('INVALID_BODY', 'countsTenths phải là true hoặc false.')
  return {
    code, name,
    category: text(body.category, 'Nhóm hàng', 80),
    baseUnit: body.baseUnit as BaseUnit,
    unitName: text(body.unitName, 'Tên đơn vị', 30),
    unitContent: wholeNumber(body.unitContent, 'Dung tích một đơn vị', 1, 1_000_000),
    countsTenths: body.countsTenths,
    countCycle: body.countCycle,
    minQuantity: body.minQuantity === undefined || body.minQuantity === null ? null : units(body.minQuantity, 'Mức tối thiểu', true),
    ...(body.vatRateBasisPoints === undefined ? {} : { vatRateBasisPoints: parseItemVat(body.vatRateBasisPoints) }),
  }
}

export const parseStockItem = (value: unknown): StockItemInput => itemFields(objectOf(value, ITEM_KEYS, ['code', 'minQuantity', 'vatRateBasisPoints']))

export function parseStockItemUpdate(value: unknown): StockItemUpdate {
  const body = objectOf(value, [...ITEM_KEYS, 'code', 'minQuantity', 'version', 'isActive'], ['vatRateBasisPoints'])
  if (typeof body.isActive !== 'boolean') throw bad('INVALID_BODY', 'isActive phải là true hoặc false.')
  return { ...itemFields(body), isActive: body.isActive, version: positiveId(body.version, 'Phiên bản') }
}

function lineArray(value: unknown): unknown[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 300) throw bad('INVALID_STOCK_LINES', 'Cần từ 1 đến 300 mặt hàng.')
  return value
}

function assertUnique(itemIds: number[]): void {
  if (new Set(itemIds).size !== itemIds.length) throw bad('DUPLICATE_STOCK_ITEM', 'Mỗi mặt hàng chỉ được có một dòng.')
}

export function parseDocument(value: unknown): DocumentInput {
  const body = objectOf(value, ['kind', 'lines'], ['supplierName', 'reason'])
  if (!(DOCUMENT_KINDS as readonly unknown[]).includes(body.kind)) throw bad('INVALID_DOCUMENT_KIND', 'Loại phiếu không hợp lệ.')
  const kind = body.kind as DocumentKind
  const lines = lineArray(body.lines).map((entry): DocumentLineInput => {
    const line = objectOf(entry, ['itemId', 'quantity'], ['amountVnd', 'timing', 'lastCountId'])
    if (line.timing !== undefined && line.timing !== 'BEFORE_LAST_COUNT' && line.timing !== 'AFTER_LAST_COUNT') {
      throw bad('INVALID_STOCK_TIMING', 'Thời điểm so với lần đếm không hợp lệ.')
    }
    if (kind !== 'RECEIPT' && line.amountVnd !== undefined && line.amountVnd !== null) {
      throw bad('INVALID_STOCK_AMOUNT', 'Chỉ phiếu nhập mới có thành tiền.')
    }
    return {
      itemId: positiveId(line.itemId, 'Mặt hàng'),
      quantity: units(line.quantity, 'Số lượng', false),
      amountVnd: kind === 'RECEIPT' ? wholeNumber(line.amountVnd, 'Thành tiền', 0, MAX_AMOUNT_VND) : null,
      timing: line.timing === undefined ? null : { answer: line.timing, lastCountId: positiveId(line.lastCountId, 'Lần đếm') },
    }
  })
  assertUnique(lines.map((line) => line.itemId))
  return {
    kind, lines,
    supplierName: kind === 'RECEIPT' ? optionalText(body.supplierName, 'Nhà cung cấp', 160) : null,
    reason: kind === 'RECEIPT' ? optionalText(body.reason, 'Ghi chú', 200) : text(body.reason, 'Lý do', 200),
  }
}

export function parseCount(value: unknown): CountInput {
  const body = objectOf(value, ['lines'], ['note'])
  const lines = lineArray(body.lines).map((entry) => {
    const line = objectOf(entry, ['itemId', 'fullUnits', 'openTenths'])
    return {
      itemId: positiveId(line.itemId, 'Mặt hàng'),
      fullUnits: wholeNumber(line.fullUnits, 'Số nguyên', 0, MAX_UNITS - 1),
      openTenths: wholeNumber(line.openTenths, 'Phần mười', 0, 9),
    }
  })
  assertUnique(lines.map((line) => line.itemId))
  return { note: optionalText(body.note, 'Ghi chú', 200), lines }
}

export function parseVoid(value: unknown): { version: number; reason: string } {
  const body = objectOf(value, ['version', 'reason'])
  return { version: positiveId(body.version, 'Phiên bản'), reason: text(body.reason, 'Lý do hủy', 200) }
}

export function parseReview(value: unknown): { varianceSeen: number; note: string | null } {
  const body = objectOf(value, ['varianceSeen'], ['note'])
  if (typeof body.varianceSeen !== 'number' || !Number.isFinite(body.varianceSeen)) throw bad('INVALID_BODY', 'Số lệch đã xem không hợp lệ.')
  return { varianceSeen: body.varianceSeen, note: optionalText(body.note, 'Ghi chú', 200) }
}
