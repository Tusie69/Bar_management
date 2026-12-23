/**
 * Việc 404 — mức VAT của quán (`venues.vat_rate_basis_points`, 800 = 8%).
 *
 * Bill chép mức thuế lúc xuất (`bills.vat_rate_basis_points`), nên đổi ở đây không đụng tới bill đã xuất hay đã thu.
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { formatVatRate } from '../bills/bill-total.js'
import { changeVenueConfig, configBody, type QueryExecutor, type VenueScope } from './venue-config.js'

/** Chặn gõ nhầm 80%. Mức VAT cao nhất hiện nay là 10%. */
export const MAX_VAT_BASIS_POINTS = 2_000

export async function readVatRate(scope: VenueScope, executor: QueryExecutor = databasePool): Promise<number> {
  const [rows] = await executor.execute<(RowDataPacket & { vat_rate_basis_points: number })[]>(
    'SELECT vat_rate_basis_points FROM venues WHERE organization_id = ? AND id = ?',
    [scope.organizationId, scope.venueId],
  )
  if (!rows[0]) throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
  return Number(rows[0].vat_rate_basis_points)
}

/** Thân của `PUT /settings/vat`. */
export function parseVatUpdate(value: unknown): number {
  const fail = () => new AppError(
    400, 'INVALID_VAT_RATE', `vatRateBasisPoints phải là số nguyên từ 0 đến ${MAX_VAT_BASIS_POINTS} (800 = 8%).`,
  )
  const rate = configBody(value, ['vatRateBasisPoints'], fail).vatRateBasisPoints
  if (typeof rate !== 'number' || !Number.isInteger(rate) || rate < 0 || rate > MAX_VAT_BASIS_POINTS) throw fail()
  return rate
}

export async function updateVatRate(actor: AuthenticatedActor, rate: number): Promise<void> {
  await changeVenueConfig(actor, async (connection) => {
    const before = await readVatRate(actor, connection)
    if (before === rate) return []
    await connection.execute<ResultSetHeader>(
      'UPDATE venues SET vat_rate_basis_points = ? WHERE organization_id = ? AND id = ?',
      [rate, actor.organizationId, actor.venueId],
    )
    return [{
      type: 'vat_rate_basis_points', before, value: rate,
      setting: `VAT: ${formatVatRate(before)} → ${formatVatRate(rate)}`,
    }]
  })
}
