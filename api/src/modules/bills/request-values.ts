/** Đọc giá trị người dùng gửi lên, dùng chung cho các route thu tiền. Chỉ kiểm hình dạng, không kiểm luật nghiệp vụ. */
import { AppError } from '../../errors/app-error.js'
import { assertNoteHasNoPhoneNumber } from '../../security/note-privacy.js'

export function positiveInteger(value: unknown, code: string, message: string): number {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) throw new AppError(400, code, message)
    return value
  }
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) throw new AppError(400, code, message)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new AppError(400, code, message)
  return parsed
}

export function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(400, 'INVALID_BODY', 'Nội dung yêu cầu không hợp lệ.')
  }
  return value as Record<string, unknown>
}

/** Lý do gõ tay: 3–200 ký tự, không có số điện thoại. */
export function reasonText(value: unknown, code: string): string {
  const reason = typeof value === 'string' ? value.trim() : ''
  if (reason.length < 3 || reason.length > 200) throw new AppError(422, code, 'Ghi lý do từ 3 đến 200 ký tự.')
  assertNoteHasNoPhoneNumber(reason)
  return reason
}

const MAX_AMOUNT_VND = 4_950_000_000_000

/** Số tiền nguyên VND trong thân JSON; `min` là 0 khi được phép bằng không. */
export function moneyValue(value: unknown, code: string, min: 0 | 1 = 1): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > MAX_AMOUNT_VND) {
    throw new AppError(422, code, 'Số tiền phải là số nguyên, đơn vị đồng.')
  }
  return value
}
