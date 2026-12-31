/** API của Kế toán (Q47, Q48): chỉ đọc, và chỉ quán của phiên đăng nhập. */
import { Router } from 'express'

import { requireAuthentication, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { positiveId } from '../inventory/inventory.model.js'
import { applicationNow } from '../../time/application-clock.js'
import { getBusinessDate } from '../bookings/business-date.js'
import { getVenueShift } from '../venues/venue-shift.js'
import {
  accountingBillLines, accountingReceipts, accountingReconciliation,
} from './accounting.repository.js'
import { combinedBills, combinedRevenue } from './combined-revenue.js'
import { dateOf, rangeOf } from './date-range.js'

export const accountingRouter: Router = Router()

accountingRouter.use(requireAuthentication, requirePermission('accounting.read'), (_request, response, next) => {
  response.setHeader('Cache-Control', 'private, no-store')
  next()
})

/** Ngày kinh doanh hiện tại theo giờ cắt ca của quán, để màn hình mở đúng ngày sau nửa đêm. */
accountingRouter.get('/today', async (request, response) => {
  response.json({ businessDate: getBusinessDate(applicationNow(), await getVenueShift(requireAuthenticatedActor(request))) })
})

accountingRouter.get('/revenue', async (request, response) => {
  response.json(await combinedRevenue(requireAuthenticatedActor(request), rangeOf(request.query)))
})

accountingRouter.get('/bills', async (request, response) => {
  response.json(await combinedBills(requireAuthenticatedActor(request), rangeOf(request.query)))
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
