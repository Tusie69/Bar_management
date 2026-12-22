import { Router } from 'express'

import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { hasPermission } from '../../auth/auth.service.js'
import { AppError } from '../../errors/app-error.js'
import { parseReferrerName, parseStaffRole } from './referrer-model.js'
import {
  createReferrer,
  listReferrers,
  SHAREHOLDER_MANAGE_DENIED,
  updateReferrer,
  type UpdateReferrerInput,
} from './referrer.repository.js'

/**
 * `/api/v1/referrers` — danh mục tag phụ của nguồn đặt bàn (migration 0068).
 *
 * - Đọc: ai xem được booking (`customer.view_masked`) thì đọc được danh sách để hiện và chọn tag.
 *   `?all=1` kèm người đã ẩn, cho màn quản lý.
 * - Ghi: cổ đông (`SHAREHOLDER`, chỉ có tên) và nhân viên (`STAFF`, tên + vai; mặc định khi không gửi `kind`)
 *   của quán đang đăng nhập. Nhân viên: quyền `booking.referrer.manage` (Chủ quán, Admin, Lễ tân).
 *   Cổ đông: thêm quyền `booking.shareholder.manage` (Chủ quán, Admin, Lễ tân; migration 0072, 0077).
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
    const kind = body.kind ?? 'STAFF'
    if (kind !== 'STAFF' && kind !== 'SHAREHOLDER') {
      throw new AppError(400, 'INVALID_REFERRER_KIND', 'Chỉ thêm được cổ đông hoặc nhân viên.')
    }
    if (kind === 'SHAREHOLDER' && body.staffRole !== undefined && body.staffRole !== null) {
      throw new AppError(400, 'INVALID_STAFF_ROLE', 'Cổ đông không có vai nhân viên.')
    }
    const actor = requireAuthenticatedActor(request)
    if (kind === 'SHAREHOLDER' && !await hasPermission(actor, 'booking.shareholder.manage')) {
      throw new AppError(403, 'PERMISSION_DENIED', SHAREHOLDER_MANAGE_DENIED)
    }
    const displayName = parseReferrerName(body.displayName)
    const referrer = await createReferrer(
      actor,
      kind === 'STAFF'
        ? { kind, displayName, staffRole: parseStaffRole(body.staffRole) }
        : { kind, displayName, staffRole: null },
    )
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
    if (!Number.isSafeInteger(id) || id <= 0) throw new AppError(400, 'INVALID_REFERRER_ID', 'Mã người giới thiệu không hợp lệ.')
    const body = objectBody(request.body)
    const expectedVersion = Number(body.version)
    if (!Number.isSafeInteger(expectedVersion) || expectedVersion <= 0) {
      throw new AppError(400, 'INVALID_VERSION', 'Thiếu phiên bản của người giới thiệu.')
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
    // Cổ đông hay nhân viên do dòng đang lưu quyết định (kiểm trong transaction), không theo body.
    const actor = requireAuthenticatedActor(request)
    const canManageShareholders = await hasPermission(actor, 'booking.shareholder.manage')
    response.json({ referrer: await updateReferrer(actor, id, input, { canManageShareholders }) })
  },
)
