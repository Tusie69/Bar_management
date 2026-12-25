/** Mức VAT của hàng trong kho và món bán (Q25, Q54). Đơn vị là điểm cơ bản: 800 = 8%. */
import { AppError } from '../../errors/app-error.js'

/** PO chốt "từ 8% đến 10%". Đổi khoảng này thì đổi cả `web/src/features/inventory/vat-model.ts`. */
export const MIN_ITEM_VAT_BASIS_POINTS = 800
export const MAX_ITEM_VAT_BASIS_POINTS = 1_000

/** `null` = theo mức chung của quán. */
export function parseItemVat(value: unknown): number | null {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isInteger(value)
    || value < MIN_ITEM_VAT_BASIS_POINTS || value > MAX_ITEM_VAT_BASIS_POINTS) {
    throw new AppError(400, 'INVALID_VAT_RATE', 'Mức VAT phải từ 8% đến 10%, hoặc để trống để theo mức chung của quán.')
  }
  return value
}

export type VatSource = 'STOCK_ITEM' | 'OWN' | 'VENUE'

export interface VatDeclaration {
  stockItemId: number | null
  /** Mức của mặt hàng đang nối; `null` khi mặt hàng đó cũng để trống. */
  stockItemRate: number | null
  ownRate: number | null
}

/**
 * Mức VAT của một món bán. Món nối với mặt hàng thì chỉ theo mặt hàng đó; không tính bình quân từ nguyên liệu.
 * `VENUE` nghĩa là chưa ai khai mức cho món này, nên nó nằm trong danh sách chờ Kế toán điền.
 */
export function resolveVat(declaration: VatDeclaration, venueRate: number): { rate: number; source: VatSource } {
  if (declaration.stockItemId !== null) {
    return declaration.stockItemRate === null
      ? { rate: venueRate, source: 'VENUE' }
      : { rate: declaration.stockItemRate, source: 'STOCK_ITEM' }
  }
  return declaration.ownRate === null ? { rate: venueRate, source: 'VENUE' } : { rate: declaration.ownRate, source: 'OWN' }
}
