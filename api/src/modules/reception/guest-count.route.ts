import { Router } from 'express'

import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import { publishFloorChange } from '../tables/floor-change-stream.js'
import { resolveRequestBusinessDate, validateCalendarDate } from '../bookings/business-date.js'
import { AUTO_COUNT_KEYS } from '../venues/auto-counts.js'
import {
  getReceptionGuestCount,
  updateReceptionGuestCount,
  type GuestCountUpdate,
} from './guest-count.repository.js'

export const receptionRouter: Router = Router()

const valueKeys = ['arrivedBefore', 'arrivedAfter'] as const
/** Bản web đầu ngày 21/12/2026 gửi Bàn out / Bàn hủy ở ngoài cùng; bản mới gửi trong `manual`. */
const manualExitKeys = ['outTables', 'cancelledTables'] as const
/** Trần một ô đếm: UNSIGNED INT của MySQL. */
const GUEST_COUNT_MAX = 4_294_967_295
/**
 * Yêu cầu 10/12/2026: bốn ô khách đặt nay hệ thống tự đếm. Yêu cầu 12/12/2026: "Tổng đã tới" tự
 * cộng = Trước 21:30 + Sau 21:30. Bản web cũ còn mở trên máy Lễ tân vẫn gửi kèm các khoá này;
 * nhận nhưng bỏ qua để không làm hỏng nút Lưu trong lúc chuyển phiên bản.
 */
const ignoredKeys = ['arrivedTotal', 'bookedTables', 'bookedGuests', 'returningGuests', 'newGuests'] as const

function businessDate(value: unknown): string {
  if (typeof value !== 'string') throw new AppError(400, 'INVALID_BUSINESS_DATE', 'Ngày kinh doanh không hợp lệ.')
  return validateCalendarDate(value)
}

export function parseGuestCountUpdate(value: unknown): GuestCountUpdate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(400, 'INVALID_GUEST_COUNT', 'Dữ liệu bộ đếm không hợp lệ.')
  }
  const body = value as Record<string, unknown>
  const required = ['businessDate', 'version', ...valueKeys]
  const allowed = new Set<string>([...required, 'manual', ...manualExitKeys, ...ignoredKeys])
  if (Object.keys(body).some((key) => !allowed.has(key)) || required.some((key) => !(key in body))) {
    throw new AppError(400, 'INVALID_GUEST_COUNT', 'Phải gửi đủ số khách trước và sau 21:30, ngày và version.')
  }
  const version = body.version
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
    throw new AppError(400, 'INVALID_VERSION', 'Phiên bản bộ đếm không hợp lệ.')
  }
  const countOf = (key: string, label: string, source: Record<string, unknown> = body): number => {
    const parsed = source[key]
    if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed < 0 || parsed > GUEST_COUNT_MAX) {
      throw new AppError(400, 'INVALID_GUEST_COUNT', `${label} phải là số nguyên không âm hợp lệ.`)
    }
    return parsed
  }
  const values = Object.fromEntries(
    valueKeys.map((key) => [key, countOf(key, 'Số khách')]),
  ) as unknown as Pick<GuestCountUpdate, (typeof valueKeys)[number]>
  const rawManual = body.manual ?? {}
  if (
    typeof rawManual !== 'object' || rawManual === null || Array.isArray(rawManual)
    || Object.keys(rawManual).some((key) => !(AUTO_COUNT_KEYS as readonly string[]).includes(key))
  ) {
    throw new AppError(400, 'INVALID_GUEST_COUNT', 'Các số tự điền không hợp lệ.')
  }
  const manual: NonNullable<GuestCountUpdate['manual']> = {
    ...Object.fromEntries(
      manualExitKeys.filter((key) => key in body).map((key) => [key, countOf(key, 'Số bàn out / bàn hủy')]),
    ),
    ...Object.fromEntries(
      Object.keys(rawManual).map((key) => [key, countOf(key, 'Số tự điền', rawManual as Record<string, unknown>)]),
    ),
  }
  if (values.arrivedBefore + values.arrivedAfter > GUEST_COUNT_MAX) {
    throw new AppError(400, 'INVALID_GUEST_COUNT', 'Tổng số khách vượt quá giới hạn.')
  }
  return {
    businessDate: businessDate(body.businessDate),
    expectedVersion: version,
    ...values,
    ...(Object.keys(manual).length ? { manual } : {}),
  }
}

receptionRouter.get(
  '/guest-counts',
  requireAuthentication,
  requirePermission('customer.view_masked'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const date = await resolveRequestBusinessDate(request.query.date, actor)
    response.set('Cache-Control', 'no-store').json({ guestCount: await getReceptionGuestCount(actor, date) })
  },
)

receptionRouter.put(
  '/guest-counts',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('reservation.update'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const result = await updateReceptionGuestCount(actor, parseGuestCountUpdate(request.body))
    response.set('Cache-Control', 'no-store').json({ guestCount: result.guestCount })
    void publishFloorChange({
      organizationId: actor.organizationId,
      venueId: actor.venueId,
      changeSeq: String(result.changeSeq),
    })
  },
)
