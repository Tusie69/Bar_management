/**
 * Việc 001 — tính năng bật/tắt theo từng quán (`venue_settings`, khoá `features`).
 *
 * Tắt chỉ ẩn form trên web: máy chủ vẫn nhận, giữ và trả nhóm khách đã lưu. Khách đứng không nằm ở đây vì đã có công
 * tắc riêng (`PUT /settings/social`) gắn với trạng thái của bàn SOCIAL, xem `tables/social-table.ts`.
 */
import type { RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import {
  changeVenueConfig, configBody, readConfigObject, saveConfigObject, type QueryExecutor, type VenueScope,
} from './venue-config.js'

export interface VenueFeatures {
  /** Đếm khách theo nhóm (Việt, Nga, Âu, Á). */
  guestMix: boolean
}

const FEATURES_KEY = 'features'
/** Chốt 23/12/2026: quán chưa cấu hình thì chỉ MID9 và Blank bật. Khớp `web/src/domain/guest-mix-venue.ts`. */
const GUEST_MIX_BY_DEFAULT: ReadonlySet<string> = new Set(['MID9', 'BLANK'])

export async function readVenueFeatures(
  scope: VenueScope, executor: QueryExecutor = databasePool,
): Promise<VenueFeatures> {
  const stored = await readConfigObject(scope, FEATURES_KEY, executor)
  if (typeof stored.guestMix === 'boolean') return { guestMix: stored.guestMix }
  const [venues] = await executor.execute<(RowDataPacket & { code: string })[]>(
    'SELECT code FROM venues WHERE organization_id = ? AND id = ?',
    [scope.organizationId, scope.venueId],
  )
  return { guestMix: GUEST_MIX_BY_DEFAULT.has(venues[0]?.code ?? '') }
}

/** Thân của `PUT /settings/features`. */
export function parseFeaturesUpdate(value: unknown): VenueFeatures {
  const fail = () => new AppError(400, 'INVALID_FEATURES', 'guestMix phải là true hoặc false.')
  const { guestMix } = configBody(value, ['guestMix'], fail)
  if (typeof guestMix !== 'boolean') throw fail()
  return { guestMix }
}

const onOff = (on: boolean) => (on ? 'Bật' : 'Tắt')

export async function updateVenueFeatures(actor: AuthenticatedActor, input: VenueFeatures): Promise<void> {
  await changeVenueConfig(actor, async (connection) => {
    const before = await readVenueFeatures(actor, connection)
    if (before.guestMix === input.guestMix) return []
    await saveConfigObject(actor, FEATURES_KEY, input, connection)
    return [{
      type: 'feature', key: 'guestMix', before: before.guestMix, value: input.guestMix,
      setting: `Đếm khách theo nhóm: ${onOff(before.guestMix)} → ${onOff(input.guestMix)}`,
    }]
  })
}
