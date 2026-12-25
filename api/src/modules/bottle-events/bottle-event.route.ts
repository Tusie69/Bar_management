/** Q27 — ngày sự kiện phải gọi rượu chai. Admin khai; mọi nhân viên của quán đọc được để nhắc khách. */
import { Router, type Request, type Response } from 'express'

import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { AppError } from '../../errors/app-error.js'
import { idempotencyTransaction, idempotent, requireBodyIdempotencyKey } from '../../middleware/idempotency.js'
import {
  WAIVER_REASON_MAX,
  createBottleEvent,
  deleteBottleEvent,
  listBottleEvents,
  listBottleWaivers,
  listVisitBottleStatus,
  parseBottleEvent,
  recordBottleWaiver,
  updateBottleEvent,
} from './bottle-event.repository.js'

export const bottleEventRouter: Router = Router()

function positive(value: unknown, message: string): number {
  const parsed = typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed <= 0) throw new AppError(400, 'INVALID_ID', message)
  return parsed
}

const manage = [requireAuthentication, requirePermission('venue.settings.manage')]
const change = [requireAuthentication, requireCsrfProtection, requirePermission('venue.settings.manage')]

async function sendList(request: Request, response: Response): Promise<void> {
  response.set('Cache-Control', 'private, no-store').json({ events: await listBottleEvents(requireAuthenticatedActor(request)) })
}

bottleEventRouter.get('/', requireAuthentication, sendList)

bottleEventRouter.post('/', ...change, async (request, response) => {
  await createBottleEvent(requireAuthenticatedActor(request), parseBottleEvent(request.body))
  await sendList(request, response)
})

bottleEventRouter.put('/:id', ...change, async (request, response) => {
  const { version, ...event } = (request.body ?? {}) as Record<string, unknown>
  await updateBottleEvent(requireAuthenticatedActor(request), positive(request.params.id, 'Mã sự kiện không hợp lệ.'),
    positive(version, 'Phiên bản không hợp lệ.'), parseBottleEvent(event))
  await sendList(request, response)
})

bottleEventRouter.delete('/:id', ...change, async (request, response) => {
  await deleteBottleEvent(requireAuthenticatedActor(request), positive(request.params.id, 'Mã sự kiện không hợp lệ.'),
    positive(request.query.version, 'Phiên bản không hợp lệ.'))
  await sendList(request, response)
})

bottleEventRouter.get('/waivers', ...manage, async (request, response) => {
  response.set('Cache-Control', 'private, no-store').json({ waivers: await listBottleWaivers(requireAuthenticatedActor(request)) })
})

/** Bàn đang mở nào chưa gọi đủ chai. Rỗng khi ca này không có sự kiện. */
bottleEventRouter.get('/visits', requireAuthentication, requirePermission('order.read'), async (request, response) => {
  response.set('Cache-Control', 'private, no-store')
    .json({ visits: await listVisitBottleStatus(requireAuthenticatedActor(request)) })
})

/** Ghi lý do cho xem tạm tính khi chưa đủ chai. Ai xem được tạm tính thì ghi được. */
bottleEventRouter.post(
  '/visits/:visitId/waivers',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('order.read'),
  requireBodyIdempotencyKey('idempotencyKey'),
  idempotent('visit.bottle_waiver'),
  async (request, response) => {
    const body = (request.body ?? {}) as Record<string, unknown>
    const reason = typeof body.reason === 'string' ? body.reason.trim().replace(/\s+/g, ' ') : ''
    if (!reason || reason.length > WAIVER_REASON_MAX) {
      throw new AppError(400, 'BOTTLE_WAIVER_REASON_REQUIRED', `Cần ghi lý do, tối đa ${WAIVER_REASON_MAX} ký tự.`)
    }
    const status = await recordBottleWaiver(requireAuthenticatedActor(request), {
      visitId: positive(request.params.visitId, 'visitId phải là số nguyên dương.'),
      reason,
      idempotencyKey: String(body.idempotencyKey),
    }, idempotencyTransaction(response)!)
    response.status(201).json({ status })
  },
)
