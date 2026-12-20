import { Router } from 'express'

import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { parseReferrerName, parseStaffRole } from './referrer-model.js'
import { createStaffReferrer, listReferrers, updateStaffReferrer, type UpdateReferrerInput } from './referrer.repository.js'

/**
 * `/api/v1/referrers` — danh mục tag phụ của nguồn đặt bàn (migration 0068).
 *
 * - Đọc: ai xem được booking (`customer.view_masked`) thì đọc được danh sách để hiện và chọn tag.
 *   `?all=1` kèm người đã ẩn, cho màn quản lý.
 * - Ghi: chỉ nhân viên (`STAFF`); cổ đông là danh sách cố định. Quyền `booking.referrer.manage`
 *   (Chủ quán, Admin, Lễ tân).
 */
export const referrerRouter: Router = Router()

function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(400, 'INVALID_BODY', 'Dữ liệu gửi lên không hợp lệ.')
  }
  return value as Record<string, unknown>
}

referrerRouter.get('/', requireAuthentication, requirePermission('customer.view_masked'), async (request, response) => {
  const actor = requireAuthenticatedActor(request)
  const includeInactive = request.query.all === '1' || request.query.all === 'true'
  response.set('Cache-Control', 'no-store').json({ referrers: await listReferrers(actor, { includeInactive }) })
})

referrerRouter.post(
  '/',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('booking.referrer.manage'),
  async (request, response) => {
    const body = objectBody(request.body)
    if (body.kind !== undefined && body.kind !== 'STAFF') {
      throw new AppError(400, 'REFERRER_FIXED', 'Chỉ thêm được nhân viên; danh sách cổ đông là cố định.')
    }
    const referrer = await createStaffReferrer(requireAuthenticatedActor(request), {
      displayName: parseReferrerName(body.displayName),
      staffRole: parseStaffRole(body.staffRole),
    })
    response.status(201).json({ referrer })
  },
)

referrerRouter.patch(
  '/:id',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('booking.referrer.manage'),
  async (request, response) => {
    const id = Number(request.params.id)
    if (!Number.isSafeInteger(id) || id <= 0) throw new AppError(400, 'INVALID_REFERRER_ID', 'Mã nhân viên không hợp lệ.')
    const body = objectBody(request.body)
    const expectedVersion = Number(body.version)
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion <= 0) {
      throw new AppError(400, 'INVALID_VERSION', 'Thiếu phiên bản của nhân viên.')
    }
    if (body.isActive !== undefined && typeof body.isActive !== 'boolean') {
      throw new AppError(400, 'INVALID_ACTIVE', 'Trạng thái hiện/ẩn phải là boolean.')
    }
    const input: UpdateReferrerInput = {
      expectedVersion,
      ...(body.displayName === undefined ? {} : { displayName: parseReferrerName(body.displayName) }),
      ...(body.staffRole === undefined ? {} : { staffRole: parseStaffRole(body.staffRole) }),
      ...(body.isActive === undefined ? {} : { isActive: body.isActive }),
    }
    response.json({ referrer: await updateStaffReferrer(requireAuthenticatedActor(request), id, input) })
  },
)
