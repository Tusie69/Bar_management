/** Kiểm ngày và khoảng ngày trên đường dẫn của khu Kế toán. */
import { AppError } from '../../errors/app-error.js'
import type { DateRange } from './accounting.repository.js'

/** Một quý. Dài hơn thì xuất từng quý, để một lần xem không kéo cả năm bill về trình duyệt. */
const MAX_RANGE_DAYS = 92

export function dateOf(value: unknown, label: string): string {
  const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    throw new AppError(422, 'INVALID_BUSINESS_DATE', `${label} không hợp lệ.`)
  }
  return value
}

export function rangeOf(query: Record<string, unknown>): DateRange {
  const from = dateOf(query.from, 'Ngày bắt đầu')
  const to = dateOf(query.to, 'Ngày kết thúc')
  if (from > to) throw new AppError(422, 'INVALID_DATE_RANGE', 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.')
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= MAX_RANGE_DAYS) {
    throw new AppError(422, 'INVALID_DATE_RANGE', `Mỗi lần xem tối đa ${MAX_RANGE_DAYS} ngày.`)
  }
  return { from, to }
}
