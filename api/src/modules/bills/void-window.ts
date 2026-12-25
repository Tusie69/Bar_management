/** Ai được coi là quản lý, và ca nào đang chạy. Dùng chung cho huỷ bill, ghi nợ và két. */
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { getAdminAccessLevel, listRoles } from '../../auth/auth.service.js'
import { applicationNow } from '../../time/application-clock.js'
import { businessDateAt } from '../bookings/business-date.js'
import { getVenueShift } from '../venues/venue-shift.js'

/** Chủ quán, hoặc Admin có quyền sửa. Admin chỉ xem và mọi vai trong ca thì không. */
export async function isManager(actor: AuthenticatedActor): Promise<boolean> {
  if ((await listRoles(actor)).includes('OWNER')) return true
  return await getAdminAccessLevel(actor) === 'WRITE'
}

export async function currentBusinessDate(actor: AuthenticatedActor): Promise<string> {
  return businessDateAt(applicationNow(), await getVenueShift(actor))
}
