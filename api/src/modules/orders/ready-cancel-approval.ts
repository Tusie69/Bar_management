/**
 * Q35 (25/12/2026) — "Huỷ món đã làm xong phải có người duyệt", bật/tắt theo từng quán (`venue_settings`, khoá
 * `order_cancellation`).
 *
 * Mặc định TẮT: quán chưa bật thì ai có quyền hủy vẫn hủy và ghi hao ngay như trước. Đổi công tắc không đụng tới các yêu
 * cầu đang chờ; chúng được quyết định theo luật tại lúc quyết định.
 */
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import {
  changeVenueConfig, configBody, readConfigObject, saveConfigObject, type QueryExecutor, type VenueScope,
} from '../venues/venue-config.js'

export interface OrderCancellationSettings {
  readyNeedsApproval: boolean
}

const SETTINGS_KEY = 'order_cancellation'

export async function readReadyCancelApproval(scope: VenueScope, executor: QueryExecutor = databasePool): Promise<boolean> {
  return (await readConfigObject(scope, SETTINGS_KEY, executor)).readyNeedsApproval === true
}

/** Thân của `PUT /settings/order-cancellation`. */
export function parseOrderCancellationUpdate(value: unknown): OrderCancellationSettings {
  const fail = () => new AppError(400, 'INVALID_ORDER_CANCELLATION', 'readyNeedsApproval phải là true hoặc false.')
  const { readyNeedsApproval } = configBody(value, ['readyNeedsApproval'], fail)
  if (typeof readyNeedsApproval !== 'boolean') throw fail()
  return { readyNeedsApproval }
}

const onOff = (on: boolean) => (on ? 'Bật' : 'Tắt')

export async function updateOrderCancellation(actor: AuthenticatedActor, input: OrderCancellationSettings): Promise<void> {
  await changeVenueConfig(actor, async (connection) => {
    const before = await readReadyCancelApproval(actor, connection)
    if (before === input.readyNeedsApproval) return []
    await saveConfigObject(actor, SETTINGS_KEY, input, connection)
    return [{
      type: 'order_cancellation', key: 'readyNeedsApproval', before, value: input.readyNeedsApproval,
      setting: `Huỷ món đã làm xong phải duyệt: ${onOff(before)} → ${onOff(input.readyNeedsApproval)}`,
    }]
  })
}
