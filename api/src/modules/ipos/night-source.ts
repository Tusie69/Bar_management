/**
 * Doanh thu của một đêm lấy ở đâu. Luật nằm ở MỘT chỗ này; Báo cáo, Kế toán và Google Sheet cùng gọi.
 *
 * Mỗi đêm đúng một nguồn, không bao giờ cộng hai bên: quán có khai iPOS thì đêm trước `appFrom` (hoặc mọi đêm khi chưa đặt) là iPOS,
 * từ `appFrom` là app. Đêm thuộc iPOS mà chưa có file thì không có số; không lấy tạm số app, vì đó là số chạy thử.
 */
import type { RowDataPacket } from 'mysql2/promise'

import { databasePool } from '../../database/pool.js'
import { applicationNow } from '../../time/application-clock.js'
import { businessDateAt } from '../bookings/business-date.js'
import type { VenueScope } from '../venues/venue-config.js'
import { getVenueShift } from '../venues/venue-shift.js'
import { nightOf } from './d07.js'
import { readIposConfig } from './ipos-config.js'

export type NightSource = 'APP' | 'IPOS' | 'IPOS_MISSING'

export interface IposNightMoney {
  /** Không đếm bill 0 đồng. */
  bills: number
  /** Tiền món trước giảm giá. */
  grossVnd: number
  discountVnd: number
  feeVnd: number
  vatVnd: number
  /** Số iPOS đã thu, gồm phí dịch vụ. */
  totalVnd: number
  methods: Record<string, number>
}

export interface NightSources {
  /** `false`: quán không khai iPOS, mọi đêm là app. */
  enabled: boolean
  of(night: string): NightSource
  /** Chỉ có ở đêm `IPOS`; đêm có file mà không bán được gì thì các số là 0. */
  money(night: string): IposNightMoney | null
  /** Đêm thiếu file đáng báo: từ đêm iPOS đầu tiên của quán đến đêm gần nhất mà iPOS đã khoá ngày (15:00 hôm sau), tức đã nhập được. */
  isGap(night: string): boolean
  /** Đêm đang chạy, hoặc vừa bán xong mà chưa tới 15:00: chưa có số nhưng cũng chưa ai nhập được. */
  isPending(night: string): boolean
}

const APP_ONLY: NightSources = { enabled: false, of: () => 'APP', money: () => null, isGap: () => false, isPending: () => false }

const dateOnly = (value: Date) => value.toISOString().slice(0, 10)
const nothing = (): IposNightMoney => ({ bills: 0, grossVnd: 0, discountVnd: 0, feeVnd: 0, vatVnd: 0, totalVnd: 0, methods: {} })

/** `today` là ngày kinh doanh đang chạy; bỏ trống thì tính theo đồng hồ của app. */
export async function loadNightSources(scope: VenueScope, range: { from: string; to: string }, today?: string): Promise<NightSources> {
  const config = await readIposConfig(scope)
  if (!config) return APP_ONLY
  const within = [scope.organizationId, scope.venueId, range.from, range.to]
  const [[rows], [imports], [[first]], current] = await Promise.all([
    databasePool.query<(RowDataPacket & {
      night: Date; method: string; bills: string; gross: string; discount: string; fee: string; tax: string; total: string
    })[]>(
      `SELECT night, method, SUM(total_vnd <> 0) AS bills, SUM(gross_vnd) AS gross, SUM(discount_vnd) AS discount,
              SUM(service_fee_vnd) AS fee, SUM(tax_vnd) AS tax, SUM(total_vnd) AS total
         FROM ipos_bills WHERE organization_id = ? AND venue_id = ? AND night BETWEEN ? AND ? AND removed_at IS NULL AND total_vnd <> 0
        GROUP BY night, method`, within),
    databasePool.query<(RowDataPacket & { period_from: Date; period_to: Date })[]>(
      `SELECT period_from, period_to FROM ipos_imports
        WHERE organization_id = ? AND venue_id = ? AND undone_at IS NULL AND period_to >= ? AND period_from <= ?`, within),
    databasePool.query<(RowDataPacket & { night: Date | null })[]>(
      'SELECT MIN(night) AS night FROM ipos_bills WHERE organization_id = ? AND venue_id = ? AND removed_at IS NULL',
      [scope.organizationId, scope.venueId]),
    today ?? getVenueShift(scope).then((shift) => businessDateAt(applicationNow(), shift)),
  ])

  const nights = new Map<string, IposNightMoney>()
  for (const row of rows) {
    const night = dateOnly(row.night)
    const money = nights.get(night) ?? nothing()
    nights.set(night, money)
    money.bills += Number(row.bills)
    money.grossVnd += Number(row.gross)
    money.discountVnd += Number(row.discount)
    money.feeVnd += Number(row.fee)
    money.vatVnd += Number(row.tax)
    money.totalVnd += Number(row.total)
    money.methods[row.method] = (money.methods[row.method] ?? 0) + Number(row.total)
  }
  const periods = imports.map((item) => [dateOnly(item.period_from), dateOnly(item.period_to)] as const)
  const firstNight = first?.night ? dateOnly(first.night) : null

  const of = (night: string): NightSource => {
    if (config.appFrom !== null && night >= config.appFrom) return 'APP'
    return periods.some(([from, to]) => from <= night && night <= to) ? 'IPOS' : 'IPOS_MISSING'
  }
  const openNight = nightOf(applicationNow())
  const isMissing = (night: string) => of(night) === 'IPOS_MISSING' && firstNight !== null && night >= firstNight && night <= current
  const isGap = (night: string) => isMissing(night) && night < current && night < openNight
  return {
    enabled: true, of,
    money: (night) => (of(night) === 'IPOS' ? nights.get(night) ?? nothing() : null),
    isGap,
    isPending: (night) => isMissing(night) && !isGap(night),
  }
}
