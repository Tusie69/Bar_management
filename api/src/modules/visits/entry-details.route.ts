/**
 * 27/12/2026 — hai thao tác dùng chung cho booking Đã đặt và lượt khách, gắn vào cả `/bookings/:id` lẫn `/visits/:id`:
 *
 * `PATCH …/guests`   sửa số khách và quốc tịch (`reservation.update`)
 * `POST  …/customer` gắn, đổi hoặc bỏ khách (`reservation.update` + `customer.directory.lookup`, cổng Lễ tân và Quản trị)
 */
import type { Request, Router } from 'express'

import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { idempotent, idempotencyTransaction } from '../../middleware/idempotency.js'
import { linkEntryCustomer, type CustomerChoice } from './customer-link.repository.js'
import type { EntryKind } from './entry-lock.js'
import { parseGuestMix } from './guest-mix.js'
import { guestDetailsRequired } from './guest-rules.js'
import { requireLookupPortal } from './receptionist-customer-lookup.route.js'
import { updateEntryGuests } from './visit-guests.repository.js'

function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(400, 'INVALID_BODY', 'Dữ liệu gửi lên không hợp lệ.')
  }
  return value as Record<string, unknown>
}

function positiveInteger(value: unknown, code: string, message: string): number {
  const parsed = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new AppError(400, code, message)
  return parsed
}

/** Đúng một trong ba: `customerId` là số, `customerId: null` (bỏ gắn), hoặc `phoneNumber` kèm `name` tùy chọn. */
export function parseCustomerChoice(body: Record<string, unknown>): CustomerChoice {
  const byPhone = body.phoneNumber !== undefined
  if (byPhone === (body.customerId !== undefined)) {
    throw new AppError(400, 'INVALID_CUSTOMER_CHOICE', 'Hãy chọn một khách cũ hoặc nhập số điện thoại.')
  }
  if (!byPhone) {
    return body.customerId === null
      ? { kind: 'none' }
      : { kind: 'existing', customerId: positiveInteger(body.customerId, 'INVALID_CUSTOMER_ID', 'Mã hồ sơ khách không hợp lệ.') }
  }
  if (typeof body.phoneNumber !== 'string' || !body.phoneNumber.trim() || body.phoneNumber.length > 20) {
    throw new AppError(422, 'INVALID_PHONE_NUMBER', 'Số điện thoại không hợp lệ.')
  }
  if (body.name !== undefined && body.name !== null && (typeof body.name !== 'string' || body.name.trim().length > 120)) {
    throw new AppError(400, 'INVALID_GUEST_NAME', 'Tên khách không được vượt quá 120 ký tự.')
  }
  return { kind: 'phone', phoneNumber: body.phoneNumber.trim(), name: typeof body.name === 'string' ? body.name.trim() || null : null }
}

export function mountEntryDetailRoutes(router: Router, kind: EntryKind): void {
  const target = (request: Request) => {
    const body = objectBody(request.body)
    return {
      body,
      id: positiveInteger(request.params.id, 'INVALID_ENTRY_ID', 'Mã lượt không hợp lệ.'),
      expectedVersion: positiveInteger(body.version, 'INVALID_VERSION', 'Phiên bản không hợp lệ.'),
    }
  }

  router.patch(
    '/:id/guests', requireAuthentication, requireCsrfProtection, requirePermission('reservation.update'),
    async (request, response) => {
      const actor = requireAuthenticatedActor(request)
      const { body, id, expectedVersion } = target(request)
      const partySize = positiveInteger(body.partySize, 'INVALID_PARTY_SIZE', 'Số khách không hợp lệ.')
      if (partySize > 500) throw new AppError(400, 'INVALID_PARTY_SIZE', 'Số khách phải từ 1 đến 500.')
      response.json(await updateEntryGuests(actor, kind, id, {
        expectedVersion, partySize, guestMix: parseGuestMix(body.guestMix, partySize),
        requireGuestDetails: await guestDetailsRequired(actor),
      }))
    },
  )

  router.post(
    '/:id/customer', requireAuthentication, requireCsrfProtection, requireLookupPortal,
    requirePermission('reservation.update'), requirePermission('customer.directory.lookup'),
    (request, response, next) => idempotent(`${kind}.customer:${String(request.params.id)}`)(request, response, next),
    async (request, response) => {
      const { body, id, expectedVersion } = target(request)
      if (body.confirmTransfer !== undefined && typeof body.confirmTransfer !== 'boolean') {
        throw new AppError(400, 'INVALID_CONFIRMATION', 'Xác nhận chuyển khách không hợp lệ.')
      }
      response.json(await linkEntryCustomer(requireAuthenticatedActor(request), kind, id, {
        expectedVersion, choice: parseCustomerChoice(body), confirmTransfer: body.confirmTransfer === true,
      }, idempotencyTransaction(response)))
    },
  )
}
