/** Ai hoàn được tiền từng món: quản lý, và chỉ ở quán đã bật "Leader duyệt đơn". Quyền `payment.void` do route kiểm. */
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { leaderOrdersEnabled } from '../orders/leader-orders.settings.js'
import { isServiceManager } from '../service-teams/service-team.repository.js'

export const mayRefundItems = async (actor: AuthenticatedActor): Promise<boolean> =>
  await leaderOrdersEnabled(actor) && await isServiceManager(actor)

export async function requireRefundManager(actor: AuthenticatedActor): Promise<void> {
  if (!await leaderOrdersEnabled(actor)) {
    throw new AppError(409, 'REFUND_NOT_ENABLED', 'Quán chưa bật Leader duyệt đơn nên chưa hoàn tiền từng món được.')
  }
  if (!await isServiceManager(actor)) throw new AppError(403, 'REFUND_NEEDS_MANAGER', 'Chỉ quản lý mới hoàn tiền từng món được.')
}
