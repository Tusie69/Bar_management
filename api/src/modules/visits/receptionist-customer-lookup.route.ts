/**
 * NA-52: hai endpoint tra cứu khách của Lễ tân.
 *
 * `GET /api/v1/le-tan/khach-hang?q=&sdt=&ngay=&page=` -> tìm theo tên, SĐT và/hoặc ngày, phân trang
 * `GET /api/v1/le-tan/khach-hang/:id/lich-su`   -> toàn bộ lịch sử đặt/đến
 *
 * Ba chốt chặn, cả ba ở backend:
 *
 * 1. `requireAuthentication` — phải có phiên hợp lệ.
 * 2. `requireLookupPortal` — phiên phải mở ở cổng Lễ tân (`/letan`) hoặc cổng
 *    Quản trị (`/admin`, tức SuperAdmin và Admin). Thu ngân, Phục vụ, CSKH,
 *    Pha chế đăng nhập ở cổng khác nên bị chặn ngay cả khi ai đó cấp nhầm
 *    permission cho vai của họ.
 * 3. `requirePermission('customer.directory.lookup')` — mã quyền riêng của
 *    NA-52, migration 0051 chỉ cấp cho OWNER, ADMIN và RECEPTIONIST.
 *
 * Không có chốt nào ở giao diện: NA-53 ẩn hay hiện nút gì cũng không đổi được
 * kết quả của ba middleware này.
 */
import { Router, type RequestHandler } from 'express'

import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { hasPermission } from '../../auth/auth.service.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { MAX_REFERRER_NAME_LENGTH } from '../referrers/referrer-model.js'
import { listUnlinkedEntries } from './customer-link.repository.js'
import {
  addShareholder, getCustomerForBookingForm, getCustomerLookupHistory, listShareholders, lookupCustomers,
  parseLookupDate, removeShareholder, suggestCustomers, updateCustomerProfile, type CustomerProfileUpdate, type ShareholderCreate,
} from './receptionist-customer-lookup.repository.js'

/** Cổng được phép tra cứu: Lễ tân, và Quản trị (SuperAdmin + Admin). */
const LOOKUP_PORTALS = new Set(['receptionist', 'admin'])

/**
 * Chặn theo cổng đăng nhập, độc lập với permission.
 *
 * Cổng nằm trong `auth_sessions.portal` do server ghi lúc đăng nhập, không do
 * client gửi, nên nó không thể bị giả. Đây là lớp phòng vệ thứ hai: nếu một
 * migration tương lai cấp `customer.directory.lookup` cho thêm một vai, vai đó
 * vẫn phải đăng nhập ở một trong hai cổng này mới gọi được.
 */
export const requireLookupPortal: RequestHandler = (request, _response, next) => {
  const actor = requireAuthenticatedActor(request)
  if (!actor.portal || !LOOKUP_PORTALS.has(actor.portal)) {
    throw new AppError(403, 'PERMISSION_DENIED', 'Chức năng tra cứu khách chỉ dùng được ở cổng Lễ tân hoặc Quản trị.')
  }
  next()
}

/** `page` là số nguyên dương, mặc định 1, trần 500 trang để offset không trôi. */
export function parsePage(value: unknown): number {
  if (value === undefined || value === '') return 1
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new AppError(422, 'VALIDATION_FAILED', 'page phải là số nguyên dương.')
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 500) {
    throw new AppError(422, 'VALIDATION_FAILED', 'page phải là số nguyên dương không quá 500.')
  }
  return parsed
}

function customerId(value: unknown): number {
  const parsed = typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : NaN
  if (!Number.isSafeInteger(parsed)) throw new AppError(422, 'VALIDATION_FAILED', 'customerId phải là số nguyên dương.')
  return parsed
}

export const receptionistCustomerLookupRouter: Router = Router()

const guards = [requireAuthentication, requireLookupPortal, requirePermission('customer.directory.lookup')] as const

receptionistCustomerLookupRouter.get('/khach-hang', ...guards, async (request, response) => {
  const query = request.query.q
  if (query !== undefined && typeof query !== 'string') {
    throw new AppError(422, 'VALIDATION_FAILED', 'Từ khoá tra cứu không hợp lệ.')
  }
  // Yêu cầu 11/12: `ngay` = ngày kinh doanh khách tới/đặt, YYYY-MM-DD.
  const date = request.query.ngay
  if (date !== undefined && typeof date !== 'string') {
    throw new AppError(422, 'VALIDATION_FAILED', 'Ngày tra cứu không hợp lệ.')
  }
  // Yêu cầu 21/12/2026: `sdt` = ô số điện thoại riêng, kết hợp VÀ với `q`.
  const phone = request.query.sdt
  if (phone !== undefined && typeof phone !== 'string') {
    throw new AppError(422, 'VALIDATION_FAILED', 'Số điện thoại tra cứu không hợp lệ.')
  }
  response.json(await lookupCustomers(
    requireAuthenticatedActor(request), query ?? '', parsePage(request.query.page), date, phone,
  ))
})

/**
 * 27/12/2026: lượt và booking chưa gắn khách, theo ngày kinh doanh và/hoặc tên. Không có số điện thoại nào trong kết quả.
 *
 * `GET /chua-gan-khach?ngay=&q=`
 */
receptionistCustomerLookupRouter.get('/chua-gan-khach', ...guards, async (request, response) => {
  const { ngay, q } = request.query
  if ((ngay !== undefined && typeof ngay !== 'string') || (q !== undefined && typeof q !== 'string')) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Điều kiện tìm không hợp lệ.')
  }
  const date = ngay?.trim() ? parseLookupDate(ngay) : null
  const name = q?.trim() || null
  if (date === null && name === null) throw new AppError(422, 'VALIDATION_FAILED', 'Cần chọn ngày hoặc nhập tên khách.')
  if (name !== null && (name.length < 2 || name.length > 120)) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Tên cần tìm phải dài từ 2 đến 120 ký tự.')
  }
  response.json({ items: await listUnlinkedEntries(requireAuthenticatedActor(request), { date, name }) })
})

/**
 * Đầu việc 108: gợi ý khách cũ của quán trong form đặt bàn.
 *
 * `GET  /khach-hang/goi-y?q=`     -> vài khách khớp, chỉ có 3 số cuối
 * `POST /khach-hang/:id/dien-form` -> tên và số đầy đủ của khách vừa chạm; cần thêm `customer.phone.reveal`, có nhật ký
 */
receptionistCustomerLookupRouter.get('/khach-hang/goi-y', ...guards, async (request, response) => {
  const query = request.query.q
  if (typeof query !== 'string') throw new AppError(422, 'VALIDATION_FAILED', 'Từ khoá tra cứu không hợp lệ.')
  response.json({ items: await suggestCustomers(requireAuthenticatedActor(request), query) })
})

receptionistCustomerLookupRouter.post(
  '/khach-hang/:id/dien-form',
  requireAuthentication,
  requireCsrfProtection,
  requireLookupPortal,
  requirePermission('customer.directory.lookup'),
  requirePermission('customer.phone.reveal'),
  async (request, response) => {
    const customer = await getCustomerForBookingForm(requireAuthenticatedActor(request), customerId(request.params.id))
    response.set('Cache-Control', 'no-store, private, max-age=0').json({ customer })
  },
)

receptionistCustomerLookupRouter.get('/khach-hang/:id/lich-su', ...guards, async (request, response) => {
  response.json(await getCustomerLookupHistory(requireAuthenticatedActor(request), customerId(request.params.id)))
})

/**
 * 12/12/2026: `PATCH /api/v1/le-tan/khach-hang/:id` — Lễ tân sửa hồ sơ khách (tên, SĐT, cổ đông).
 * Cùng chốt cổng như tra cứu, cộng CSRF và mã quyền riêng `customer.profile.update`; đổi `isShareholder` cần thêm
 * `booking.shareholder.manage`.
 *
 * Body: `{ version, name, isShareholder, phoneNumber? }`. `phoneNumber` vắng = giữ số cũ, `null` hoặc
 * chuỗi rỗng = xoá số, chuỗi = số mới (10 số bắt đầu bằng 0).
 */
export function parseCustomerProfileUpdate(value: unknown): CustomerProfileUpdate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Dữ liệu hồ sơ khách không hợp lệ.')
  }
  const body = value as Record<string, unknown>
  const allowed = new Set(['version', 'name', 'phoneNumber', 'isShareholder'])
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Hồ sơ khách chỉ sửa được tên, số điện thoại và cổ đông.')
  }
  if (typeof body.version !== 'number' || !Number.isSafeInteger(body.version) || body.version < 1) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Phiên bản hồ sơ khách không hợp lệ.')
  }
  if (body.name !== null && typeof body.name !== 'string') {
    throw new AppError(422, 'VALIDATION_FAILED', 'Tên khách không hợp lệ.')
  }
  if (typeof body.name === 'string' && body.name.trim().length > 120) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Tên khách tối đa 120 ký tự.')
  }
  if (typeof body.isShareholder !== 'boolean') {
    throw new AppError(422, 'VALIDATION_FAILED', 'Cần chọn khách có phải cổ đông hay không.')
  }
  let phoneNumber: string | null | undefined
  if ('phoneNumber' in body) {
    if (body.phoneNumber === null || body.phoneNumber === '') phoneNumber = null
    else if (typeof body.phoneNumber === 'string') phoneNumber = body.phoneNumber.trim()
    else throw new AppError(422, 'VALIDATION_FAILED', 'Số điện thoại không hợp lệ.')
    if (phoneNumber === '') phoneNumber = null
  }
  return {
    version: body.version,
    name: typeof body.name === 'string' ? body.name : null,
    isShareholder: body.isShareholder,
    ...(phoneNumber === undefined ? {} : { phoneNumber }),
  }
}

receptionistCustomerLookupRouter.patch(
  '/khach-hang/:id',
  requireAuthentication,
  requireCsrfProtection,
  requireLookupPortal,
  requirePermission('customer.profile.update'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const id = customerId(request.params.id)
    const input = parseCustomerProfileUpdate(request.body)
    const canManageShareholders = await hasPermission(actor, 'booking.shareholder.manage')
    response.json({ customer: await updateCustomerProfile(actor, id, input, { canManageShareholders }) })
  },
)

/**
 * 12/12/2026: màn Cổ đông.
 *
 * `GET    /api/v1/le-tan/co-dong`              -> cổ đông của quán (SĐT đầy đủ, có audit)
 * `POST   /api/v1/le-tan/co-dong`              -> `{ name, phoneNumber? }` thêm cổ đông
 * `DELETE /api/v1/le-tan/co-dong/:id?version=` -> ẩn khỏi danh sách, giữ hồ sơ khách
 *
 * Đọc dùng cùng chốt với tra cứu; ghi cần CSRF, quyền `customer.profile.update` (có thể tạo hoặc sửa hồ sơ khách) và
 * `booking.shareholder.manage` như sửa cổ đông qua `/referrers`.
 */
export function parseShareholderCreate(value: unknown): ShareholderCreate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Dữ liệu cổ đông không hợp lệ.')
  }
  const body = value as Record<string, unknown>
  if (Object.keys(body).some((key) => key !== 'name' && key !== 'phoneNumber')) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Cổ đông chỉ gồm tên và số điện thoại.')
  }
  if (typeof body.name !== 'string' || !body.name.trim()) {
    throw new AppError(422, 'VALIDATION_FAILED', 'Cần nhập tên cổ đông.')
  }
  if (body.name.trim().length > MAX_REFERRER_NAME_LENGTH) {
    throw new AppError(422, 'VALIDATION_FAILED', `Tên cổ đông tối đa ${MAX_REFERRER_NAME_LENGTH} ký tự.`)
  }
  let phoneNumber: string | null = null
  if (body.phoneNumber !== undefined && body.phoneNumber !== null) {
    if (typeof body.phoneNumber !== 'string') throw new AppError(422, 'VALIDATION_FAILED', 'Số điện thoại không hợp lệ.')
    phoneNumber = body.phoneNumber.trim() || null
  }
  return { name: body.name.trim(), phoneNumber }
}

function versionQuery(value: unknown): number {
  const parsed = typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : NaN
  if (!Number.isSafeInteger(parsed)) throw new AppError(422, 'VALIDATION_FAILED', 'Phiên bản hồ sơ khách không hợp lệ.')
  return parsed
}

const shareholderWriteGuards = [
  requireAuthentication,
  requireCsrfProtection,
  requireLookupPortal,
  requirePermission('customer.profile.update'),
  requirePermission('booking.shareholder.manage'),
] as const

receptionistCustomerLookupRouter.get('/co-dong', ...guards, async (request, response) => {
  response.json({ items: await listShareholders(requireAuthenticatedActor(request)) })
})

receptionistCustomerLookupRouter.post('/co-dong', ...shareholderWriteGuards, async (request, response) => {
  response.status(201).json({
    customer: await addShareholder(requireAuthenticatedActor(request), parseShareholderCreate(request.body)),
  })
})

receptionistCustomerLookupRouter.delete('/co-dong/:id', ...shareholderWriteGuards, async (request, response) => {
  response.json({
    customer: await removeShareholder(
      requireAuthenticatedActor(request),
      customerId(request.params.id),
      versionQuery(request.query.version),
    ),
  })
})
