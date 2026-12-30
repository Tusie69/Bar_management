import { Router } from 'express'

import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { AppError } from '../../errors/app-error.js'
import {
  parseBackupAccount, parsePaymentAccount, readBackupAccount, readPaymentAccount, updateBackupAccount, updatePaymentAccount,
} from '../bills/payment-account.js'
import { parsePaymentFeatures, readPaymentFeatures, updatePaymentFeatures } from '../bills/payment-features.js'
import { leaderOrdersEnabled, parseLeaderOrdersUpdate, updateLeaderOrders } from '../orders/leader-orders.settings.js'
import {
  parseOrderCancellationUpdate, readReadyCancelApproval, updateOrderCancellation,
} from '../orders/ready-cancel-approval.js'
import { setSocialEnabled } from '../social/social.repository.js'
import { readOptionalTables, setOptionalTablesVisible } from '../tables/optional-tables.repository.js'
import { parseAutoCountsUpdate, updateAutoCounts } from './auto-counts.js'
import { type BookingWindow, DEFAULT_BOOKING_WINDOW } from './booking-window.js'
import { parseFeaturesUpdate, readVenueFeatures, updateVenueFeatures } from './venue-features.js'
import { parseInvoiceUpdate, readVenueInvoice, updateVenueInvoice } from './venue-invoice.js'
import {
  listOrderingCategories, parseOrderingUpdate, readVenueOrdering, updateVenueOrdering,
} from './venue-ordering.js'
import {
  getVenueSettings,
  shiftServesBookingWindow,
  updateVenueSettings,
  validQuickTimes,
  validShiftBoundary,
  normalizeShiftBoundary,
  type VenueSettings,
  type VenueSettingsUpdate,
} from './venue-settings.repository.js'
import { getVenueShift } from './venue-shift.js'
import { parseVatUpdate, readVatRate, updateVatRate } from './venue-vat.js'

export const venueSettingsRouter: Router = Router()
export const settingsRouter: Router = Router()

type Actor = ReturnType<typeof requireAuthenticatedActor>

async function publicSettings(actor: Actor, settings: VenueSettings) {
  return {
    quickTimes: settings.quick_times,
    upcomingMinutes: settings.upcoming_minutes,
    noShowMinutes: settings.no_show_minutes,
    // TU-38 — the operating shift, so a client can show and edit it instead of assuming it.
    businessDayStartLocal: settings.business_day_start_local,
    businessDayCutoffLocal: settings.business_day_cutoff_local,
    // 21/12/2026: Bàn out / Bàn hủy tự đếm hay Lễ tân tự điền.
    autoOutCancelCount: settings.auto_out_cancel_count,
    // Từng số của cửa sổ Đếm khách; đổi bằng `PUT /settings/auto-counts`.
    autoCounts: settings.auto_counts,
    // Khu Social; đổi bằng `PUT /settings/social`.
    socialEnabled: settings.social_enabled,
    // 404: mức VAT áp cho bill xuất từ lúc này; đổi bằng `PUT /settings/vat`.
    vatRateBasisPoints: await readVatRate(actor),
    // 001: tính năng riêng của quán; đổi bằng `PUT /settings/features`.
    features: await readVenueFeatures(actor),
    // 403: địa chỉ in trên bill; đổi bằng `PUT /settings/invoice`.
    invoice: await readVenueInvoice(actor),
    // 207: nhóm mở sẵn và ghi chú nhanh ở màn gọi món; đổi bằng `PUT /settings/ordering`.
    ordering: await readVenueOrdering(actor),
    // Q35: huỷ món đã làm xong phải duyệt; đổi bằng `PUT /settings/order-cancellation`.
    orderCancellation: { readyNeedsApproval: await readReadyCancelApproval(actor) },
    // Đợt 4: leader duyệt đơn; đổi bằng `PUT /settings/leader-orders`.
    leaderOrders: { enabled: await leaderOrdersEnabled(actor) },
  }
}

function parseSettingsUpdate(value: unknown, window: BookingWindow = DEFAULT_BOOKING_WINDOW): VenueSettingsUpdate {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AppError(400, 'INVALID_SETTINGS_PAYLOAD', 'Cấu hình phải là một object JSON.')
  }
  const body = value as Record<string, unknown>
  const required = ['quickTimes', 'upcomingMinutes', 'noShowMinutes'] as const
  // TU-38 — the shift pair is optional, so a client that does not manage it keeps sending the
  // same three keys it always did.
  const optional = ['businessDayStartLocal', 'businessDayCutoffLocal', 'autoOutCancelCount'] as const
  const allowed = new Set<string>([...required, ...optional])
  if (Object.keys(body).some((key) => !allowed.has(key)) || required.some((key) => !(key in body))) {
    throw new AppError(
      400,
      'INVALID_SETTINGS_PAYLOAD',
      'Chỉ chấp nhận quickTimes, upcomingMinutes, noShowMinutes'
        + ', cặp businessDayStartLocal/businessDayCutoffLocal và autoOutCancelCount.',
    )
  }
  if (!validQuickTimes(body.quickTimes, window)) {
    throw new AppError(
      400,
      'INVALID_QUICK_TIMES',
      `quickTimes phải có 1–24 giờ HH:mm không trùng, trong cửa sổ ${window.start}–${window.end}.`,
    )
  }
  if (!Number.isInteger(body.upcomingMinutes) || Number(body.upcomingMinutes) < 1 || Number(body.upcomingMinutes) > 240) {
    throw new AppError(400, 'INVALID_UPCOMING_MINUTES', 'upcomingMinutes phải là số nguyên từ 1 đến 240.')
  }
  if (!Number.isInteger(body.noShowMinutes) || Number(body.noShowMinutes) < 0 || Number(body.noShowMinutes) > 65_535) {
    throw new AppError(400, 'INVALID_NO_SHOW_MINUTES', 'noShowMinutes phải là số nguyên từ 0 đến 65535.')
  }
  if (body.autoOutCancelCount !== undefined && typeof body.autoOutCancelCount !== 'boolean') {
    throw new AppError(400, 'INVALID_AUTO_OUT_CANCEL_COUNT', 'autoOutCancelCount phải là true hoặc false.')
  }
  const autoCount = body.autoOutCancelCount === undefined ? {} : { autoOutCancelCount: body.autoOutCancelCount }
  const hasStart = body.businessDayStartLocal !== undefined
  const hasCutoff = body.businessDayCutoffLocal !== undefined
  if (hasStart !== hasCutoff) {
    // A shift is a pair. Validating one half against the stored other half would let a
    // two-step edit pass through a combination neither request ever asked for.
    throw new AppError(
      400,
      'INCOMPLETE_BUSINESS_DAY_SHIFT',
      'Phải gửi cả businessDayStartLocal và businessDayCutoffLocal.',
    )
  }
  if (!hasStart) {
    return {
      quickTimes: [...body.quickTimes],
      upcomingMinutes: Number(body.upcomingMinutes),
      noShowMinutes: Number(body.noShowMinutes),
      ...autoCount,
    }
  }
  if (!validShiftBoundary(body.businessDayStartLocal) || !validShiftBoundary(body.businessDayCutoffLocal)) {
    throw new AppError(
      400,
      'INVALID_BUSINESS_DAY_SHIFT',
      'Giờ mở ca và mốc cắt ca phải có dạng HH:mm hoặc HH:mm:ss.',
    )
  }
  const startLocal = normalizeShiftBoundary(body.businessDayStartLocal)
  const cutoffLocal = normalizeShiftBoundary(body.businessDayCutoffLocal)
  if (!shiftServesBookingWindow(startLocal, cutoffLocal, window)) {
    throw new AppError(
      400,
      'SHIFT_CANNOT_SERVE_BOOKING_WINDOW',
      `Ca vận hành phải bao trọn cửa sổ nhận booking ${window.start}–${window.end}.`,
    )
  }
  return {
    quickTimes: [...body.quickTimes],
    upcomingMinutes: Number(body.upcomingMinutes),
    noShowMinutes: Number(body.noShowMinutes),
    businessDayStartLocal: startLocal,
    businessDayCutoffLocal: cutoffLocal,
    ...autoCount,
  }
}

settingsRouter.get('/', requireAuthentication, async (request, response) => {
  const actor = requireAuthenticatedActor(request)
  response.set('Cache-Control', 'no-store').json(await publicSettings(actor, await getVenueSettings(actor)))
})

settingsRouter.put(
  '/',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('venue.configure'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    // Khung giờ nhận đặt bàn là của từng quán (MID9 cả ca 19:30–04:55, Blank 17:00–23:30).
    const { bookingWindow } = await getVenueShift(actor)
    const settings = await updateVenueSettings(actor, parseSettingsUpdate(request.body as unknown, bookingWindow))
    response.set('Cache-Control', 'no-store').json(await publicSettings(actor, settings))
  },
)

/** 21/12/2026: bật/tắt tự đếm từng số. Quyền riêng để Lễ tân đổi được mà không đụng cấu hình khác của quán. */
settingsRouter.put(
  '/auto-counts',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('guest_count.auto.configure'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    await updateAutoCounts(actor, parseAutoCountsUpdate(request.body as unknown))
    response.set('Cache-Control', 'no-store').json(await publicSettings(actor, await getVenueSettings(actor)))
  },
)

/** 22/12/2026: bật/tắt khu Social cho khách đứng. Tắt bị từ chối khi còn nhóm đang mở. */
settingsRouter.put(
  '/social',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('venue.social.configure'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const enabled = (request.body as { enabled?: unknown } | null)?.enabled
    if (typeof enabled !== 'boolean') throw new AppError(400, 'INVALID_SOCIAL_ENABLED', 'enabled phải là true hoặc false.')
    await setSocialEnabled(actor, enabled)
    response.set('Cache-Control', 'no-store').json(await publicSettings(actor, await getVenueSettings(actor)))
  },
)

/** 29/12/2026: hiện, ẩn bàn ít dùng của từng quán (21GAM: C3, A7; MID9: G4, V8; Blank: N5, N6). Quyền của bàn sơ cua vì cùng là việc Lễ tân sửa sơ đồ trong ca. */
settingsRouter.get('/optional-tables', requireAuthentication, async (request, response) => {
  response.set('Cache-Control', 'no-store').json(await readOptionalTables(requireAuthenticatedActor(request)))
})

settingsRouter.put(
  '/optional-tables',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('table.spare.configure'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const visible = (request.body as { visible?: unknown } | null)?.visible
    if (typeof visible !== 'boolean') throw new AppError(400, 'INVALID_OPTIONAL_TABLES', 'visible phải là true hoặc false.')
    await setOptionalTablesVisible(actor, visible)
    response.set('Cache-Control', 'no-store').json(await readOptionalTables(actor))
  },
)

/** Đợt 2 — các mục người có `venue.settings.manage` (Chủ quán, Admin) đổi được. Mỗi mục một đường dẫn, lưu riêng và ghi nhật ký riêng. */
function configRoute<T>(path: string, parse: (body: unknown) => T, update: (actor: Actor, input: T) => Promise<void>) {
  settingsRouter.put(
    path,
    requireAuthentication,
    requireCsrfProtection,
    requirePermission('venue.settings.manage'),
    async (request, response) => {
      const actor = requireAuthenticatedActor(request)
      await update(actor, parse(request.body as unknown))
      response.set('Cache-Control', 'no-store').json(await publicSettings(actor, await getVenueSettings(actor)))
    },
  )
}

configRoute('/vat', parseVatUpdate, updateVatRate)
configRoute('/features', parseFeaturesUpdate, updateVenueFeatures)
configRoute('/invoice', parseInvoiceUpdate, updateVenueInvoice)
configRoute('/ordering', parseOrderingUpdate, updateVenueOrdering)
configRoute('/order-cancellation', parseOrderCancellationUpdate, updateOrderCancellation)
configRoute('/leader-orders', parseLeaderOrdersUpdate, updateLeaderOrders)
configRoute('/payment-account', parsePaymentAccount, updatePaymentAccount)
configRoute('/backup-payment-account', parseBackupAccount, updateBackupAccount)
configRoute('/payment-features', parsePaymentFeatures, updatePaymentFeatures)

/** Đợt 3: mọi vai đọc được để màn thu tiền biết có hiện tính năng mới hay không; chỉ là công tắc, không có gì riêng tư. */
settingsRouter.get('/payment-features', requireAuthentication, async (request, response) => {
  response.set('Cache-Control', 'no-store').json(await readPaymentFeatures(requireAuthenticatedActor(request)))
})

settingsRouter.get(
  '/backup-payment-account',
  requireAuthentication,
  requirePermission('venue.settings.manage'),
  async (request, response) => {
    response.set('Cache-Control', 'no-store').json(await readBackupAccount(requireAuthenticatedActor(request)))
  },
)

settingsRouter.get(
  '/ordering-categories',
  requireAuthentication,
  requirePermission('venue.settings.manage'),
  async (request, response) => {
    response.set('Cache-Control', 'no-store').json(await listOrderingCategories(requireAuthenticatedActor(request)))
  },
)

/** 402: không nằm trong `GET /settings` vì mọi vai đều đọc được cái đó. */
settingsRouter.get(
  '/payment-account',
  requireAuthentication,
  requirePermission('venue.settings.manage'),
  async (request, response) => {
    response.set('Cache-Control', 'no-store').json(await readPaymentAccount(requireAuthenticatedActor(request)))
  },
)

venueSettingsRouter.get('/:id/settings', requireAuthentication, requirePermission('customer.view_masked'), async (request, response) => {
  const actor = requireAuthenticatedActor(request)
  if (request.params.id !== String(actor.venueId)) {
    throw new AppError(404, 'VENUE_NOT_FOUND', 'Không tìm thấy địa điểm vận hành.')
  }
  response.set('Cache-Control', 'no-store').json({ venueId: actor.venueId, settings: await getVenueSettings(actor) })
})
