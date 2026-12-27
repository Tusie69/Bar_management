import { Router } from 'express'

import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { idempotent, idempotencyTransaction } from '../../middleware/idempotency.js'
import { applicationNow } from '../../time/application-clock.js'
import { businessDateAt } from '../bookings/business-date.js'
import { getVenueShift } from '../venues/venue-shift.js'
import { parseGuestMix, type GuestMix } from '../visits/guest-mix.js'
import { guestDetailsRequired, requestedCustomerId, requireGuestMix } from '../visits/guest-rules.js'
import { createSocialGroup, updateSocialGroup } from './social.repository.js'

/** Nhóm khách khu Social. Đóng, xóa nhầm, xếp vào bàn dùng `/visits/:id/close`, `/purge`, `/move` như mọi lượt khách. */
export const socialRouter: Router = Router()

function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(400, 'INVALID_BODY', 'Dữ liệu gửi lên không hợp lệ.')
  }
  return value as Record<string, unknown>
}

function positiveInteger(value: unknown, code: string, message: string): number {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new AppError(400, code, message)
  return parsed
}

function groupSize(body: Record<string, unknown>): { partySize: number; guestMix: GuestMix | null } {
  const partySize = positiveInteger(body.partySize, 'INVALID_PARTY_SIZE', 'Số khách không hợp lệ.')
  if (partySize > 500) throw new AppError(400, 'INVALID_PARTY_SIZE', 'Số khách phải từ 1 đến 500.')
  return { partySize, guestMix: parseGuestMix(body.guestMix, partySize) }
}

/** `undefined` khi không gửi; `null` khi gửi rỗng. */
function optionalGuestName(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string' || value.trim().length > 120) {
    throw new AppError(400, 'INVALID_GUEST_NAME', 'Tên khách không được vượt quá 120 ký tự.')
  }
  return value.trim() || null
}

socialRouter.post(
  '/groups',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('visit.walkin'),
  idempotent('social.group.create'),
  async (request, response) => {
    const body = objectBody(request.body)
    if (body.phoneNumber !== undefined && (typeof body.phoneNumber !== 'string' || body.phoneNumber.length > 20)) {
      throw new AppError(422, 'INVALID_PHONE_NUMBER', 'Số điện thoại không hợp lệ.')
    }
    const guestName = optionalGuestName(body.guestName)
    const phoneNumber = body.phoneNumber?.trim()
    const actor = requireAuthenticatedActor(request)
    const size = groupSize(body)
    if (await guestDetailsRequired(actor)) requireGuestMix(size.guestMix)
    const customerId = await requestedCustomerId(actor, body.customerId)
    response.status(201).json(await createSocialGroup(actor, {
      ...size,
      ...(customerId ? { customerId } : {}),
      ...(guestName ? { guestName } : {}),
      ...(phoneNumber ? { phoneNumber } : {}),
      businessDate: businessDateAt(applicationNow(), await getVenueShift(actor)),
    }, idempotencyTransaction(response)))
  },
)

socialRouter.patch(
  '/groups/:visitId',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('visit.walkin'),
  async (request, response) => {
    const body = objectBody(request.body)
    const guestName = optionalGuestName(body.guestName)
    const actor = requireAuthenticatedActor(request)
    response.json(await updateSocialGroup(actor, {
      requireGuestDetails: await guestDetailsRequired(actor),
      visitId: positiveInteger(request.params.visitId, 'INVALID_VISIT_ID', 'Mã nhóm không hợp lệ.'),
      expectedVersion: positiveInteger(body.version, 'INVALID_VERSION', 'Phiên bản nhóm không hợp lệ.'),
      ...groupSize(body),
      ...(guestName === undefined ? {} : { guestName }),
    }))
  },
)
