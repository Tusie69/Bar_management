/**
 * Báo cáo kinh doanh và đối soát cuối ngày — chỉ đọc.
 *
 * Cả hai dùng `report.read`, đúng permission mà registry của Trang Quản trị đã
 * khai cho hai mục "Báo cáo" và "Đối soát". Không có endpoint ghi nào ở đây:
 * đối soát là một phép ĐỌC đối chiếu, việc chốt ca không thuộc module này.
 */
import { Router } from 'express'

import { requireAuthentication, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { businessReport, dailyReconciliation } from './report.repository.js'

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

reportRouter.get('/business', requireAuthentication, read, async (request, response) => {
  const from = businessDate(request.query.from, 'from')
  const to = businessDate(request.query.to, 'to')
  if (from > to) throw new AppError(422, 'INVALID_DATE_RANGE', 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.')
  if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > (MAX_RANGE_DAYS - 1) * 86_400_000) {
    throw new AppError(422, 'INVALID_DATE_RANGE', `Khoảng ngày tối đa ${MAX_RANGE_DAYS} ngày.`)
  }
  response.setHeader('Cache-Control', 'private, no-store')
  response.json(await businessReport(requireAuthenticatedActor(request), { from, to }))
})

reportRouter.get('/reconciliation', requireAuthentication, read, async (request, response) => {
  const date = businessDate(request.query.date, 'date')
  response.setHeader('Cache-Control', 'private, no-store')
  response.json(await dailyReconciliation(requireAuthenticatedActor(request), date))
})
