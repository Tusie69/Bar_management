/**
 * Module Phục vụ 1 — phân quyền và dữ liệu của vai WAITER, qua HTTP thật và
 * database thật.
 *
 * Mỗi khẳng định ở đây đi qua Express + MySQL. Không mock permission: một test
 * mock chỉ xác nhận đúng cái bảng mà chính nó khai, chứ không xác nhận backend
 * chặn được ai. Cần `RUN_MYSQL_INTEGRATION=1` và
 * `DB_NAME=gam21_platform_it_test`; thiếu thì cả file skip — và một file skip
 * KHÔNG phải là bằng chứng phân quyền đã đúng.
 *
 * Migration 0032 và 0070 phải được áp dụng trên database test, nếu không nhóm
 * "đổi / ghép / tách" và "cụm bàn trống" sẽ đỏ với 403.
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'
import request, { type Agent, type Response } from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { app } from '../src/app.js'
import { hashPassword } from '../src/auth/password.js'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import {
  assignBookingTables,
  createAndAssignBooking,
  createBooking,
  createWalkIn,
  mergeBookingTables,
} from '../src/modules/bookings/booking.repository.js'
import { getBusinessDate } from '../src/modules/bookings/business-date.js'
import { createLayoutGroup } from '../src/modules/tables/table-layout-group.repository.js'
import { WAITER_FORBIDDEN_KEYS } from '../src/modules/tables/waiter-floor-projection.js'
import { closeVisit, mergeVisitTables } from '../src/modules/visits/visit.repository.js'
import { getVenueShift } from '../src/modules/venues/venue-shift.js'
import { createWaitlistEntry } from '../src/modules/waitlist/waitlist.repository.js'
import { applicationNow } from '../src/time/application-clock.js'
import {
  actor,
  businessDate,
  clearFixture,
  initializeFixture,
  login,
  resetFixture,
  tableId,
} from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const password = 'Waiter-Module1-Password-01'
const waiterUserId = 9871
const cashierUserId = 9872
const bartenderUserId = 9876
const tableTwoId = 9873
const tableThreeId = 9874
const tableFourId = 9875

const GUEST_NAME = 'Chị Hồng Nhung'
const GUEST_PHONE = '0912345789'

interface SignedIn {
  agent: Agent
  csrfToken: string
  permissions: string[]
}

async function seedAccount(id: number, username: string, role: string): Promise<void> {
  const passwordHash = await hashPassword(password)
  await databasePool.execute(
    'INSERT INTO users (id, username, display_name, password_hash) VALUES (?, ?, ?, ?)',
    [id, username, username, passwordHash],
  )
  await databasePool.execute(
    'INSERT INTO memberships (id, organization_id, user_id) VALUES (?, ?, ?)',
    [id, actor.organizationId, id],
  )
  await databasePool.execute(
    `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id)
     SELECT ?, ?, id, ? FROM roles WHERE code = ?`,
    [actor.organizationId, id, actor.venueId, role],
  )
}

/** Thêm bàn cho các tình huống đổi / ghép / tách. Fixture chỉ có một bàn A1. */
async function addTables(): Promise<void> {
  await databasePool.execute(
    `INSERT INTO dining_tables
      (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
     VALUES
      (?, ?, ?, ?, 'W2', 'W2', 'TABLE', 4, 20, 60),
      (?, ?, ?, ?, 'W3', 'W3', 'TABLE', 4, 30, 60),
      (?, ?, ?, ?, 'W4', 'W4', 'TABLE', 4, 40, 60)`,
    [
      tableTwoId, actor.organizationId, actor.venueId, tableId,
      tableThreeId, actor.organizationId, actor.venueId, tableId,
      tableFourId, actor.organizationId, actor.venueId, tableId,
    ],
  )
}

async function signIn(username: string, portal: string): Promise<SignedIn> {
  const agent = request.agent(app)
  const response = await agent.post('/api/v1/auth/login').set('Origin', env.webOrigin)
    .send({ username, password, portal })
  expect(response.status, `${username} phải đăng nhập được tại /${portal}`).toBe(200)
  const body = response.body as { csrfToken: string; permissions: string[] }
  return { agent, csrfToken: body.csrfToken, permissions: body.permissions }
}

function post(session: Pick<SignedIn, 'agent' | 'csrfToken'>, path: string, body: Record<string, unknown> = {}) {
  return session.agent.post(path).set('Origin', env.webOrigin)
    .set('X-CSRF-Token', session.csrfToken).send(body)
}

/** Một Phiên đang mở với tên và số điện thoại thật, để dò rò rỉ. */
async function seatedVisit(tableIds: number[] = [tableId]): Promise<{ visitId: number }> {
  const walkIn = await createWalkIn(actor, {
    guestName: GUEST_NAME,
    phoneNumber: GUEST_PHONE,
    partySize: 2,
    businessDate,
    tableIds,
  })
  return { visitId: walkIn.visitId }
}

async function mergedCluster(tableIds: number[]): Promise<{ visitId: number; groupId: number }> {
  const { visitId } = await seatedVisit([tableIds[0]!])
  const merged = await mergeVisitTables({ ...actor }, {
    visitId, expectedVersion: 1, tableIds,
  })
  return { visitId, groupId: merged.group.id }
}

async function visitVersion(visitId: number): Promise<number> {
  const [rows] = await databasePool.execute<(RowDataPacket & { version: number })[]>(
    'SELECT version FROM visits WHERE id = ?',
    [visitId],
  )
  return Number(rows[0]!.version)
}

async function auditRows(action: string, userId: number): Promise<number> {
  const [rows] = await databasePool.execute<(RowDataPacket & { total: number })[]>(
    'SELECT COUNT(*) AS total FROM operation_log WHERE action = ? AND actor_user_id = ?',
    [action, userId],
  )
  return Number(rows[0]!.total)
}

function allKeys(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) allKeys(item, found)
    return found
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      found.add(key)
      allKeys(nested, found)
    }
  }
  return found
}

mysqlDescribe('Module Phục vụ 1 — WAITER', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await addTables()
    await seedAccount(waiterUserId, 'module1_phucvu', 'WAITER')
    await seedAccount(cashierUserId, 'module1_thungan', 'CASHIER')
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  describe('1. Đăng nhập và bộ quyền', () => {
    it('đăng nhập được ở cổng waiter và nhận đúng quyền phục vụ cùng READY notification', async () => {
      const waiter = await signIn('module1_phucvu', 'waiter')
      expect([...waiter.permissions].sort()).toEqual([
        'operation.undo',
        'order.cancel.request', 'order.create', 'order.line.adjust', 'order.read',
        'preparation.ready.acknowledge', 'preparation.ready.read',
        'table.group.service',
        'visit.combine', 'visit.move', 'visit.split',
      ])
    })

    it('không có quyền nào về khách hàng, kể cả ba số cuối', async () => {
      const waiter = await signIn('module1_phucvu', 'waiter')
      for (const forbidden of ['customer.view_masked', 'customer.phone.reveal', 'booking.phone.call',
        'booking.phone.reveal', 'payment.collect', 'visit.end', 'visit.mark_paid', 'visit.checkin',
        'visit.walkin', 'table.group.manage', 'table.assign', 'reservation.create', 'waitlist.create',
        'report.read', 'audit.read', 'venue.configure', 'user.read']) {
        expect(waiter.permissions, `Phục vụ KHÔNG được có ${forbidden}`).not.toContain(forbidden)
      }
    })

    it('không đăng nhập được ở cổng của vai khác', async () => {
      for (const portal of ['admin', 'receptionist', 'cashier', 'customer-care']) {
        const response = await request(app).post('/api/v1/auth/login').set('Origin', env.webOrigin)
          .send({ username: 'module1_phucvu', password, portal })
        expect(response.status, `cổng ${portal} phải từ chối Phục vụ`).toBe(403)
      }
    })
  })

  describe('2. Projection sơ đồ không rò rỉ dữ liệu khách', () => {
    it('đọc được sơ đồ ca hiện tại ở endpoint riêng của mình', async () => {
      await seatedVisit()
      const waiter = await signIn('module1_phucvu', 'waiter')
      const response = await waiter.agent.get(`/api/v1/tables/service?date=${businessDate}`)
      expect(response.status).toBe(200)
      const body = response.body as { businessDate: string; tables: { tableCode: string }[] }
      expect(body.businessDate).toBe(businessDate)
      expect(body.tables.map((table) => table.tableCode)).toContain('A1')
    })

    it('payload không chứa tên, số điện thoại hay khoá nhận dạng khách nào', async () => {
      await seatedVisit()
      const waiter = await signIn('module1_phucvu', 'waiter')
      const response = await waiter.agent.get(`/api/v1/tables/service?date=${businessDate}`)
      const serialized = JSON.stringify(response.body)
      expect(serialized).not.toContain(GUEST_NAME)
      expect(serialized).not.toContain('Hồng')
      expect(serialized).not.toContain('789')
      expect(serialized).not.toContain('WALK_IN')
      const keys = [...allKeys(response.body)]
      for (const forbidden of WAITER_FORBIDDEN_KEYS) {
        expect(keys, `khoá bị cấm: ${forbidden}`).not.toContain(forbidden)
      }
    })

    it('vẫn mang đủ thông tin vận hành: Phiên, số khách, giờ mở, trạng thái', async () => {
      const { visitId } = await seatedVisit()
      const waiter = await signIn('module1_phucvu', 'waiter')
      const response = await waiter.agent.get(`/api/v1/tables/service?date=${businessDate}`)
      const body = response.body as {
        tables: { tableId: number; displayState: string; claim: { visitId: number; partySize: number; startsAt: string; paid: boolean; version: number } | null }[]
      }
      const seated = body.tables.find((table) => table.tableId === tableId)
      expect(seated?.displayState).toBe('IN_USE')
      expect(seated?.claim).toMatchObject({ visitId, partySize: 2, paid: false })
      expect(typeof seated?.claim?.startsAt).toBe('string')
      expect(seated?.claim?.version).toBeGreaterThan(0)
    })

    it('chỉ thấy bàn của venue mình, không thấy bàn venue khác', async () => {
      const waiter = await signIn('module1_phucvu', 'waiter')
      const response = await waiter.agent.get(`/api/v1/tables/service?date=${businessDate}`)
      expect(JSON.stringify(response.body)).not.toContain('ZZ9')
    })

    it('bàn ghép: mọi ô bàn của cụm trỏ về một visitId chung', async () => {
      const { visitId } = await mergedCluster([tableId, tableTwoId])
      const waiter = await signIn('module1_phucvu', 'waiter')
      const response = await waiter.agent.get(`/api/v1/tables/service?date=${businessDate}`)
      const body = response.body as { tables: { tableId: number; claim: { visitId: number } | null }[] }
      const members = body.tables.filter((table) => table.tableId === tableId || table.tableId === tableTwoId)
      expect(members).toHaveLength(2)
      expect(new Set(members.map((table) => table.claim?.visitId))).toEqual(new Set([visitId]))
    })

    it('KHÔNG gọi được projection đầy đủ của Lễ tân, dù biết URL', async () => {
      await seatedVisit()
      const waiter = await signIn('module1_phucvu', 'waiter')
      const response = await waiter.agent.get(`/api/v1/tables?date=${businessDate}`)
      expect(response.status).toBe(403)
      expect(JSON.stringify(response.body)).not.toContain(GUEST_NAME)
    })

    it('đọc được danh mục bàn, vì danh mục không có dữ liệu khách', async () => {
      const waiter = await signIn('module1_phucvu', 'waiter')
      const response = await waiter.agent.get('/api/v1/tables/catalog')
      expect(response.status).toBe(200)
      expect(JSON.stringify(response.body)).not.toContain(GUEST_NAME)
    })

    it('payload của Lễ tân KHÔNG đổi: vẫn có tên khách như trước', async () => {
      await seatedVisit()
      const reception = await signIn('integration_reception', 'receptionist')
        .catch(() => null)
      // Fixture dùng mật khẩu riêng cho integration_reception, nên nếu không
      // đăng nhập được thì dùng Thu ngân — vai cũng có customer.view_masked.
      const viewer = reception ?? await signIn('module1_thungan', 'cashier')
      const response = await viewer.agent.get(`/api/v1/tables?date=${businessDate}`)
      expect(response.status).toBe(200)
      expect(JSON.stringify(response.body)).toContain(GUEST_NAME)
    })
  })

  describe('3. Không chạm được booking, waitlist, thanh toán, quản trị', () => {
    it.each([
      ['GET', `/api/v1/bookings?date=${businessDate}`],
      ['GET', `/api/v1/waitlist?date=${businessDate}`],
      ['GET', '/api/v1/accounts'],
      ['GET', '/api/v1/operations/audit'],
      ['GET', `/api/v1/visits/turns?from=${businessDate}&to=${businessDate}`],
    ])('%s %s bị chặn 403', async (_method, path) => {
      const waiter = await signIn('module1_phucvu', 'waiter')
      const response = await waiter.agent.get(path)
      expect(response.status).toBe(403)
    })

    it('không tạo được booking, không mở được Walk-in, không nhả được bàn', async () => {
      const { visitId } = await seatedVisit()
      const waiter = await signIn('module1_phucvu', 'waiter')
      const booking = await post(waiter, '/api/v1/bookings', {
        partySize: 2, expectedAt: `${businessDate}T21:00:00+07:00`, businessDate, sourceCode: 'HOTLINE',
      })
      expect(booking.status).toBe(403)
      const walkIn = await post(waiter, '/api/v1/bookings/walk-ins', {
        partySize: 2, businessDate, tableIds: [tableTwoId],
      })
      expect(walkIn.status).toBe(403)
      const close = await post(waiter, `/api/v1/visits/${visitId}/close`, {
        version: 1, mode: 'MANUAL', reason: 'GUEST_LEFT',
      })
      expect(close.status).toBe(403)
      const waitlist = await post(waiter, '/api/v1/waitlist', {
        guestName: 'X', partySize: 2, businessDate, kind: 'WALK_IN', channel: 'WALK_IN',
      })
      expect(waitlist.status).toBe(403)
    })
  })

  describe('4. Đổi / ghép / tách chỉ trên Phiên đang có khách', () => {
    it('đổi bàn cho Phiên đang mở: cùng Phiên, không sinh Phiên mới, có audit log', async () => {
      const { visitId } = await seatedVisit()
      const waiter = await signIn('module1_phucvu', 'waiter')
      const before = await auditRows('VISIT_TABLES_MOVED', waiterUserId)

      const response = await post(waiter, `/api/v1/visits/${visitId}/move`, {
        version: await visitVersion(visitId), tableIds: [tableTwoId],
      })
      expect(response.status).toBe(200)
      const body = response.body as { visit: { id: number; tables: { code: string }[] } }
      expect(body.visit.id).toBe(visitId)
      expect(body.visit.tables.map((table) => table.code)).toEqual(['W2'])
      expect(await auditRows('VISIT_TABLES_MOVED', waiterUserId)).toBe(before + 1)
    })

    it('ghép Phiên đang mở với một bàn khác, có audit log', async () => {
      const { visitId } = await seatedVisit()
      const waiter = await signIn('module1_phucvu', 'waiter')
      const before = await auditRows('VISIT_TABLES_MERGED', waiterUserId)

      const response = await post(waiter, `/api/v1/visits/${visitId}/merge`, {
        version: await visitVersion(visitId), tableIds: [tableId, tableTwoId],
      })
      expect(response.status).toBe(200)
      expect(await auditRows('VISIT_TABLES_MERGED', waiterUserId)).toBe(before + 1)
    })

    it('tách cụm bàn ĐANG CÓ KHÁCH, có audit log', async () => {
      const { groupId } = await mergedCluster([tableId, tableTwoId])
      const waiter = await signIn('module1_phucvu', 'waiter')
      const before = await auditRows('TABLES_SPLIT', waiterUserId)

      const response = await post(waiter, `/api/v1/tables/groups/${groupId}/split`, {
        keepTableIds: [tableId],
      })
      expect(response.status).toBe(200)
      const body = response.body as { keptTableIds: number[]; releasedTableIds: number[] }
      expect(body.keptTableIds).toEqual([tableId])
      expect(body.releasedTableIds).toEqual([tableTwoId])
      expect(await auditRows('TABLES_SPLIT', waiterUserId)).toBe(before + 1)
    })

    it('không tách nhầm bàn vừa được máy khác ghép thêm vào cùng cụm', async () => {
      const { visitId, groupId } = await mergedCluster([tableId, tableTwoId])
      const waiter = await signIn('module1_phucvu', 'waiter')
      const merged = await mergeVisitTables({ ...actor }, {
        visitId, expectedVersion: await visitVersion(visitId), tableIds: [tableId, tableTwoId, tableThreeId],
      })
      expect(merged.group.id).toBe(groupId)
      const before = await auditRows('TABLES_SPLIT', waiterUserId)
      const version = await visitVersion(visitId)
      const split = (expectedTableIds: number[]) => post(waiter, `/api/v1/tables/groups/${groupId}/split`, {
        keepTableIds: [tableId], owner: { kind: 'VISIT', id: visitId }, expectedTableIds,
      })
      const stale = await split([tableId, tableTwoId])
      expect(stale.status).toBe(409)
      expect(stale.body).toMatchObject({ error: { code: 'GROUP_STATE_CHANGED' } })
      expect(await visitVersion(visitId)).toBe(version)
      expect(await auditRows('TABLES_SPLIT', waiterUserId)).toBe(before)
      const fresh = await split([tableThreeId, tableId, tableTwoId])
      expect(fresh.status).toBe(200)
      expect(fresh.body).toMatchObject({ keptTableIds: [tableId], releasedTableIds: [tableTwoId, tableThreeId] })
    })

    it('/split không rã được cụm bàn trống: việc đó chỉ đi qua route cụm bàn', async () => {
      const cluster = await createLayoutGroup({ ...actor }, { tableIds: [tableThreeId, tableFourId] })
      const waiter = await signIn('module1_phucvu', 'waiter')

      // Quyết định 21/12: Phục vụ tách được cụm trống của hôm nay, nhưng chỉ qua
      // bốn route cụm, nơi máy chủ kiểm ngày và bàn đã đặt. `ALL_TO_SINGLE` của
      // /split vẫn đòi `table.group.manage`.
      const dissolve = await post(waiter, `/api/v1/tables/groups/${cluster.group.groupId}/split`, {
        mode: 'ALL_TO_SINGLE', version: cluster.group.version,
      })
      expect(dissolve.status).toBe(403)
      expect((dissolve.body as { error: { code: string } }).error.code).toBe('PERMISSION_DENIED')

      // Nhánh keepTableIds trên một cụm chưa có claim nào vốn đã không hợp lệ
      // với MỌI vai (không có allocation nào để nhả). Điều cần chứng minh là
      // Phục vụ không thay đổi được mặt bằng, nên chỉ cần: không phải 200.
      const kept = await post(waiter, `/api/v1/tables/groups/${cluster.group.groupId}/split`, {
        keepTableIds: [tableThreeId],
      })
      expect(kept.status).not.toBe(200)
    })

    it('KHÔNG tách được cụm đang giữ cho booking chưa tới', async () => {
      const booking = await createBooking({ ...actor }, {
        guestName: GUEST_NAME,
        partySize: 4,
        expectedAt: `${businessDate}T21:00:00+07:00`,
        businessDate,
        sourceCode: 'HOTLINE',
      })
      const assigned = await assignBookingTables({ ...actor }, booking.id, booking.version, [tableThreeId])
      const merged = await mergeBookingTables({ ...actor }, assigned.id, assigned.version, [tableThreeId, tableFourId])
      const waiter = await signIn('module1_phucvu', 'waiter')

      const response = await post(waiter, `/api/v1/tables/groups/${merged.group.id}/split`, {
        keepTableIds: [tableThreeId],
      })
      expect(response.status).toBe(403)
      expect((response.body as { error: { code: string } }).error.code).toBe('SPLIT_REQUIRES_SEATED_VISIT')
    })

    it('Phiên đã đóng thì không đổi được bàn nữa', async () => {
      const { visitId } = await seatedVisit()
      await closeVisit({ ...actor }, {
        visitId,
        expectedVersion: await visitVersion(visitId),
        mode: 'MANUAL',
        reason: 'GUEST_LEFT',
      })
      const waiter = await signIn('module1_phucvu', 'waiter')
      const response = await post(waiter, `/api/v1/visits/${visitId}/move`, {
        version: await visitVersion(visitId), tableIds: [tableTwoId],
      })
      expect(response.status).toBe(409)
      expect((response.body as { error: { code: string } }).error.code).toBe('VISIT_ALREADY_CLOSED')
    })

    it('optimistic concurrency: version cũ bị từ chối', async () => {
      const { visitId } = await seatedVisit()
      const waiter = await signIn('module1_phucvu', 'waiter')
      const current = await visitVersion(visitId)
      const first = await post(waiter, `/api/v1/visits/${visitId}/move`, {
        version: current, tableIds: [tableTwoId],
      })
      expect(first.status).toBe(200)
      const stale = await post(waiter, `/api/v1/visits/${visitId}/move`, {
        version: current, tableIds: [tableThreeId],
      })
      expect(stale.status).toBe(409)
      expect((stale.body as { error: { code: string } }).error.code).toBe('VERSION_CONFLICT')
    })

    it('venue isolation: Phiên không thuộc venue của mình là 404', async () => {
      const waiter = await signIn('module1_phucvu', 'waiter')
      const response = await post(waiter, '/api/v1/visits/999999/move', {
        version: 1, tableIds: [tableTwoId],
      })
      expect(response.status).toBe(404)
      expect((response.body as { error: { code: string } }).error.code).toBe('VISIT_NOT_FOUND')
    })

    it('thiếu CSRF thì mutation bị từ chối', async () => {
      const { visitId } = await seatedVisit()
      const waiter = await signIn('module1_phucvu', 'waiter')
      const response = await waiter.agent.post(`/api/v1/visits/${visitId}/move`)
        .set('Origin', env.webOrigin)
        .send({ version: await visitVersion(visitId), tableIds: [tableTwoId] })
      expect(response.status).toBe(403)
    })
  })

  /**
   * Quyết định 21/12/2026 — quyền hẹp `table.group.service` (migration 0070): chỉ cụm TRỐNG, chỉ HÔM NAY.
   * Màn hình không kiểm lại khi chỉ bỏ bàn, nên máy chủ là chốt duy nhất khi Lễ tân vừa đặt bàn.
   */
  describe('5. Ghép / tách cụm bàn trống của hôm nay', () => {
    let today: string
    let tomorrow: string
    let waiter: SignedIn

    beforeEach(async () => {
      today = getBusinessDate(applicationNow(), await getVenueShift(actor))
      const next = new Date(`${today}T00:00:00Z`)
      next.setUTCDate(next.getUTCDate() + 1)
      tomorrow = next.toISOString().slice(0, 10)
      waiter = await signIn('module1_phucvu', 'waiter')
    })

    const code = (response: Response) => (response.body as { error?: { code: string } }).error?.code

    /** Mọi phản hồi cho Phục vụ, kể cả lỗi, đều bị quét khoá cấm và dữ liệu khách mẫu. */
    async function asWaiter(path: string, body: Record<string, unknown>, key?: string): Promise<Response> {
      const pending = post(waiter, `/api/v1${path}`, body)
      const response = await (key ? pending.set('Idempotency-Key', key) : pending)
      const keys = [...allKeys(response.body)]
      for (const forbidden of WAITER_FORBIDDEN_KEYS) {
        expect(keys, `${path} lộ khoá ${forbidden}`).not.toContain(forbidden)
      }
      const serialized = JSON.stringify(response.body)
      for (const leaked of [GUEST_NAME, 'Hồng', GUEST_PHONE, 'HOTLINE']) {
        expect(serialized, `${path} lộ ${leaked}`).not.toContain(leaked)
      }
      return response
    }

    function expectNoForbidden(body: unknown, label: string) {
      const keys = [...allKeys(body)]
      for (const forbidden of WAITER_FORBIDDEN_KEYS) expect(keys, `${label} lộ khoá ${forbidden}`).not.toContain(forbidden)
      const serialized = JSON.stringify(body)
      for (const leaked of [GUEST_NAME, 'Hồng', GUEST_PHONE, 'HOTLINE']) {
        expect(serialized, `${label} lộ ${leaked}`).not.toContain(leaked)
      }
    }

    function expectReserved(response: Response, codes: string, tableIds: number[]) {
      expect(response.status).toBe(409)
      expect((response.body as { error: unknown }).error).toEqual({
        code: 'TABLE_RESERVED_FOR_BOOKING',
        message: `Bàn ${codes} có lịch đặt. Nhờ Lễ tân đổi.`,
        details: { conflictingTableIds: tableIds },
      })
    }

    const cluster = async (tableIds: number[], day = today) =>
      (await createLayoutGroup({ ...actor }, { tableIds, businessDate: day })).group

    const book = (tableIds: number[], day = today) => createAndAssignBooking({ ...actor }, {
      guestName: GUEST_NAME, phoneNumber: GUEST_PHONE, partySize: 2,
      expectedAt: `${day}T21:00:00+07:00`, businessDate: day, sourceCode: 'HOTLINE', tableIds,
    }, new Date(`${day}T18:00:00+07:00`))

    async function seat(tableIds: number[]): Promise<number> {
      return (await createWalkIn({ ...actor }, {
        guestName: GUEST_NAME, phoneNumber: GUEST_PHONE, partySize: 2, businessDate: today, tableIds,
      })).visitId
    }

    async function visitTableIds(visitId: number): Promise<number[]> {
      const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number })[]>(
        'SELECT table_id FROM table_allocations WHERE visit_id = ? AND released_at IS NULL ORDER BY table_id', [visitId])
      return rows.map((row) => Number(row.table_id))
    }

    async function bookingPlace(reservationId: number) {
      const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number; expected_at: Date })[]>(
        `SELECT a.table_id, r.expected_at FROM reservations AS r
         JOIN table_holds AS h ON h.reservation_id = r.id AND h.status = 'ACTIVE'
         JOIN table_allocations AS a ON a.hold_id = h.id AND a.released_at IS NULL
         WHERE r.id = ? ORDER BY a.table_id`, [reservationId])
      return rows.map((row) => [Number(row.table_id), new Date(row.expected_at).toISOString()])
    }

    async function clusterMembers(groupId: number): Promise<number[]> {
      const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number })[]>(
        'SELECT table_id FROM table_group_members WHERE group_id = ? AND left_at IS NULL ORDER BY table_id', [groupId])
      return rows.map((row) => Number(row.table_id))
    }

    /** Cụm mặc định của quán: không gắn ngày nào, hôm nay chưa có sơ đồ riêng. */
    async function makeDefault(groupId: number): Promise<void> {
      await databasePool.execute('UPDATE table_group_members SET day_business_date = NULL WHERE group_id = ?', [groupId])
      await databasePool.execute('UPDATE table_groups SET day_business_date = NULL WHERE id = ?', [groupId])
      await databasePool.execute('DELETE FROM table_group_day_plans WHERE venue_id = ?', [actor.venueId])
    }

    /** Bốn lệnh sửa cụm, cùng nhắm vào một cụm. */
    const edits = (group: { groupId: number; version: number }, add: number[], remove: number[], extra = {}) => [
      ['thêm bàn', `/tables/groups/${group.groupId}/members`, { version: group.version, tableIds: add, ...extra }],
      ['thêm và bỏ', `/tables/groups/${group.groupId}/members`,
        { version: group.version, tableIds: add, removeTableIds: remove, ...extra }],
      ['bỏ bàn', `/tables/groups/${group.groupId}/members/remove`, { version: group.version, tableIds: remove, ...extra }],
      ['giải tán', `/tables/groups/${group.groupId}/dissolve`, { version: group.version, ...extra }],
    ] as const

    it('tạo, thêm bàn, bỏ bàn rồi giải tán cụm trống', async () => {
      const created = await asWaiter('/tables/groups', { tableIds: [tableId, tableTwoId], businessDate: today })
      expect(created.status).toBe(201)
      const { groupId, version } = (created.body as { group: { groupId: number; version: number } }).group

      const added = await asWaiter(`/tables/groups/${groupId}/members`, { version, tableIds: [tableThreeId, tableFourId] })
      expect(added.status).toBe(200)
      expect(await clusterMembers(groupId)).toEqual([tableId, tableTwoId, tableThreeId, tableFourId])

      const removed = await asWaiter(`/tables/groups/${groupId}/members/remove`, {
        version: (added.body as { group: { version: number } }).group.version, tableIds: [tableFourId],
      })
      expect(removed.status).toBe(200)
      expect(await clusterMembers(groupId)).toEqual([tableId, tableTwoId, tableThreeId])

      const dissolved = await asWaiter(`/tables/groups/${groupId}/dissolve`, {
        version: (removed.body as { group: { version: number } }).group.version,
      })
      expect(dissolved.status).toBe(200)
      expect(await clusterMembers(groupId)).toEqual([])
      expect(await auditRows('TABLE_GROUP_DISSOLVED', waiterUserId)).toBe(1)
    })

    it('gộp hai cụm trống', async () => {
      const target = await cluster([tableId, tableTwoId])
      await cluster([tableThreeId, tableFourId])
      const response = await asWaiter(`/tables/groups/${target.groupId}/members`, {
        version: target.version, tableIds: [tableThreeId, tableFourId], absorbGroups: true,
      })
      expect(response.status).toBe(200)
      expect(await clusterMembers(target.groupId)).toEqual([tableId, tableTwoId, tableThreeId, tableFourId])
    })

    it('cụm mặc định: tách được khi trống, và chỉ đổi sơ đồ hôm nay', async () => {
      const group = await cluster([tableThreeId, tableFourId])
      await makeDefault(group.groupId)
      const response = await asWaiter(`/tables/groups/${group.groupId}/dissolve`, { version: group.version })
      expect(response.status).toBe(200)
      expect(await clusterMembers(group.groupId)).toEqual([tableThreeId, tableFourId])
    })

    it('ngày khác hôm nay: cả bốn lệnh 403', async () => {
      const group = await cluster([tableTwoId, tableThreeId, tableFourId], tomorrow)
      const past = new Date(`${today}T00:00:00Z`)
      past.setUTCDate(past.getUTCDate() - 1)
      for (const day of [tomorrow, past.toISOString().slice(0, 10)]) {
        const created = await asWaiter('/tables/groups', { tableIds: [tableId, tableTwoId], businessDate: day })
        expect([created.status, code(created)], `tạo ${day}`).toEqual([403, 'PERMISSION_DENIED'])
        for (const [name, path, body] of edits(group, [tableId], [tableFourId], { businessDate: day })) {
          const response = await asWaiter(path, body)
          expect([response.status, code(response)], `${name} ${day}`).toEqual([403, 'PERMISSION_DENIED'])
        }
      }
      expect(await clusterMembers(group.groupId)).toEqual([tableTwoId, tableThreeId, tableFourId])
    })

    it('một bàn có lịch đặt hôm nay: không ghép với bàn trống', async () => {
      await book([tableThreeId])
      expectReserved(await asWaiter('/tables/groups', { tableIds: [tableThreeId, tableFourId] }), 'W3', [tableThreeId])
      const group = await cluster([tableId, tableTwoId])
      expectReserved(await asWaiter(`/tables/groups/${group.groupId}/members`, {
        version: group.version, tableIds: [tableThreeId],
      }), 'W3', [tableThreeId])
      expect(await clusterMembers(group.groupId)).toEqual([tableId, tableTwoId])
    })

    it('hai bàn giữ trọn cho một booking: không ghép thành cụm sơ đồ', async () => {
      await book([tableThreeId, tableFourId])
      expectReserved(await asWaiter('/tables/groups', { tableIds: [tableThreeId, tableFourId] }),
        'W3, W4', [tableThreeId, tableFourId])
    })

    it.each([false, true])('cụm giữ trọn cho một booking: thêm, bỏ, giải tán đều 409 (cụm mặc định=%s)', async (isDefault) => {
      const group = await cluster([tableThreeId, tableFourId])
      if (isDefault) await makeDefault(group.groupId)
      await book([tableThreeId])
      for (const [name, path, body] of edits(group, [tableTwoId], [tableFourId])) {
        const response = await asWaiter(path, body)
        expect(response.status, name).toBe(409)
        expectReserved(response, 'W3, W4', [tableThreeId, tableFourId])
      }
      expectReserved(await asWaiter('/tables/groups', { tableIds: [tableThreeId, tableFourId] }),
        'W3, W4', [tableThreeId, tableFourId])
      expect(await clusterMembers(group.groupId)).toEqual([tableThreeId, tableFourId])
    })

    it('booking đã chuyển sang nhóm tạm: Lễ tân tách được cụm sơ đồ, Phục vụ thì không', async () => {
      const group = await cluster([tableThreeId, tableFourId])
      const booking = await book([tableThreeId])
      await mergeBookingTables({ ...actor }, booking.id, booking.version, [tableTwoId, tableThreeId, tableFourId])
      const path = `/tables/groups/${group.groupId}/dissolve`
      expectReserved(await asWaiter(path, { version: group.version }), 'W3, W4', [tableThreeId, tableFourId])
      const reception = await login()
      expect((await post(reception, `/api/v1${path}`, { version: group.version })).status).toBe(200)
    })

    it('không gộp được cụm đang giữ cho booking', async () => {
      const target = await cluster([tableId, tableTwoId])
      const booked = await cluster([tableThreeId, tableFourId])
      await book([tableThreeId])
      expectReserved(await asWaiter(`/tables/groups/${target.groupId}/members`, {
        version: target.version, tableIds: [tableThreeId, tableFourId], absorbGroups: true,
      }), 'W3, W4', [tableThreeId, tableFourId])
      expect(await clusterMembers(booked.groupId)).toEqual([tableThreeId, tableFourId])
    })

    it('bàn đang giữ cho Bàn chờ cũng tính là đã đặt', async () => {
      const entry = await createWaitlistEntry({ ...actor }, {
        guestName: GUEST_NAME, partySize: 2, businessDate: today, contactChannel: 'IN_PERSON',
      })
      const [hold] = await databasePool.execute<ResultSetHeader>(
        `INSERT INTO table_holds (organization_id, venue_id, hold_kind, waitlist_entry_id, starts_at,
           customer_confirmed_at, deadline_at, deadline_basis, default_minutes_snapshot, created_by_user_id)
         VALUES (?, ?, 'WAITLIST_OFFER', ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3),
           UTC_TIMESTAMP(3) + INTERVAL 15 MINUTE, 'DEFAULT', 15, ?)`,
        [actor.organizationId, actor.venueId, entry.id, actor.userId])
      await databasePool.execute(
        `INSERT INTO table_allocations
          (organization_id, venue_id, table_id, kind, hold_id, starts_at, business_date, created_by_user_id)
         VALUES (?, ?, ?, 'HOLD', ?, UTC_TIMESTAMP(3), ?, ?)`,
        [actor.organizationId, actor.venueId, tableThreeId, hold.insertId, today, actor.userId])
      expectReserved(await asWaiter('/tables/groups', { tableIds: [tableThreeId, tableFourId] }), 'W3', [tableThreeId])
    })

    it('lịch đặt ngày mai không chặn việc hôm nay, và holdId của nó không ra ngoài, kể cả khi phát lại', async () => {
      await book([tableThreeId, tableFourId], tomorrow)
      const body = { tableIds: [tableThreeId, tableFourId] }
      const created = await asWaiter('/tables/groups', body, 'waiter-group-0001')
      expect(created.status).toBe(201)
      // Có người giữ thật thì mới chứng minh được holdId đã bị bỏ, chứ không phải vốn không có.
      expect((created.body as { group: { inUseBy: unknown } }).group.inUseBy).toEqual({ kind: 'HOLD', visitId: null })
      const replayed = await asWaiter('/tables/groups', body, 'waiter-group-0001')
      expect(replayed.headers['idempotent-replayed']).toBe('true')
      expect(replayed.body).toEqual(created.body)
    })

    it('ghép bàn của lịch đặt chưa tới: Phục vụ bị 403, lịch đặt đứng yên', async () => {
      const booking = await book([tableThreeId])
      const readVersion = async () => {
        const [rows] = await databasePool.execute<(RowDataPacket & { version: number })[]>(
          'SELECT version FROM reservations WHERE id = ?', [booking.id])
        return Number(rows[0]!.version)
      }
      const before = [await bookingPlace(booking.id), await readVersion()]
      const refused = await asWaiter(`/bookings/${booking.id}/merge`, {
        version: booking.version, tableIds: [tableThreeId, tableFourId],
      })
      expect([refused.status, code(refused)]).toEqual([403, 'PERMISSION_DENIED'])
      expect([await bookingPlace(booking.id), await readVersion()]).toEqual(before)
    })

    it('bàn đang có khách không phải bàn trống: không tạo, sửa hay giải tán cụm', async () => {
      await seat([tableThreeId, tableFourId])
      const created = await asWaiter('/tables/groups', { tableIds: [tableThreeId, tableFourId] })
      expect([created.status, code(created)]).toEqual([409, 'TABLE_GROUP_IN_USE'])
      const group = await cluster([tableThreeId, tableFourId])
      const expected = ['TABLE_GROUP_MIXED_STATE', 'TABLE_GROUP_MIXED_STATE', 'TABLE_GROUP_IN_USE', 'TABLE_GROUP_IN_USE']
      const refusals = []
      for (const [name, path, body] of edits(group, [tableTwoId], [tableFourId])) {
        const refused = await asWaiter(path, body)
        refusals.push([name, refused.status, code(refused)])
      }
      expect(refusals).toEqual(
        edits(group, [], []).map(([name], index) => [name, 409, expected[index]]),
      )
      expect(await clusterMembers(group.groupId)).toEqual([tableThreeId, tableFourId])
    })

    it('Lễ tân giữ nguyên: sửa cụm ngày mai, và phản hồi vẫn có holdId', async () => {
      const reception = await login()
      await book([tableThreeId, tableFourId], tomorrow)
      const created = await post(reception, '/api/v1/tables/groups', {
        tableIds: [tableThreeId, tableFourId], businessDate: tomorrow,
      })
      expect(created.status).toBe(201)
      const group = (created.body as {
        group: { groupId: number; version: number; inUseBy: { kind: string; holdId: number } }
      }).group
      expect(group.inUseBy.kind).toBe('HOLD')
      expect(group.inUseBy.holdId).toBeGreaterThan(0)
      // Booking giữ nhóm riêng của nó, không dùng cụm này: Lễ tân vẫn tách được như trước.
      expect((await post(reception, `/api/v1/tables/groups/${group.groupId}/dissolve`, {
        version: group.version, businessDate: tomorrow,
      })).status).toBe(200)

      const booked = await cluster([tableId, tableTwoId], tomorrow)
      await book([tableId], tomorrow)
      const refused = await post(reception, `/api/v1/tables/groups/${booked.groupId}/dissolve`, {
        version: booked.version, businessDate: tomorrow,
      })
      expect([refused.status, code(refused)]).toEqual([409, 'TABLE_GROUP_IN_USE'])
      expect((refused.body as { error: { details: { holdId: number } } }).error.details.holdId).toBeGreaterThan(0)
    })

    it('Bartender và Thu ngân không có quyền nào trong hai quyền mới', async () => {
      await seedAccount(bartenderUserId, 'module1_bar', 'BAR')
      for (const session of [await signIn('module1_bar', 'waiter'), await signIn('module1_thungan', 'cashier')]) {
        expect(session.permissions).not.toContain('table.group.service')
        expect(session.permissions).not.toContain('operation.undo')
        const response = await post(session, '/api/v1/tables/groups', { tableIds: [tableId, tableTwoId] })
        expect([response.status, code(response)]).toEqual([403, 'PERMISSION_DENIED'])
        expect((await session.agent.get('/api/v1/operations/undo-state')).status).toBe(403)
      }
    })

    it.each([
      ['chuyển khách sang', 'move', [tableThreeId]],
      ['ghép vào khách', 'merge', [tableId, tableThreeId]],
    ] as const)('%s bàn đã đặt: được, và lịch đặt đứng yên', async (_name, action, tableIds) => {
      const booking = await book([tableThreeId])
      const before = await bookingPlace(booking.id)
      const visitId = await seat([tableId])
      const response = await asWaiter(`/visits/${visitId}/${action}`, {
        version: await visitVersion(visitId), tableIds: [...tableIds],
      })
      expect(response.status).toBe(200)
      expect(await visitTableIds(visitId)).toEqual([...tableIds])
      expect(before).toEqual([[tableThreeId, new Date(`${today}T21:00:00+07:00`).toISOString()]])
      expect(await bookingPlace(booking.id)).toEqual(before)
    })

    it('đổi chỗ hai lượt khách được, đổi chỗ với booking bị 403', async () => {
      const first = await seat([tableId])
      const second = await seat([tableTwoId])
      const booking = await book([tableThreeId])
      const swapped = await asWaiter('/bookings/swap-seated', {
        first: { kind: 'VISIT', id: first, version: await visitVersion(first) },
        second: { kind: 'VISIT', id: second, version: await visitVersion(second) },
      })
      expect(swapped.status).toBe(200)
      expect(await visitTableIds(first)).toEqual([tableTwoId])
      expect(await visitTableIds(second)).toEqual([tableId])
      const refused = await asWaiter('/bookings/swap-seated', {
        first: { kind: 'VISIT', id: first, version: await visitVersion(first) },
        second: { kind: 'RESERVATION', id: booking.id, version: booking.version },
      })
      expect([refused.status, code(refused)]).toEqual([403, 'PERMISSION_DENIED'])
    })

    it('hoàn tác được việc của mình, không hoàn tác được việc của Lễ tân', async () => {
      const visitId = await seat([tableId])
      const reception = await login()
      const byReception = await post(reception, `/api/v1/visits/${visitId}/move`, {
        version: await visitVersion(visitId), tableIds: [tableTwoId],
      })
      expect(byReception.status).toBe(200)
      const [rows] = await databasePool.execute<(RowDataPacket & { id: number })[]>(
        "SELECT id FROM operation_log WHERE action = 'VISIT_TABLES_MOVED' ORDER BY id DESC LIMIT 1")
      expect((await asWaiter('/operations/undo', { operationId: Number(rows[0]!.id) })).status).toBe(409)
      expect(await visitTableIds(visitId)).toEqual([tableTwoId])

      const moved = await asWaiter(`/visits/${visitId}/move`, {
        version: await visitVersion(visitId), tableIds: [tableThreeId],
      })
      expect(moved.status).toBe(200)
      const state = await waiter.agent.get('/api/v1/operations/undo-state')
      expect(state.status).toBe(200)
      expectNoForbidden(state.body, 'undo-state')
      const { undo } = state.body as { undo: { operationId: number; action: string } }
      expect(undo.action).toBe('VISIT_TABLES_MOVED')
      const undone = await asWaiter('/operations/undo', { operationId: undo.operationId })
      expect(undone.status).toBe(200)
      expect(await visitTableIds(visitId)).toEqual([tableTwoId])

      const afterUndo = await waiter.agent.get('/api/v1/operations/undo-state')
      expectNoForbidden(afterUndo.body, 'undo-state sau hoàn tác')
      const { redo } = afterUndo.body as { redo: { operationId: number } }
      const redone = await asWaiter('/operations/redo', { operationId: redo.operationId })
      expect(redone.status).toBe(200)
      expectNoForbidden((await waiter.agent.get('/api/v1/operations/undo-state')).body, 'undo-state sau redo')
      expect(await visitTableIds(visitId)).toEqual([tableThreeId])
    })
  })
})
