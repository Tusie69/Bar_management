/** Nhóm phục vụ, lịch xoay khu và phân bàn. Quản lý khai; leader chỉ phân bàn trong khu của mình. */
import { Router, type Request, type Response } from 'express'

import { requireAuthenticatedActor } from '../../auth/authenticated-actor.js'
import { requireAuthentication, requireCsrfProtection, requirePermission } from '../../auth/auth.middleware.js'
import { AppError } from '../../errors/app-error.js'
import { validateCalendarDate } from '../bookings/business-date.js'
import { publishCommittedFloorChange } from '../tables/floor-change-stream.js'
import { configBody } from '../venues/venue-config.js'
import {
  assignTable, isServiceManager, listServicePeople, readServiceSchedule, saveServiceTeam, saveZoneWeek, serviceBusinessDate,
  setZoneCover, TEAM_NAME_MAX, zonesLedBy, type ServiceTeamInput,
} from './service-team.repository.js'
import type { ZoneTeams } from './zone-rotation.js'

export const serviceTeamRouter: Router = Router()

const invalid = (message: string) => new AppError(400, 'INVALID_SERVICE_TEAM', message)

function positive(value: unknown): number {
  const parsed = typeof value === 'string' && /^[1-9]\d*$/.test(value) ? Number(value) : value
  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed <= 0) throw invalid('Mã không hợp lệ.')
  return parsed
}
const positiveOrNull = (value: unknown): number | null => (value === null ? null : positive(value))

const TEAM_KEYS = ['name', 'leaderMembershipId', 'memberIds', 'sortOrder', 'isActive'] as const

function parseTeam(value: unknown): ServiceTeamInput {
  const body = configBody(value, TEAM_KEYS, () => invalid('Thông tin nhóm chưa đủ hoặc có trường lạ.'))
  const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ') : ''
  if (!name || name.length > TEAM_NAME_MAX) throw invalid(`Tên nhóm cần 1–${TEAM_NAME_MAX} ký tự.`)
  if (!Array.isArray(body.memberIds) || body.memberIds.length > 100) throw invalid('Danh sách người trong nhóm không hợp lệ.')
  const sortOrder = Number(body.sortOrder)
  if (!Number.isInteger(body.sortOrder) || sortOrder < 0 || sortOrder > 1000) throw invalid('Thứ tự nhóm không hợp lệ.')
  if (typeof body.isActive !== 'boolean') throw invalid('isActive phải là true hoặc false.')
  return {
    name, leaderMembershipId: positiveOrNull(body.leaderMembershipId),
    memberIds: body.memberIds.map(positive), sortOrder, isActive: body.isActive,
  }
}

function membershipBody(value: unknown): number | null {
  return positiveOrNull(configBody(value, ['membershipId'], () => invalid('Cần membershipId, hoặc null để bỏ.')).membershipId)
}

const manage = [requireAuthentication, requirePermission('service_team.manage')]
const change = [requireAuthentication, requireCsrfProtection, requirePermission('service_team.manage')]

async function sendSchedule(request: Request, response: Response): Promise<void> {
  const actor = requireAuthenticatedActor(request)
  if (request.method !== 'GET') void publishCommittedFloorChange(actor.organizationId, actor.venueId).catch(console.error)
  response.set('Cache-Control', 'private, no-store').json(await readServiceSchedule(actor))
}

serviceTeamRouter.get('/', ...manage, sendSchedule)

/** Khu mình đang giữ và danh sách người để phân bàn. Không giữ khu nào thì danh sách rỗng. */
serviceTeamRouter.get('/mine', requireAuthentication, requirePermission('order.read'), async (request, response) => {
  const actor = requireAuthenticatedActor(request)
  const zones = await zonesLedBy(actor, await serviceBusinessDate(actor))
  const isManager = await isServiceManager(actor)
  response.set('Cache-Control', 'private, no-store')
    .json({ zones, isManager, membershipId: actor.membershipId, people: zones.length || isManager ? await listServicePeople(actor) : [] })
})

serviceTeamRouter.post('/', ...change, async (request, response) => {
  await saveServiceTeam(requireAuthenticatedActor(request), null, parseTeam(request.body))
  await sendSchedule(request, response)
})

serviceTeamRouter.put('/weeks/:weekStart', ...change, async (request, response) => {
  const { teams } = configBody(request.body, ['teams'], () => invalid('Cần teams: mã khu và mã nhóm.'))
  if (typeof teams !== 'object' || teams === null || Array.isArray(teams)) throw invalid('Cần teams: mã khu và mã nhóm.')
  const parsed: ZoneTeams = Object.fromEntries(Object.entries(teams).map(([zone, id]) => [zone, positiveOrNull(id)]))
  await saveZoneWeek(requireAuthenticatedActor(request), validateCalendarDate(request.params.weekStart), parsed)
  await sendSchedule(request, response)
})

serviceTeamRouter.put('/covers/:businessDate/:zoneCode', ...change, async (request, response) => {
  await setZoneCover(requireAuthenticatedActor(request), validateCalendarDate(request.params.businessDate),
    String(request.params.zoneCode), membershipBody(request.body))
  await sendSchedule(request, response)
})

/** Quyền thật nằm ở `assignTable`: leader của khu có bàn đó, hoặc quản lý. */
serviceTeamRouter.put(
  '/tables/:tableId/assignee', requireAuthentication, requireCsrfProtection, requirePermission('order.read'),
  async (request, response) => {
    const actor = requireAuthenticatedActor(request)
    await assignTable(actor, { tableId: positive(request.params.tableId), membershipId: membershipBody(request.body) })
    void publishCommittedFloorChange(actor.organizationId, actor.venueId).catch(console.error)
    response.status(204).end()
  },
)

serviceTeamRouter.put('/:id', ...change, async (request, response) => {
  const { expectedVersion, ...team } = (request.body ?? {}) as Record<string, unknown>
  await saveServiceTeam(requireAuthenticatedActor(request), positive(request.params.id), parseTeam(team), positive(expectedVersion))
  await sendSchedule(request, response)
})
