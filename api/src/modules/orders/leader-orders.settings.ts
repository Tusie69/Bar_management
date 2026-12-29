/**
 * Công tắc "Leader duyệt đơn" theo từng quán (`venue_settings`, khoá `leader_orders`), mặc định TẮT.
 *
 * Tắt: đơn tới thẳng Bar/Bếp và hủy món chạy như trước. Bật: đơn nằm ở `pending_orders` tới khi leader của khu duyệt.
 */
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { applicationNow } from '../../time/application-clock.js'
import { getBusinessDate } from '../bookings/business-date.js'
import { readServiceZones, readZoneLeaders } from '../service-teams/service-team.repository.js'
import {
  changeVenueConfig, configBody, readConfigObject, saveConfigObject, type QueryExecutor, type VenueScope,
} from '../venues/venue-config.js'
import { getVenueShift } from '../venues/venue-shift.js'
import { openPendingOrders } from './pending-order.repository.js'

export const LEADER_ORDERS_KEY = 'leader_orders'

export async function readLeaderOrders(
  scope: VenueScope, executor: QueryExecutor = databasePool,
): Promise<{ enabled: boolean; zoneCycle: string[] }> {
  const stored = await readConfigObject(scope, LEADER_ORDERS_KEY, executor)
  const zones = await readServiceZones(scope, executor)
  return { enabled: stored.enabled === true, zoneCycle: zones.map((zone) => zone.code) }
}

/** Chỉ công tắc, cho đường gửi đơn: quán chưa bật chỉ tốn đúng một câu đọc. */
export async function leaderOrdersEnabled(scope: VenueScope, executor: QueryExecutor = databasePool): Promise<boolean> {
  return (await readConfigObject(scope, LEADER_ORDERS_KEY, executor)).enabled === true
}

/** Thân của `PUT /settings/leader-orders`. */
export function parseLeaderOrdersUpdate(value: unknown): { enabled: boolean } {
  const fail = () => new AppError(400, 'INVALID_LEADER_ORDERS', 'enabled phải là true hoặc false.')
  const { enabled } = configBody(value, ['enabled'], fail)
  if (typeof enabled !== 'boolean') throw fail()
  return { enabled }
}

const onOff = (on: boolean) => (on ? 'Bật' : 'Tắt')

export async function updateLeaderOrders(actor: AuthenticatedActor, input: { enabled: boolean }): Promise<void> {
  const shift = await getVenueShift(actor)
  await changeVenueConfig(actor, async (connection) => {
    const before = await leaderOrdersEnabled(actor, connection)
    if (before === input.enabled) return []
    if (input.enabled) await assertEveryZoneHasLeader(actor, getBusinessDate(applicationNow(), shift), connection)
    else await assertNoPendingOrders(actor, connection)
    await saveConfigObject(actor, LEADER_ORDERS_KEY, { enabled: input.enabled }, connection)
    return [{
      type: 'leader_orders', key: 'enabled', before, value: input.enabled,
      setting: `Leader duyệt đơn: ${onOff(before)} → ${onOff(input.enabled)}`,
    }]
  })
}

/** Tắt khi còn đơn chờ thì những đơn đó không ai duyệt được nữa: món khách đã gọi biến mất. */
async function assertNoPendingOrders(actor: VenueScope, executor: QueryExecutor): Promise<void> {
  const open = await openPendingOrders(actor, executor)
  if (!open.count) return
  throw new AppError(409, 'PENDING_ORDERS_OPEN',
    `Còn ${open.count} đơn chờ leader ở bàn ${open.tableCodes.join(', ')}. Duyệt hoặc huỷ hết rồi mới tắt được.`, open)
}

async function assertEveryZoneHasLeader(actor: VenueScope, businessDate: string, executor: QueryExecutor): Promise<void> {
  const leaders = await readZoneLeaders(actor, businessDate, executor)
  const missing = (await readServiceZones(actor, executor)).filter((zone) => !leaders.get(zone.code))
  if (!missing.length && leaders.size) return
  const names = missing.map((zone) => zone.name).join(', ')
  throw new AppError(409, 'LEADER_ZONES_INCOMPLETE',
    `${names || 'Quán'} chưa có leader. Khai đủ nhóm và lịch khu rồi mới bật được.`, { zones: missing })
}
