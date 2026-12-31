/**
 * Báo cáo kinh doanh và đối soát cuối ngày — chỉ đọc.
 *
 * Cả hai dùng `report.read`, đúng permission mà registry của Trang Quản trị đã
 * khai cho hai mục "Báo cáo" và "Đối soát". Không có endpoint ghi nào ở đây:
 * đối soát là một phép ĐỌC đối chiếu, việc chốt ca không thuộc module này.
 */
import { Router, type Request } from 'express'

import { requireAuthentication, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor, type AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { adminScopes, isAdminHub, venueToken } from '../../auth/admin-hub.js'
import { inspectSession, hasPermission } from '../../auth/auth.service.js'
import { readSessionCookie } from '../../auth/session-security.js'
import { combineReports } from './combined-report.js'
import { itemsSold } from './items-sold.repository.js'
import { businessReport, dailyReconciliation, type ReportRange } from './report.repository.js'

export const reportRouter: Router = Router()

const read = requirePermission('report.read')

/** Khoảng tối đa một năm: quá đó là việc của kho dữ liệu, không phải một màn hình. */
const MAX_RANGE_DAYS = 366

function businessDate(value: unknown, field: string): string {
  if (
    typeof value !== 'string'
    || !/^\d{4}-\d{2}-\d{2}$/.test(value)
    || Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value
  ) {
    throw new AppError(422, 'INVALID_BUSINESS_DATE', `${field} phải có dạng YYYY-MM-DD hợp lệ.`)
  }
  return value
}

function rangeOf(request: Request): ReportRange {
  const from = businessDate(request.query.from, 'from')
  const to = businessDate(request.query.to, 'to')
  if (from > to) throw new AppError(422, 'INVALID_DATE_RANGE', 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.')
  if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > (MAX_RANGE_DAYS - 1) * 86_400_000) {
    throw new AppError(422, 'INVALID_DATE_RANGE', `Khoảng ngày tối đa ${MAX_RANGE_DAYS} ngày.`)
  }
  return { from, to }
}

/** Người xem ở cả ba quán; thiếu quyền ở một quán là từ chối, không trả về phần còn lại. */
async function actorsOfAllVenues(request: Request): Promise<AuthenticatedActor[]> {
  const actor = requireAuthenticatedActor(request)
  const token = readSessionCookie(request)
  const denied = new AppError(403, 'PERMISSION_DENIED', 'Cần quyền xem báo cáo ở cả ba quán.')
  if (!isAdminHub(request) || !token || actor.portal !== 'admin') throw denied
  return Promise.all(adminScopes.map(async scope => {
    const session = await inspectSession(venueToken(token, scope), scope)
    if (!session.ok || session.authentication.mustChangePassword || session.authentication.portal !== 'admin'
      || session.authentication.actor.userId !== actor.userId
      || !await hasPermission(session.authentication.actor, 'report.read')) throw denied
    return session.authentication.actor
  }))
}

reportRouter.get('/business', requireAuthentication, read, async (request, response) => {
  const range = rangeOf(request)
  response.setHeader('Cache-Control', 'private, no-store')
  if (request.query.scope === 'all') {
    const actors = await actorsOfAllVenues(request)
    response.json(combineReports(await Promise.all(actors.map(async item => ({
      venueId: item.venueId, report: await businessReport(item, range),
    })))))
    return
  }
  response.json(await businessReport(requireAuthenticatedActor(request), range))
})

reportRouter.get('/items', requireAuthentication, read, async (request, response) => {
  const range = rangeOf(request)
  response.setHeader('Cache-Control', 'private, no-store')
  response.json(await itemsSold(request.query.scope === 'all' ? await actorsOfAllVenues(request) : [requireAuthenticatedActor(request)], range))
})

reportRouter.get('/reconciliation', requireAuthentication, read, async (request, response) => {
  const date = businessDate(request.query.date, 'date')
  response.setHeader('Cache-Control', 'private, no-store')
  response.json(await dailyReconciliation(requireAuthenticatedActor(request), date))
})
