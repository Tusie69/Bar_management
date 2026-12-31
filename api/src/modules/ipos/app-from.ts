/** Đêm đầu tiên lấy doanh thu từ app thay cho iPOS. Chủ quán và Admin đặt hoặc bỏ. */
import type { RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { applicationNow } from '../../time/application-clock.js'
import { dateOf } from '../accounting/date-range.js'
import { netBillSql } from '../bills/refund-sql.js'
import { changeVenueConfig, configBody, readConfigObject, saveConfigObject } from '../venues/venue-config.js'
import { requireIposConfig } from './ipos-import.repository.js'

export interface AppFromPreview {
  current: string | null
  next: string | null
  /** Số đêm có bill ở ít nhất một bên và sẽ đổi nguồn. */
  nights: number
  /** Doanh thu của đúng các đêm đó, trước và sau khi đổi. */
  beforeVnd: number
  afterVnd: number
}

export function parseAppFrom(value: unknown): { appFrom: string | null; expected: string | null } {
  const body = configBody(value, ['appFrom', 'expected'], () => new AppError(422, 'INVALID_APP_FROM', 'Ngày bắt đầu lấy số app không hợp lệ.'))
  const read = (field: unknown) => (field === null ? null : dateOf(field, 'Ngày bắt đầu lấy số app'))
  return { appFrom: read(body.appFrom), expected: read(body.expected) }
}

/** Sau mọi ngày có thật: chưa đặt ngày nghĩa là chưa đêm nào lấy số app. */
const NEVER = '9999-12-31'

export async function previewAppFrom(actor: AuthenticatedActor, next: string | null): Promise<AppFromPreview> {
  const { appFrom: current } = await requireIposConfig(actor)
  const [before, after] = [current ?? NEVER, next ?? NEVER]
  const [from, until] = before < after ? [before, after] : [after, before]
  const [rows] = await databasePool.query<(RowDataPacket & { ipos: string; app: string })[]>(
    `SELECT SUM(x.ipos) AS ipos, SUM(x.app) AS app FROM (
       SELECT night, total_vnd AS ipos, 0 AS app FROM ipos_bills
        WHERE organization_id = ? AND venue_id = ? AND night >= ? AND night < ? AND removed_at IS NULL AND total_vnd <> 0
       UNION ALL
       SELECT b.business_date, 0, ${netBillSql('b')} FROM bills AS b
        WHERE b.organization_id = ? AND b.venue_id = ? AND b.business_date >= ? AND b.business_date < ? AND b.status = 'PAID'
     ) AS x GROUP BY x.night`,
    [actor.organizationId, actor.venueId, from, until, actor.organizationId, actor.venueId, from, until])
  const iposVnd = rows.reduce((sum, row) => sum + Number(row.ipos), 0)
  const appVnd = rows.reduce((sum, row) => sum + Number(row.app), 0)
  const toApp = after < before
  return { current, next, nights: rows.length, beforeVnd: toApp ? iposVnd : appVnd, afterVnd: toApp ? appVnd : iposVnd }
}

/** `expected` là ngày người đổi đang thấy; khác với ngày đang lưu nghĩa là có người vừa đổi. */
export async function setAppFrom(actor: AuthenticatedActor, appFrom: string | null, expected: string | null): Promise<void> {
  await changeVenueConfig(actor, async (connection) => {
    const { appFrom: before } = await requireIposConfig(actor, connection)
    if (before !== expected) throw new AppError(409, 'IPOS_APP_FROM_CHANGED', 'Có người vừa đổi ngày này. Hãy xem lại rồi lưu.')
    if (before === appFrom) return []
    const stored = await readConfigObject(actor, 'ipos', connection)
    await saveConfigObject(actor, 'ipos', { ...stored, appFrom, appFromChangedAt: applicationNow().toISOString() }, connection)
    return [{
      type: 'ipos_app_from', before, value: appFrom,
      setting: `Doanh thu lấy từ app bắt đầu từ đêm: ${before ?? 'chưa đặt'} → ${appFrom ?? 'chưa đặt'}`,
    }]
  })
}
