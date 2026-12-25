/** API của Kế toán (Q47, Q48): chỉ đọc, và chỉ quán của phiên đăng nhập. */
import { Router } from 'express'

import { requireAuthentication, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { positiveId } from '../inventory/inventory.model.js'
import { applicationNow } from '../../time/application-clock.js'
import { getBusinessDate } from '../bookings/business-date.js'
import { getVenueShift } from '../venues/venue-shift.js'
import {
  accountingBillLines, accountingBills, accountingReceipts, accountingReconciliation, accountingRevenue, type DateRange,
} from './accounting.repository.js'

export const accountingRouter: Router = Router()

/** Một quý. Dài hơn thì xuất từng quý, để một lần xem không kéo cả năm bill về trình duyệt. */
const MAX_RANGE_DAYS = 92

accountingRouter.use(requireAuthentication, requirePermission('accounting.read'), (_request, response, next) => {
  response.setHeader('Cache-Control', 'private, no-store')
  next()
})

function dateOf(value: unknown, label: string): string {
  const time = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== value) {
    throw new AppError(422, 'INVALID_BUSINESS_DATE', `${label} không hợp lệ.`)
  }
  return value
}

function rangeOf(query: Record<string, unknown>): DateRange {
  const from = dateOf(query.from, 'Ngày bắt đầu')
  const to = dateOf(query.to, 'Ngày kết thúc')
  if (from > to) throw new AppError(422, 'INVALID_DATE_RANGE', 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.')
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= MAX_RANGE_DAYS) {
    throw new AppError(422, 'INVALID_DATE_RANGE', `Mỗi lần xem tối đa ${MAX_RANGE_DAYS} ngày.`)
  }
  return { from, to }
}

/** Ngày kinh doanh hiện tại theo giờ cắt ca của quán, để màn hình mở đúng ngày sau nửa đêm. */
accountingRouter.get('/today', async (request, response) => {
  response.json({ businessDate: getBusinessDate(applicationNow(), await getVenueShift(requireAuthenticatedActor(request))) })
})

accountingRouter.get('/revenue', async (request, response) => {
  response.json(await accountingRevenue(requireAuthenticatedActor(request), rangeOf(request.query)))
})

accountingRouter.get('/bills', async (request, response) => {
  response.json(await accountingBills(requireAuthenticatedActor(request), rangeOf(request.query)))
})

accountingRouter.get('/bills/:id', async (request, response) => {
  response.json(await accountingBillLines(requireAuthenticatedActor(request), positiveId(request.params.id, 'Bill')))
})

accountingRouter.get('/receipts', async (request, response) => {
  response.json(await accountingReceipts(requireAuthenticatedActor(request), rangeOf(request.query)))
})

accountingRouter.get('/reconciliation', async (request, response) => {
  response.json(await accountingReconciliation(requireAuthenticatedActor(request), dateOf(request.query.date, 'Ngày')))
})
