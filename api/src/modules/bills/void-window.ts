/** Ai được coi là quản lý, và ca nào đang chạy. Dùng chung cho huỷ bill, ghi nợ và két. */
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { getAdminAccessLevel, listRoles } from '../../auth/auth.service.js'
import { applicationNow } from '../../time/application-clock.js'
import { businessDateAt } from '../bookings/business-date.js'
import { getVenueShift } from '../venues/venue-shift.js'
import { AppError } from '../../errors/app-error.js'

/** Chủ quán, hoặc Admin có quyền sửa. Admin chỉ xem và mọi vai trong ca thì không. */
export async function isManager(actor: AuthenticatedActor): Promise<boolean> {
  if ((await listRoles(actor)).includes('OWNER')) return true
  return await getAdminAccessLevel(actor) === 'WRITE'
}

export async function currentBusinessDate(actor: AuthenticatedActor): Promise<string> {
  return businessDateAt(applicationNow(), await getVenueShift(actor))
}

/**
 * Thời hạn huỷ — PO chưa chốt (Q38). Tạm thời: bill của ca đang chạy thì người có quyền huỷ được; bill ca cũ chỉ Chủ quán
 * hoặc Admin có quyền sửa. Đổi luật thì chỉ sửa hàm này.
 */
export async function assertWithinVoidWindow(actor: AuthenticatedActor, billDate: string, currentDate: string): Promise<void> {
  if (billDate >= currentDate || await isManager(actor)) return
  throw new AppError(
    403, 'VOID_EARLIER_SHIFT_FORBIDDEN', 'Bill của ca trước chỉ Chủ quán hoặc Admin có quyền sửa mới huỷ hoặc hoàn tiền được.',
    { billBusinessDate: billDate, currentBusinessDate: currentDate },
  )
}
