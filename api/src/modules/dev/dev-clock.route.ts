/**
 * TU-42 — `GET/PUT /api/v1/dev/clock`.
 *
 * Router này CHỈ được gắn khi APP_ENV=dev (xem app.ts). Trên Production không
 * có route nào ở đây, nên `/api/v1/dev/*` rơi vào 404 mặc định — không phải
 * 403, để không lộ rằng có một tính năng bị khoá.
 *
 * GET: mọi tài khoản đã đăng nhập. Máy Lễ tân, Phục vụ cũng phải biết đang giả
 *      lập mấy giờ để header, ngày ca và đồng hồ đếm khớp với server.
 * PUT: cũng mọi tài khoản đã đăng nhập (28/12/2026): người thử vai Phục vụ hay
 *      Bar tự nhảy giờ được, không phải đăng xuất sang SuperAdmin. Dữ liệu mẫu
 *      bên dưới thì vẫn cần `venue.configure`, vì nó xoá việc người khác đang thử.
 */
import { Router } from 'express'

import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { getAuthentication, requireAuthenticatedActor, type AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { hasPermission } from '../../auth/auth.service.js'
import { broadcastVenueEvent } from '../tables/floor-change-stream.js'
import { getVenueShift } from '../venues/venue-shift.js'
import { realNow } from '../../time/application-clock.js'
import { DEV_CLOCK_PRESETS, offsetFor, parseDevClockRequest } from './dev-clock.model.js'
import { readDevClock, saveDevClock } from './dev-clock.repository.js'
import { parseDevScenario, resetDevData, seedDevScenario } from './dev-data.repository.js'

export const devRouter: Router = Router()

const canSeedData = (actor: AuthenticatedActor) => hasPermission(actor, 'venue.configure')

devRouter.get('/clock', requireAuthentication, async (request, response) => {
  const actor = requireAuthenticatedActor(request)
  response.set('Cache-Control', 'no-store').json(readDevClock(await canSeedData(actor)))
})

devRouter.put(
  '/clock',
  requireAuthentication,
  requireCsrfProtection,
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const body = parseDevClockRequest(request.body as unknown)
    const shift = await getVenueShift(actor)
    const offsetMs = offsetFor(body, realNow(), shift.cutoffHour)
    const label = body.kind === 'preset'
      ? `${body.preset} · ${DEV_CLOCK_PRESETS[body.preset]}`
      : body.kind === 'at' ? body.localDateTime : 'Giờ thật'
    await saveDevClock(actor, getAuthentication(request)?.displayName ?? '', offsetMs, label)
    const state = readDevClock(await canSeedData(actor))
    // Mọi máy đang mở sơ đồ nhận sự kiện này qua kênh SSE sẵn có và tự tải lại.
    await broadcastVenueEvent(actor.organizationId, actor.venueId, 'dev-clock-changed', {
      offsetMs: state.offsetMs, now: state.now,
    })
    response.set('Cache-Control', 'no-store').json(state)
  },
)

/**
 * TU-43 — dữ liệu mẫu tức thì. Khác với đổi giờ: chỉ SuperAdmin
 * (`venue.configure`), chỉ trên bản Dev (router không gắn ở Production → 404),
 * và repository còn hỏi lại MySQL tên database phải kết thúc bằng `_dev`.
 */
devRouter.post(
  '/seed',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('venue.configure'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const result = await seedDevScenario(actor, parseDevScenario(request.body as unknown))
    await broadcastVenueEvent(actor.organizationId, actor.venueId, 'dev-data-changed', { scenario: result.scenario })
    response.set('Cache-Control', 'no-store').json(result)
  },
)

devRouter.post(
  '/reset',
  requireAuthentication,
  requireCsrfProtection,
  requirePermission('venue.configure'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    const result = await resetDevData(actor)
    await broadcastVenueEvent(actor.organizationId, actor.venueId, 'dev-data-changed', { scenario: 'reset' })
    response.set('Cache-Control', 'no-store').json(result)
  },
)
