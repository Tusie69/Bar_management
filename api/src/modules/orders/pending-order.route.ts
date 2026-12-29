/**
 * Đơn chờ leader duyệt. Quyền ở route chỉ là `order.read`; ai duyệt, huỷ hay rút được đơn nào do repository quyết theo khu
 * đang giữ, trong cùng transaction với việc ghi.
 */
import { Router, type Request, type Response } from 'express'

import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { AppError } from '../../errors/app-error.js'
import {
  afterIdempotencyCommit, idempotencyTransaction, idempotent, requireBodyIdempotencyKey,
} from '../../middleware/idempotency.js'
import { objectBody, positiveInteger } from '../bills/request-values.js'
import { publishCommittedFloorChange } from '../tables/floor-change-stream.js'
import {
  approvePendingOrder, cancelPendingOrder, listPendingOrders, MAX_PENDING_REASON_LENGTH, withdrawPendingOrder,
} from './pending-order.repository.js'

export const pendingOrderRouter: Router = Router()

const orderId = (request: Request) => positiveInteger(request.params.id, 'INVALID_PENDING_ORDER_ID', 'Mã đơn chờ không hợp lệ.')
const version = (value: unknown) => positiveInteger(value, 'INVALID_VERSION', 'Phiên bản đơn không hợp lệ.')

function reasonOf(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  const reason = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
  if (reason.length > MAX_PENDING_REASON_LENGTH || typeof value !== 'string') {
    throw new AppError(400, 'INVALID_REASON', `Lý do tối đa ${MAX_PENDING_REASON_LENGTH} ký tự.`)
  }
  return reason || undefined
}

function approvedLines(value: unknown) {
  if (!Array.isArray(value) || !value.length || value.length > 50) {
    throw new AppError(400, 'INVALID_PENDING_LINES', 'Danh sách món duyệt không hợp lệ.')
  }
  return value.map((entry) => {
    const raw = objectBody(entry)
    const { quantity } = raw
    if (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 0) {
      throw new AppError(400, 'INVALID_QUANTITY', 'Số lượng món không hợp lệ.')
    }
    const reason = reasonOf(raw.reason)
    return { lineNo: positiveInteger(raw.lineNo, 'INVALID_LINE_NO', 'Số dòng món không hợp lệ.'), quantity, ...(reason ? { reason } : {}) }
  })
}

function confirmedPrices(value: unknown) {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 50) throw new AppError(400, 'INVALID_PRICE_ID', 'Danh sách giá xác nhận không hợp lệ.')
  return value.map((entry) => {
    const raw = objectBody(entry)
    return {
      variantId: positiveInteger(raw.variantId, 'INVALID_VARIANT_ID', 'Mã biến thể món không hợp lệ.'),
      priceId: positiveInteger(raw.priceId, 'INVALID_PRICE_ID', 'Mã giá không hợp lệ.'),
      priceVersion: positiveInteger(raw.priceVersion, 'INVALID_PRICE_VERSION', 'Phiên bản giá không hợp lệ.'),
    }
  })
}

pendingOrderRouter.get('/', requireAuthentication, requirePermission('order.read'), async (request, response) => {
  const { scope, visitId } = request.query
  if (visitId === undefined && scope !== 'mine' && scope !== 'zone') {
    throw new AppError(400, 'INVALID_PENDING_SCOPE', 'Cần scope là mine hoặc zone, hoặc visitId.')
  }
  const wanted = visitId === undefined
    ? scope as 'mine' | 'zone'
    : { visitId: positiveInteger(visitId, 'INVALID_VISIT_ID', 'visitId phải là số nguyên dương.') }
  response.set('Cache-Control', 'private, no-store')
    .json({ pendingOrders: await listPendingOrders(requireAuthenticatedActor(request), wanted) })
})

const decide = (scope: string) => [
  requireAuthentication, requireCsrfProtection, requirePermission('order.read'), requireBodyIdempotencyKey('idempotencyKey'), idempotent(scope),
]

function announce(request: Request, response: Response): void {
  const actor = requireAuthenticatedActor(request)
  afterIdempotencyCommit(response, () => publishCommittedFloorChange(actor.organizationId, actor.venueId))
}

pendingOrderRouter.post('/:id/approve', ...decide('pending-order.approve'), async (request, response) => {
  const raw = objectBody(request.body)
  const prices = confirmedPrices(raw.confirmedPrices)
  const result = await approvePendingOrder(requireAuthenticatedActor(request), {
    id: orderId(request), expectedVersion: version(raw.expectedVersion), lines: approvedLines(raw.lines),
    ...(prices ? { confirmedPrices: prices } : {}), idempotencyKey: String(raw.idempotencyKey),
  }, idempotencyTransaction(response))
  announce(request, response)
  response.json(result)
})

pendingOrderRouter.post('/:id/cancel', ...decide('pending-order.cancel'), async (request, response) => {
  const raw = objectBody(request.body)
  const reason = reasonOf(raw.reason)
  if (!reason) throw new AppError(400, 'CANCEL_REASON_REQUIRED', 'Phải ghi lý do huỷ đơn.')
  const pendingOrder = await cancelPendingOrder(requireAuthenticatedActor(request),
    { id: orderId(request), expectedVersion: version(raw.expectedVersion), reason }, idempotencyTransaction(response))
  announce(request, response)
  response.json({ pendingOrder })
})

pendingOrderRouter.post('/:id/withdraw', ...decide('pending-order.withdraw'), async (request, response) => {
  const raw = objectBody(request.body)
  const pendingOrder = await withdrawPendingOrder(requireAuthenticatedActor(request),
    { id: orderId(request), expectedVersion: version(raw.expectedVersion) }, idempotencyTransaction(response))
  announce(request, response)
  response.json({ pendingOrder })
})
