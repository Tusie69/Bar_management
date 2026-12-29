/**
 * Nhóm phục vụ, lịch xoay khu, giao khu thay trong ngày và phân bàn (migration 0107).
 *
 * Ai là leader KHÔNG phải một vai trò: nó suy ra từ lịch khu của ngày kinh doanh. Người được giao thay thắng leader của
 * nhóm, và chỉ trong đúng ngày đó. Leader đã bị khoá tài khoản thì khu coi như chưa có leader; đơn vẫn nhận và nằm chờ.
 *
 * Mọi thay đổi đi qua `changeVenueConfig`: khoá `venues`, ghi nhật ký và tăng `change_seq` để các máy tự tải lại.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import { hasPermission } from '../../auth/auth.service.js'
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { applicationNow } from '../../time/application-clock.js'
import { getBusinessDate } from '../bookings/business-date.js'
import { changeVenueConfig, type ConfigChange, type QueryExecutor, type VenueScope } from '../venues/venue-config.js'
import { getVenueShift } from '../venues/venue-shift.js'
import { addWeeks, rotateZones, weekStartOf, weeksBetween, type ZoneTeams } from './zone-rotation.js'

export const SCHEDULE_WEEKS = 4
export const TEAM_NAME_MAX = 60
const NOBODY = 'chưa có'

export interface ZoneLeader {
  membershipId: number
  displayName: string
  isCover: boolean
}

export interface ServiceTeam {
  id: number
  name: string
  leaderMembershipId: number | null
  memberIds: number[]
  sortOrder: number
  isActive: boolean
  version: number
}

export interface ServiceTeamInput {
  name: string
  leaderMembershipId: number | null
  memberIds: number[]
  sortOrder: number
  isActive: boolean
}

export interface ServicePerson {
  membershipId: number
  displayName: string
}

/** Quản lý: Chủ quán, Admin có quyền sửa, và ai được cấp riêng `service_team.manage`. */
export const isServiceManager = (actor: AuthenticatedActor, executor: QueryExecutor = databasePool): Promise<boolean> =>
  hasPermission(actor, 'service_team.manage', executor)

export const serviceBusinessDate = async (scope: VenueScope, executor: QueryExecutor = databasePool): Promise<string> =>
  getBusinessDate(applicationNow(), await getVenueShift(scope, executor))

/** Các khu tham gia xoay, theo mã khu và quầy Bar đứng cuối (21GAM: A → B → C → BAR). Khu chờ và khu Social không tính. */
export async function readServiceZones(
  scope: VenueScope, executor: QueryExecutor = databasePool,
): Promise<{ code: string; name: string }[]> {
  const [rows] = await executor.execute<(RowDataPacket & { code: string; name: string })[]>(
    `SELECT z.code, z.name FROM zones AS z
     WHERE z.organization_id = ? AND z.venue_id = ? AND z.is_active = 1 AND z.is_waiting_area = 0
       AND (NOT EXISTS (SELECT 1 FROM dining_tables AS t WHERE t.venue_id = z.venue_id AND t.zone_id = z.id AND t.kind = 'SOCIAL')
         OR EXISTS (SELECT 1 FROM dining_tables AS t WHERE t.venue_id = z.venue_id AND t.zone_id = z.id AND t.kind <> 'SOCIAL'))
     ORDER BY z.code = 'BAR', z.code`,
    [scope.organizationId, scope.venueId],
  )
  return rows.map(({ code, name }) => ({ code, name }))
}

/**
 * Người giữ khu, vào nhóm hay lo bàn được: tài khoản chưa khoá, là Phục vụ hoặc Bartender tại quán này và chưa bị tắt quyền
 * xem đơn. Vai khác không mở được màn "Đơn chờ" (`PORTAL_CONFIG.waiter` ở web), giao khu cho họ thì đơn nằm im mà trang quản lý
 * vẫn báo đã có người giữ.
 */
const WORKS_HERE = `m.status = 'ACTIVE' AND u.status = 'ACTIVE' AND EXISTS (
  SELECT 1 FROM membership_roles AS mr JOIN roles AS r ON r.id = mr.role_id
  WHERE mr.organization_id = m.organization_id AND mr.membership_id = m.id AND mr.revoked_at IS NULL
    AND r.code IN ('WAITER', 'BAR') AND (mr.venue_id IS NULL OR mr.venue_id = ?))
  AND NOT EXISTS (
    SELECT 1 FROM user_permission_overrides AS o JOIN permissions AS p ON p.id = o.permission_id
    WHERE o.organization_id = m.organization_id AND o.user_id = m.user_id AND p.code = 'order.read' AND o.is_enabled = 0)`

async function readPeople(
  scope: VenueScope, executor: QueryExecutor, ids?: readonly number[],
): Promise<Map<number, ServicePerson>> {
  if (ids && !ids.length) return new Map()
  const [rows] = await executor.execute<(RowDataPacket & { id: number; display_name: string })[]>(
    `SELECT m.id, u.display_name FROM memberships AS m JOIN users AS u ON u.id = m.user_id
     WHERE m.organization_id = ? AND ${WORKS_HERE}${ids ? ` AND m.id IN (${ids.map(() => '?').join(', ')})` : ''}
     ORDER BY u.display_name, m.id`,
    [scope.organizationId, scope.venueId, ...(ids ?? [])],
  )
  return new Map(rows.map((row) => [Number(row.id), { membershipId: Number(row.id), displayName: row.display_name }]))
}

export async function listServicePeople(scope: VenueScope): Promise<ServicePerson[]> {
  return [...(await readPeople(scope, databasePool)).values()]
}

const dateOnly = (value: Date | string): string =>
  (value instanceof Date ? value.toISOString() : value).slice(0, 10)

interface ZoneWeek {
  weekStart: string
  /** Tuần này do quản lý lưu, không phải tính ra. */
  isManual: boolean
  teams: ZoneTeams
}

/** Lịch của một tuần: chính tuần đó nếu đã lưu, nếu không thì xoay từ tuần đã lưu gần nhất trước nó. */
async function readZoneWeek(
  scope: VenueScope, cycle: readonly string[], weekStart: string, executor: QueryExecutor,
): Promise<ZoneWeek> {
  const [rows] = await executor.execute<(RowDataPacket & { week_start: Date | string; zone_code: string; team_id: number | null })[]>(
    `SELECT week_start, zone_code, team_id FROM service_zone_weeks
     WHERE venue_id = ? AND week_start = (SELECT MAX(week_start) FROM service_zone_weeks WHERE venue_id = ? AND week_start <= ?)`,
    [scope.venueId, scope.venueId, weekStart],
  )
  const saved = rows[0] ? dateOnly(rows[0].week_start) : weekStart
  const teams = Object.fromEntries(rows.map((row) => [row.zone_code, row.team_id === null ? null : Number(row.team_id)]))
  return {
    weekStart,
    isManual: rows.length > 0 && saved === weekStart,
    teams: rotateZones(cycle, teams, weeksBetween(saved, weekStart)),
  }
}

/** Leader đang giữ từng khu trong một ngày kinh doanh; `null` là khu chưa có ai duyệt được. */
export async function readZoneLeaders(
  scope: VenueScope, businessDate: string, executor: QueryExecutor = databasePool,
): Promise<Map<string, ZoneLeader | null>> {
  const cycle = (await readServiceZones(scope, executor)).map((zone) => zone.code)
  const { teams } = await readZoneWeek(scope, cycle, weekStartOf(businessDate), executor)
  const [covers] = await executor.execute<(RowDataPacket & { zone_code: string; membership_id: number })[]>(
    'SELECT zone_code, membership_id FROM service_zone_covers WHERE venue_id = ? AND business_date = ?',
    [scope.venueId, businessDate],
  )
  const [leaders] = await executor.execute<(RowDataPacket & { id: number; leader_membership_id: number })[]>(
    'SELECT id, leader_membership_id FROM service_teams WHERE venue_id = ? AND is_active = 1 AND leader_membership_id IS NOT NULL',
    [scope.venueId],
  )
  const coverOf = new Map(covers.map((row) => [row.zone_code, Number(row.membership_id)]))
  const leaderOf = new Map(leaders.map((row) => [Number(row.id), Number(row.leader_membership_id)]))
  const people = await readPeople(scope, executor, [...new Set([...coverOf.values(), ...leaderOf.values()])])
  return new Map(cycle.map((zone) => {
    const cover = coverOf.get(zone)
    const team = teams[zone]
    const person = people.get(cover ?? (team == null ? 0 : leaderOf.get(team) ?? 0))
    return [zone, person ? { ...person, isCover: cover !== undefined } : null]
  }))
}

/** Các khu người này được duyệt đơn trong ngày. */
export async function zonesLedBy(
  actor: AuthenticatedActor, businessDate: string, executor: QueryExecutor = databasePool,
): Promise<string[]> {
  const leaders = await readZoneLeaders(actor, businessDate, executor)
  return [...leaders].filter(([, leader]) => leader?.membershipId === actor.membershipId).map(([zone]) => zone)
}

async function readTeams(scope: VenueScope, executor: QueryExecutor): Promise<ServiceTeam[]> {
  const [teams] = await executor.execute<(RowDataPacket & {
    id: number; name: string; leader_membership_id: number | null; sort_order: number; is_active: number; version: number
  })[]>(
    `SELECT id, name, leader_membership_id, sort_order, is_active, version FROM service_teams
     WHERE venue_id = ? ORDER BY is_active DESC, sort_order, id`,
    [scope.venueId],
  )
  const [members] = await executor.execute<(RowDataPacket & { team_id: number; membership_id: number })[]>(
    'SELECT team_id, membership_id FROM service_team_members WHERE venue_id = ? ORDER BY membership_id', [scope.venueId])
  return teams.map((team) => ({
    id: Number(team.id),
    name: team.name,
    leaderMembershipId: team.leader_membership_id === null ? null : Number(team.leader_membership_id),
    memberIds: members.filter((member) => Number(member.team_id) === Number(team.id)).map((member) => Number(member.membership_id)),
    sortOrder: team.sort_order,
    isActive: team.is_active === 1,
    version: team.version,
  }))
}

/** Toàn bộ trang "Nhóm và khu": nhóm, bốn tuần từ tuần này, người thay từ hôm nay, và leader đang giữ từng khu. */
export async function readServiceSchedule(scope: VenueScope) {
  const businessDate = await serviceBusinessDate(scope)
  const thisWeek = weekStartOf(businessDate)
  const zones = await readServiceZones(scope)
  const cycle = zones.map((zone) => zone.code)
  const weeks: ZoneWeek[] = []
  for (let index = 0; index < SCHEDULE_WEEKS; index += 1) {
    weeks.push(await readZoneWeek(scope, cycle, addWeeks(thisWeek, index), databasePool))
  }
  const [covers] = await databasePool.execute<(RowDataPacket & {
    business_date: Date | string; zone_code: string; membership_id: number; display_name: string
  })[]>(
    `SELECT c.business_date, c.zone_code, c.membership_id, u.display_name
     FROM service_zone_covers AS c JOIN memberships AS m ON m.id = c.membership_id JOIN users AS u ON u.id = m.user_id
     WHERE c.venue_id = ? AND c.business_date >= ? ORDER BY c.business_date, c.zone_code`,
    [scope.venueId, businessDate],
  )
  return {
    businessDate,
    zones,
    teams: await readTeams(scope, databasePool),
    weeks,
    covers: covers.map((row) => ({
      businessDate: dateOnly(row.business_date), zoneCode: row.zone_code,
      membershipId: Number(row.membership_id), displayName: row.display_name,
    })),
    leaders: [...await readZoneLeaders(scope, businessDate)].map(([zoneCode, leader]) => ({ zoneCode, leader })),
    people: await listServicePeople(scope),
  }
}

const personNotFound = () =>
  new AppError(404, 'SERVICE_PERSON_NOT_FOUND', 'Chỉ chọn được Phục vụ hoặc Bartender đang làm ở quán.')

async function requirePeople(
  actor: VenueScope, connection: PoolConnection, ids: readonly number[],
): Promise<Map<number, ServicePerson>> {
  const people = await readPeople(actor, connection, ids)
  if (ids.some((id) => !people.has(id))) {
    throw personNotFound()
  }
  return people
}

/**
 * Tạo nhóm (`id` là `null`) hoặc sửa nhóm. Leader luôn nằm trong nhóm của mình.
 *
 * Người đã ở trong nhóm mà nay bị khoá hoặc đổi vai thì tự rời nhóm ở lần lưu này, trừ khi vẫn đang là leader. Bắt lỗi ở đây
 * thì quản lý không đổi được leader đúng lúc leader cũ nghỉ.
 */
export async function saveServiceTeam(
  actor: AuthenticatedActor, id: number | null, input: ServiceTeamInput, expectedVersion?: number,
): Promise<void> {
  const wantedIds = [...new Set([...(input.leaderMembershipId === null ? [] : [input.leaderMembershipId]), ...input.memberIds])]
  await changeVenueConfig(actor, async (connection) => {
    const teams = await readTeams(actor, connection)
    const before = id === null ? null : teams.find((team) => team.id === id)
    if (before === undefined) throw new AppError(404, 'SERVICE_TEAM_NOT_FOUND', 'Không tìm thấy nhóm.')
    if (before && before.version !== expectedVersion) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Nhóm vừa được sửa trên máy khác. Vui lòng tải lại.')
    }
    const known = new Set(before?.memberIds ?? [])
    const people = await requirePeople(actor, connection, wantedIds.filter((member) => !known.has(member)))
    for (const [member, person] of await readPeople(actor, connection, wantedIds.filter((entry) => known.has(entry)))) people.set(member, person)
    if (input.leaderMembershipId !== null && !people.has(input.leaderMembershipId)
      && input.leaderMembershipId !== before?.leaderMembershipId) throw personNotFound()
    const memberIds = wantedIds.filter((member) => people.has(member) || member === input.leaderMembershipId)
    for (const other of teams) {
      const clash = other.id === id ? undefined : memberIds.find((member) => other.memberIds.includes(member))
      if (clash !== undefined) {
        throw new AppError(409, 'MEMBER_IN_OTHER_TEAM', `${people.get(clash)?.displayName ?? 'Người này'} đang ở ${other.name}.`)
      }
    }
    let teamId = id
    if (teamId === null) {
      const [created] = await connection.execute<ResultSetHeader>(
        `INSERT INTO service_teams (organization_id, venue_id, name, leader_membership_id, sort_order, is_active)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [actor.organizationId, actor.venueId, input.name, input.leaderMembershipId, input.sortOrder, input.isActive ? 1 : 0],
      )
      teamId = created.insertId
    } else {
      await connection.execute(
        `UPDATE service_teams SET name = ?, leader_membership_id = ?, sort_order = ?, is_active = ?,
           updated_at = UTC_TIMESTAMP(3), version = version + 1
         WHERE venue_id = ? AND id = ?`,
        [input.name, input.leaderMembershipId, input.sortOrder, input.isActive ? 1 : 0, actor.venueId, teamId],
      )
      await connection.execute('DELETE FROM service_team_members WHERE venue_id = ? AND team_id = ?', [actor.venueId, teamId])
    }
    for (const member of memberIds) {
      await connection.execute(
        'INSERT INTO service_team_members (venue_id, membership_id, organization_id, team_id) VALUES (?, ?, ?, ?)',
        [actor.venueId, member, actor.organizationId, teamId],
      )
    }
    const leader = input.leaderMembershipId === null ? NOBODY : people.get(input.leaderMembershipId)?.displayName ?? 'giữ nguyên'
    return [{
      type: 'service_team', key: String(teamId), before, value: { ...input, memberIds },
      setting: `${input.name}${input.isActive ? '' : ' (ngưng)'}: leader ${leader}, ${memberIds.length} người`,
    }]
  })
}

/** Sửa lịch một tuần. Lưu đủ mọi khu, vì tuần này thành gốc để xoay cho các tuần sau. */
export async function saveZoneWeek(actor: AuthenticatedActor, weekStart: string, teams: ZoneTeams): Promise<void> {
  const thisWeek = weekStartOf(await serviceBusinessDate(actor))
  if (weekStartOf(weekStart) !== weekStart) throw new AppError(400, 'INVALID_SERVICE_WEEK', 'Tuần phải bắt đầu từ thứ Hai.')
  if (weekStart < thisWeek) throw new AppError(409, 'SERVICE_WEEK_IN_PAST', 'Không sửa được lịch của tuần đã qua.')
  await changeVenueConfig(actor, async (connection) => {
    const zones = await readServiceZones(actor, connection)
    const cycle = zones.map((zone) => zone.code)
    if (Object.keys(teams).length !== cycle.length || cycle.some((zone) => !(zone in teams))) {
      throw new AppError(400, 'INVALID_SERVICE_WEEK', 'Lịch tuần phải có đủ các khu của quán.')
    }
    const names = new Map((await readTeams(actor, connection)).map((team) => [team.id, team.name]))
    const nameOf = (id: number | null) => (id === null ? NOBODY : names.get(id) ?? NOBODY)
    if (Object.values(teams).some((id) => id !== null && !names.has(id))) {
      throw new AppError(404, 'SERVICE_TEAM_NOT_FOUND', 'Không tìm thấy nhóm.')
    }
    const before = await readZoneWeek(actor, cycle, weekStart, connection)
    const changed = cycle.filter((zone) => before.teams[zone] !== teams[zone])
    if (!changed.length && before.isManual) return []
    for (const zone of cycle) {
      const moved = changed.includes(zone) ? 1 : 0
      await connection.execute(
        `INSERT INTO service_zone_weeks (venue_id, week_start, zone_code, organization_id, team_id, is_manual, updated_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE team_id = VALUES(team_id), is_manual = GREATEST(is_manual, VALUES(is_manual)),
           updated_by_user_id = VALUES(updated_by_user_id), updated_at = UTC_TIMESTAMP(3)`,
        [actor.venueId, weekStart, zone, actor.organizationId, teams[zone] ?? null, moved, actor.userId],
      )
    }
    const detail = zones.filter((zone) => changed.includes(zone.code))
      .map((zone) => `${zone.name} ${nameOf(before.teams[zone.code] ?? null)} → ${nameOf(teams[zone.code] ?? null)}`)
    return [{
      type: 'service_zone_week', key: weekStart, before: before.teams, value: teams,
      setting: `Lịch khu tuần ${weekStart}: ${detail.join('; ') || 'giữ nguyên'}`,
    }]
  })
}

/** Giao một khu cho người khác trong một ngày; `null` để trả khu về leader của nhóm. */
export async function setZoneCover(
  actor: AuthenticatedActor, businessDate: string, zoneCode: string, membershipId: number | null,
): Promise<void> {
  if (businessDate < await serviceBusinessDate(actor)) {
    throw new AppError(409, 'COVER_DATE_IN_PAST', 'Không giao khu cho ngày đã qua.')
  }
  await changeVenueConfig(actor, async (connection) => {
    const zone = (await readServiceZones(actor, connection)).find((entry) => entry.code === zoneCode)
    if (!zone) throw new AppError(404, 'SERVICE_ZONE_NOT_FOUND', 'Không tìm thấy khu.')
    const before = (await readZoneLeaders(actor, businessDate, connection)).get(zoneCode) ?? null
    if (membershipId === null) {
      await connection.execute(
        'DELETE FROM service_zone_covers WHERE venue_id = ? AND business_date = ? AND zone_code = ?',
        [actor.venueId, businessDate, zoneCode],
      )
    } else {
      await requirePeople(actor, connection, [membershipId])
      await connection.execute(
        `INSERT INTO service_zone_covers (venue_id, business_date, zone_code, organization_id, membership_id, updated_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE membership_id = VALUES(membership_id), updated_by_user_id = VALUES(updated_by_user_id),
           updated_at = UTC_TIMESTAMP(3)`,
        [actor.venueId, businessDate, zoneCode, actor.organizationId, membershipId, actor.userId],
      )
    }
    const after = (await readZoneLeaders(actor, businessDate, connection)).get(zoneCode) ?? null
    if (before?.membershipId === after?.membershipId && before?.isCover === after?.isCover) return []
    return [{
      type: 'service_zone_cover', key: `${businessDate}:${zoneCode}`, before, value: after,
      setting: `${zone.name} ngày ${businessDate}: ${before?.displayName ?? NOBODY} → ${after?.displayName ?? NOBODY}`,
    }]
  })
}

/** Phân một bàn cho phục vụ trong ngày của ca. Leader của khu có bàn đó, hoặc quản lý. */
export async function assignTable(
  actor: AuthenticatedActor, input: { tableId: number; membershipId: number | null },
): Promise<void> {
  const businessDate = await serviceBusinessDate(actor)
  const isManager = await isServiceManager(actor)
  await changeVenueConfig(actor, async (connection): Promise<ConfigChange[]> => {
    const [tables] = await connection.execute<(RowDataPacket & { code: string; zone_code: string })[]>(
      `SELECT t.code, z.code AS zone_code FROM dining_tables AS t JOIN zones AS z ON z.venue_id = t.venue_id AND z.id = t.zone_id
       WHERE t.organization_id = ? AND t.venue_id = ? AND t.id = ?`,
      [actor.organizationId, actor.venueId, input.tableId],
    )
    const table = tables[0]
    if (!table) throw new AppError(404, 'TABLE_NOT_FOUND', 'Không tìm thấy bàn.')
    if (!isManager && !(await zonesLedBy(actor, businessDate, connection)).includes(table.zone_code)) {
      throw new AppError(403, 'NOT_ZONE_LEADER', 'Chỉ leader của khu hoặc quản lý mới phân được bàn này.')
    }
    const before = (await readTableAssignees(actor, businessDate, connection)).get(input.tableId) ?? null
    if ((before?.membershipId ?? null) === input.membershipId) return []
    const person = input.membershipId === null
      ? null
      : (await requirePeople(actor, connection, [input.membershipId])).get(input.membershipId)!
    if (person) {
      await connection.execute(
        `INSERT INTO service_table_assignments (venue_id, business_date, table_id, organization_id, membership_id, updated_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE membership_id = VALUES(membership_id), updated_by_user_id = VALUES(updated_by_user_id),
           updated_at = UTC_TIMESTAMP(3)`,
        [actor.venueId, businessDate, input.tableId, actor.organizationId, person.membershipId, actor.userId],
      )
    } else {
      await connection.execute(
        'DELETE FROM service_table_assignments WHERE venue_id = ? AND business_date = ? AND table_id = ?',
        [actor.venueId, businessDate, input.tableId],
      )
    }
    return [{
      type: 'service_table_assignment', key: `${businessDate}:${table.code}`, before, value: person,
      setting: `Bàn ${table.code} giao cho: ${before?.displayName ?? NOBODY} → ${person?.displayName ?? NOBODY}`,
    }]
  })
}

/** Bàn nào đang giao cho ai trong ngày. */
export async function readTableAssignees(
  scope: VenueScope, businessDate: string, executor: QueryExecutor = databasePool,
): Promise<Map<number, ServicePerson>> {
  const [rows] = await executor.execute<(RowDataPacket & { table_id: number; membership_id: number; display_name: string })[]>(
    `SELECT a.table_id, a.membership_id, u.display_name FROM service_table_assignments AS a
     JOIN memberships AS m ON m.id = a.membership_id JOIN users AS u ON u.id = m.user_id
     WHERE a.venue_id = ? AND a.business_date = ?`,
    [scope.venueId, businessDate],
  )
  return new Map(rows.map((row) =>
    [Number(row.table_id), { membershipId: Number(row.membership_id), displayName: row.display_name }]))
}
