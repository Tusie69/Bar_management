/** Đợt 4 · Phiên B: nhóm phục vụ, lịch xoay khu, leader của khu và công tắc "Leader duyệt đơn". */
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { readLeaderOrders } from '../src/modules/orders/leader-orders.settings.js'
import { readZoneLeaders, zonesLedBy } from '../src/modules/service-teams/service-team.repository.js'
import { weekStartOf } from '../src/modules/service-teams/zone-rotation.js'
import { addTable, errorCode, get, mysqlDescribe, ok, post, put, rows, today, type Session } from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture, resetFixture, seedFixtureAccount, signInAtPortal, tableId } from './support/integration-fixture.js'

const LAN = 9871
const MINH = 9872
const HOA = 9873

const shift = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

interface Schedule {
  enabled: boolean
  businessDate: string
  zones: { code: string; name: string }[]
  teams: { id: number; name: string; leaderMembershipId: number | null; memberIds: number[]; isActive: boolean; version: number }[]
  weeks: { weekStart: string; isManual: boolean; teams: Record<string, number | null> }[]
  covers: { businessDate: string; zoneCode: string; membershipId: number; displayName: string }[]
  leaders: { zoneCode: string; leader: { membershipId: number; displayName: string; isCover: boolean } | null }[]
  people: { membershipId: number; displayName: string }[]
}

mysqlDescribe('nhóm phục vụ và lịch xoay khu', () => {
  let owner: Session
  let lan: Session
  let minh: Session

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await seedFixtureAccount(LAN, 'dot4_lan', 'WAITER')
    await seedFixtureAccount(MINH, 'dot4_minh', 'WAITER')
    await seedFixtureAccount(HOA, 'dot4_hoa', 'WAITER')
    await databasePool.execute(
      "INSERT INTO zones (id, organization_id, venue_id, code, name) VALUES (9811, ?, ?, 'BAR', 'Quầy Bar'), (9812, ?, ?, 'B', 'Khu B')",
      [actor.organizationId, actor.venueId, actor.organizationId, actor.venueId],
    )
    owner = await signInAtPortal('integration_owner', 'admin')
    lan = await signInAtPortal('dot4_lan', 'waiter')
    minh = await signInAtPortal('dot4_minh', 'waiter')
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  const team = (name: string, leaderMembershipId: number | null, memberIds: number[] = []) =>
    ok<Schedule>(post(owner, '/service-teams', { name, leaderMembershipId, memberIds, sortOrder: 0, isActive: true }))
  const teamId = (schedule: Schedule, name: string) => schedule.teams.find((entry) => entry.name === name)!.id
  const week = weekStartOf(today())

  async function threeTeams() {
    await team('Nhóm 1', LAN)
    await team('Nhóm 2', MINH)
    const schedule = await team('Nhóm 3', HOA)
    return { one: teamId(schedule, 'Nhóm 1'), two: teamId(schedule, 'Nhóm 2'), three: teamId(schedule, 'Nhóm 3') }
  }

  it('chu kỳ khu lấy từ sơ đồ, quầy Bar đứng cuối; công tắc mặc định tắt', async () => {
    expect(await readLeaderOrders(actor)).toEqual({ enabled: false, zoneCycle: ['A', 'B', 'BAR'] })
  })

  it('tuần chưa lưu tính từ tuần đã lưu gần nhất; sửa tay một tuần làm gốc cho các tuần sau', async () => {
    const { one, two, three } = await threeTeams()
    let schedule = await ok<Schedule>(put(owner, `/service-teams/weeks/${week}`, { teams: { A: one, B: two, BAR: three } }))
    expect(schedule.weeks.map((entry) => [entry.weekStart, entry.isManual, entry.teams])).toEqual([
      [week, true, { A: one, B: two, BAR: three }],
      [shift(week, 7), false, { A: three, B: one, BAR: two }],
      [shift(week, 14), false, { A: two, B: three, BAR: one }],
      [shift(week, 21), false, { A: one, B: two, BAR: three }],
    ])

    schedule = await ok<Schedule>(put(owner, `/service-teams/weeks/${shift(week, 7)}`, { teams: { A: two, B: one, BAR: null } }))
    expect(schedule.weeks.map((entry) => entry.teams)).toEqual([
      { A: one, B: two, BAR: three },
      { A: two, B: one, BAR: null },
      { A: null, B: two, BAR: one },
      { A: one, B: null, BAR: two },
    ])
    expect((await readZoneLeaders(actor, shift(week, 6))).get('A')?.membershipId).toBe(LAN)
    expect((await readZoneLeaders(actor, shift(week, 7))).get('A')?.membershipId).toBe(MINH)
  })

  it('người được giao thay thắng leader của nhóm, chỉ trong đúng ngày đó', async () => {
    const { one, two } = await threeTeams()
    await ok(put(owner, `/service-teams/weeks/${week}`, { teams: { A: one, B: two, BAR: null } }))
    const schedule = await ok<Schedule>(put(owner, `/service-teams/covers/${today()}/A`, { membershipId: HOA }))
    expect(schedule.leaders).toEqual([
      { zoneCode: 'A', leader: { membershipId: HOA, displayName: 'dot4_hoa', isCover: true } },
      { zoneCode: 'B', leader: { membershipId: MINH, displayName: 'dot4_minh', isCover: false } },
      { zoneCode: 'BAR', leader: null },
    ])
    expect(await zonesLedBy({ ...actor, membershipId: HOA }, today())).toEqual(['A'])
    expect(await zonesLedBy({ ...actor, membershipId: LAN }, today())).toEqual([])
    // Tuần sau nhóm 1 sang B, không còn người thay.
    expect((await readZoneLeaders(actor, shift(week, 7))).get('B')).toMatchObject({ membershipId: LAN, isCover: false })

    await ok(put(owner, `/service-teams/covers/${today()}/A`, { membershipId: null }))
    expect(await zonesLedBy({ ...actor, membershipId: LAN }, today())).toEqual(['A'])
    expect(errorCode(await put(owner, `/service-teams/covers/${shift(today(), -1)}/A`, { membershipId: HOA }))).toBe('COVER_DATE_IN_PAST')
    expect(errorCode(await put(owner, `/service-teams/weeks/${shift(week, -7)}`, { teams: { A: one, B: two, BAR: null } }))).toBe('SERVICE_WEEK_IN_PAST')
  })

  it('leader bị khoá tài khoản hoặc nhóm đã ngưng thì khu không có leader', async () => {
    const { one, two } = await threeTeams()
    const schedule = await ok<Schedule>(put(owner, `/service-teams/weeks/${week}`, { teams: { A: one, B: two, BAR: null } }))
    await databasePool.execute("UPDATE users SET status = 'DISABLED' WHERE id = ?", [LAN])
    const second = schedule.teams.find((entry) => entry.id === two)!
    await ok(put(owner, `/service-teams/${two}`, {
      name: 'Nhóm 2', leaderMembershipId: MINH, memberIds: [], sortOrder: 0, isActive: false, expectedVersion: second.version,
    }))
    const leaders = await readZoneLeaders(actor, today())
    expect([leaders.get('A'), leaders.get('B')]).toEqual([null, null])
    expect(await zonesLedBy({ ...actor, membershipId: LAN }, today())).toEqual([])
  })

  it('leader nghỉ hẳn, bị khoá tài khoản: vẫn sửa được nhóm và đổi leader; người đã khoá tự rời nhóm', async () => {
    const created = (await team('Nhóm 1', LAN, [HOA])).teams[0]!
    await databasePool.execute("UPDATE users SET status = 'DISABLED' WHERE id = ?", [LAN])
    const save = (leaderMembershipId: number | null, expectedVersion: number, name = 'Nhóm 1') =>
      put(owner, `/service-teams/${created.id}`, { name, leaderMembershipId, memberIds: [LAN, HOA], sortOrder: 0, isActive: true, expectedVersion })
    const renamed = (await ok<Schedule>(save(LAN, created.version, 'Nhóm Một'))).teams[0]!
    expect(renamed).toMatchObject({ name: 'Nhóm Một', leaderMembershipId: LAN, memberIds: [LAN, HOA] })
    const saved = (await ok<Schedule>(save(HOA, renamed.version))).teams[0]!
    expect(saved).toMatchObject({ leaderMembershipId: HOA, memberIds: [HOA] })
    // Người đã khoá không được đưa vào lại.
    expect(errorCode(await save(LAN, saved.version))).toBe('SERVICE_PERSON_NOT_FOUND')
  })

  it('chỉ Phục vụ và Bartender còn quyền xem đơn mới giữ khu được, vì chỉ họ mở được màn Đơn chờ', async () => {
    await seedFixtureAccount(9875, 'dot4_letan', 'RECEPTIONIST')
    await seedFixtureAccount(9876, 'dot4_bar', 'BAR')
    const { one, two, three } = await threeTeams()
    const schedule = await ok<Schedule>(put(owner, `/service-teams/weeks/${week}`, { teams: { A: one, B: two, BAR: three } }))
    expect(schedule.people.map((person) => person.membershipId).sort()).toEqual([LAN, MINH, HOA, 9876])
    expect(errorCode(await put(owner, `/service-teams/covers/${today()}/A`, { membershipId: 9875 }))).toBe('SERVICE_PERSON_NOT_FOUND')

    await databasePool.execute(
      "UPDATE membership_roles SET role_id = (SELECT id FROM roles WHERE code = 'CASHIER') WHERE membership_id = ?", [LAN])
    await databasePool.execute(
      `INSERT INTO user_permission_overrides (organization_id, user_id, permission_id, is_enabled)
       SELECT ?, ?, id, 0 FROM permissions WHERE code = 'order.read'`, [actor.organizationId, MINH])
    const leaders = await readZoneLeaders(actor, today())
    expect([leaders.get('A'), leaders.get('B'), leaders.get('BAR')?.membershipId]).toEqual([null, null, HOA])
  })

  it('mỗi người một nhóm; leader luôn thuộc nhóm của mình; sửa bản cũ bị từ chối', async () => {
    const schedule = await team('Nhóm 1', LAN, [HOA])
    const first = schedule.teams[0]!
    expect(first).toMatchObject({ name: 'Nhóm 1', leaderMembershipId: LAN, memberIds: [LAN, HOA], isActive: true })
    const clash = await post(owner, '/service-teams', { name: 'Nhóm 2', leaderMembershipId: HOA, memberIds: [], sortOrder: 1, isActive: true })
    expect([clash.status, errorCode(clash)]).toEqual([409, 'MEMBER_IN_OTHER_TEAM'])
    const body = { name: 'Nhóm Một', leaderMembershipId: LAN, memberIds: [], sortOrder: 0, isActive: true, expectedVersion: first.version }
    const saved = await ok<Schedule>(put(owner, `/service-teams/${first.id}`, body))
    expect(saved.teams[0]).toMatchObject({ name: 'Nhóm Một', memberIds: [LAN] })
    expect(errorCode(await put(owner, `/service-teams/${first.id}`, body))).toBe('VERSION_CONFLICT')
    // Người của quán khác không vào nhóm được.
    await seedFixtureAccount(9874, 'dot4_xa', 'WAITER', 9802)
    expect(errorCode(await post(owner, '/service-teams', { name: 'Nhóm lạ', leaderMembershipId: 9874, memberIds: [], sortOrder: 1, isActive: true }))).toBe('SERVICE_PERSON_NOT_FOUND')
  })

  it('chỉ người có service_team.manage đọc và sửa nhóm, lịch, giao thay', async () => {
    for (const response of [
      await get(lan, '/service-teams'),
      await post(lan, '/service-teams', { name: 'X', leaderMembershipId: null, memberIds: [], sortOrder: 0, isActive: true }),
      await put(lan, `/service-teams/weeks/${week}`, { teams: { A: null, B: null, BAR: null } }),
      await put(lan, `/service-teams/covers/${today()}/A`, { membershipId: LAN }),
    ]) expect(response.status).toBe(403)
    const granted = await rows<{ role: string }>(
      `SELECT r.code AS role FROM role_permissions rp JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
       WHERE p.code = 'service_team.manage' ORDER BY r.code`)
    expect(granted.map((row) => row.role)).toEqual(['ADMIN', 'OWNER'])
  })

  it('leader của khu hoặc quản lý phân bàn cho phục vụ; người khác thì không', async () => {
    const { one, two } = await threeTeams()
    await ok(put(owner, `/service-teams/weeks/${week}`, { teams: { A: one, B: two, BAR: null } }))
    const assignee = () => rows<{ membership_id: number }>(
      'SELECT membership_id FROM service_table_assignments WHERE venue_id = ? AND business_date = ? AND table_id = ?', [actor.venueId, today(), tableId])

    const other = await put(minh, `/service-teams/tables/${tableId}/assignee`, { membershipId: HOA })
    expect([other.status, errorCode(other)]).toEqual([403, 'NOT_ZONE_LEADER'])
    expect((await put(lan, `/service-teams/tables/${tableId}/assignee`, { membershipId: HOA })).status).toBe(204)
    expect(Number((await assignee())[0]!.membership_id)).toBe(HOA)
    expect((await put(owner, `/service-teams/tables/${tableId}/assignee`, { membershipId: null })).status).toBe(204)
    expect(await assignee()).toEqual([])
    expect(errorCode(await put(owner, '/service-teams/tables/9802/assignee', { membershipId: HOA }))).toBe('TABLE_NOT_FOUND')

    const mine = await ok<{ zones: string[]; isManager: boolean; people: { membershipId: number }[] }>(get(lan, '/service-teams/mine'))
    expect(mine).toMatchObject({ zones: ['A'], isManager: false })
    expect(mine.people.map((person) => person.membershipId)).toEqual(expect.arrayContaining([LAN, MINH, HOA]))
    expect(await ok(get(minh, '/service-teams/mine'))).toMatchObject({ zones: ['B'], isManager: false, membershipId: MINH })
  })

  it('chỉ bật được khi mọi khu trong chu kỳ có leader; bật, tắt và sửa lịch đều vào nhật ký', async () => {
    await addTable(9803, 'A2')
    const { one, two, three } = await threeTeams()
    await ok(put(owner, `/service-teams/weeks/${week}`, { teams: { A: one, B: null, BAR: null } }))
    const refused = await put(owner, '/settings/leader-orders', { enabled: true })
    expect([refused.status, errorCode(refused)]).toEqual([409, 'LEADER_ZONES_INCOMPLETE'])
    expect((refused.body as { error: { message: string } }).error.message).toContain('Khu B, Quầy Bar')

    await ok(put(owner, `/service-teams/weeks/${week}`, { teams: { A: one, B: two, BAR: three } }))
    expect(await ok(put(owner, '/settings/leader-orders', { enabled: true }))).toMatchObject({ leaderOrders: { enabled: true } })
    expect((await readLeaderOrders(actor)).enabled).toBe(true)
    expect(await ok(get(lan, '/settings'))).toMatchObject({ leaderOrders: { enabled: true } })
    expect(await ok(put(owner, '/settings/leader-orders', { enabled: false }))).toMatchObject({ leaderOrders: { enabled: false } })
    expect((await put(lan, '/settings/leader-orders', { enabled: true })).status).toBe(403)

    const logs = await rows<{ types: string }>(
      "SELECT CAST(JSON_EXTRACT(changes, '$[*].type') AS CHAR) AS types FROM operation_log WHERE action = 'VENUE_SETTINGS_UPDATED' ORDER BY id")
    const types = logs.flatMap((row) => JSON.parse(row.types) as string[])
    expect(types.filter((type) => type === 'service_team')).toHaveLength(3)
    expect(types).toEqual(expect.arrayContaining(['service_zone_week', 'leader_orders']))
    expect(types.filter((type) => type === 'leader_orders')).toHaveLength(2)
  })
})
