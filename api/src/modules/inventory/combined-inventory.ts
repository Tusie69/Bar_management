/** Màn Tổng kho: gộp tồn của các quán theo MÃ hàng. Không đoán hai mã khác nhau là một mặt hàng. */
import type { StockLevel } from './stock-balance.js'

export interface VenueInventoryItem {
  id: number
  code: string
  name: string
  category: string
  baseUnit: string
  unitName: string
  unitContent: number
  level: StockLevel
  estimate: number | null
  openVariances: number
}

export interface VenueInventory { venueId: number; venueName: string; salesDeducted: boolean; items: VenueInventoryItem[] }

export interface CombinedInventoryRow {
  code: string
  name: string
  category: string
  unitName: string
  venues: { venueId: number; itemId: number; estimate: number | null; level: StockLevel; openVariances: number }[]
  /** `null` khi có quán chưa đếm đầu kỳ hoặc các quán khai khác đơn vị: một tổng thiếu trông y như một tổng đúng. */
  total: number | null
  unitConflict: boolean
}

const nameKey = (name: string) => name.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('vi-VN')

export function combineInventories(venues: readonly VenueInventory[]) {
  const groups = new Map<string, { venueId: number; item: VenueInventoryItem }[]>()
  const codesByName = new Map<string, Set<string>>()
  for (const venue of venues) {
    for (const item of venue.items) {
      groups.set(item.code, [...(groups.get(item.code) ?? []), { venueId: venue.venueId, item }])
      codesByName.set(nameKey(item.name), (codesByName.get(nameKey(item.name)) ?? new Set()).add(item.code))
    }
  }
  const rows = [...groups.entries()].map(([code, cells]): CombinedInventoryRow => {
    const first = cells[0]!.item
    const unitConflict = cells.some(({ item }) => item.baseUnit !== first.baseUnit || item.unitContent !== first.unitContent)
    const complete = !unitConflict && cells.every(({ item }) => item.estimate !== null)
    return {
      code, name: first.name, category: first.category, unitName: first.unitName,
      venues: cells.map(({ venueId, item }) => ({
        venueId, itemId: item.id, estimate: item.estimate, level: item.level, openVariances: item.openVariances,
      })),
      total: complete ? Math.round(cells.reduce((sum, { item }) => sum + item.estimate! * 1000, 0)) / 1000 : null,
      unitConflict,
    }
  }).sort((a, b) => a.category.localeCompare(b.category, 'vi') || a.name.localeCompare(b.name, 'vi'))
  const cells = rows.flatMap((row) => row.venues)
  return {
    /** `true` chỉ khi mọi quán đang hiện đều trừ đủ hàng đã bán. */
    salesDeducted: venues.length > 0 && venues.every((venue) => venue.salesDeducted),
    venues: venues.map(({ venueId, venueName, salesDeducted }) => ({ venueId, venueName, salesDeducted })),
    rows,
    lowCount: cells.filter((cell) => cell.level === 'LOW' || cell.level === 'OUT').length,
    uncountedCount: cells.filter((cell) => cell.level === 'UNKNOWN').length,
    openVariances: cells.reduce((sum, cell) => sum + cell.openVariances, 0),
    sameNameCodes: [...codesByName.values()].filter((codes) => codes.size > 1).map((codes) => [...codes].sort()),
  }
}

export type CombinedInventory = ReturnType<typeof combineInventories>
