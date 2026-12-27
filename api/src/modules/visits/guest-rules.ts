/**
 * Yêu cầu 27/12/2026 — quán bật "đếm khách theo nhóm" phải nhập đủ số khách và quốc tịch; đặt bàn thêm tên khách.
 * Quán tắt (21GAM) giữ quy tắc cũ, nên route hỏi `guestDetailsRequired` rồi mới gọi hai hàm kiểm.
 */
import { hasPermission } from '../../auth/auth.service.js'
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { readVenueFeatures } from '../venues/venue-features.js'
import { enteredGuestName } from './customer-identity.js'
import type { GuestMix } from './guest-mix.js'

export async function guestDetailsRequired(actor: AuthenticatedActor): Promise<boolean> {
  return (await readVenueFeatures(actor)).guestMix
}

export function requireGuestName(name: string | null | undefined): void {
  if (enteredGuestName(name) === null) throw new AppError(400, 'GUEST_NAME_REQUIRED', 'Cần nhập tên khách.')
}

/**
 * Thiếu nhóm khách thường là app bản cũ, nên câu báo nhắc tải lại. `stored` là nhóm đang lưu khi sửa: số "Chưa rõ" cũ
 * được giữ, không được thêm.
 */
export function requireGuestMix(mix: GuestMix | null | undefined, stored: GuestMix | null = null): void {
  if (!mix) {
    throw new AppError(400, 'GUEST_MIX_REQUIRED', 'Cần nhập quốc tịch cho đủ số khách. Nếu không thấy ô quốc tịch, hãy tải lại app.')
  }
  if (mix.foreignUnknown > (stored?.foreignUnknown ?? 0)) {
    throw new AppError(400, 'GUEST_MIX_REQUIRED', 'Không còn mục "Chưa rõ". Hãy chọn quốc tịch cho từng khách; nếu không thấy đủ ô, hãy tải lại app.')
  }
}

/** Đọc `customerId` client gửi: vắng là không nói gì, `null` là bỏ gắn, số là hồ sơ vừa chạm chọn. */
export async function requestedCustomerId(actor: AuthenticatedActor, value: unknown): Promise<number | null | undefined> {
  if (value === undefined || value === null) return value
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new AppError(400, 'INVALID_CUSTOMER_ID', 'Mã hồ sơ khách không hợp lệ.')
  }
  if (!await hasPermission(actor, 'customer.directory.lookup')) {
    throw new AppError(403, 'PERMISSION_DENIED', 'Tài khoản không có quyền gắn khách cũ.')
  }
  return value
}
