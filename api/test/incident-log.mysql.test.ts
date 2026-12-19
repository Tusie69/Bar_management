/** Nhật ký sự cố, phần đi qua database. Chạy khi RUN_MYSQL_INTEGRATION=1 trên database tên *_test. */
import type { RowDataPacket } from 'mysql2/promise'
import type { Agent } from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { purgeExpiredIncidents } from '../src/modules/operations/incident-log.repository.js'
import { clearFixture, initializeFixture, login, resetFixture } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

interface Session { agent: Agent; csrfToken: string }
interface Entry { id: number; label: string; isError: boolean; actor: string | null }

const URL = '/api/v1/operations/incidents'
const event = (n: number, extra: Record<string, unknown> = {}) =>
  ({ ref: `testref-${n}`, at: n * 1_000, kind: 'TAP', label: `Bước ${n}`, screen: '/floor', ...extra })

function send(session: Session, events: unknown[]) {
  return session.agent.post(URL).set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken)
    .send({ sentAt: 100_000, events })
}

async function list(session: Session, query = ''): Promise<{ entries: Entry[]; nextCursor: string | null }> {
  const response = await session.agent.get(`${URL}${query}`).set('Origin', env.webOrigin)
  expect(response.status).toBe(200)
  return response.body as { entries: Entry[]; nextCursor: string | null }
}

mysqlDescribe('nhật ký sự cố', () => {
  let owner: Session
  beforeAll(initializeFixture)
  afterAll(async () => {
    await databasePool.execute('DELETE FROM incident_log')
    await clearFixture()
  })
  beforeEach(async () => {
    await databasePool.execute('DELETE FROM incident_log')
    await resetFixture()
    owner = await login('integration_owner')
  })

  it('ghi theo lô, gửi lại cùng lô không nhân đôi, mới nhất trước', async () => {
    const batch = [event(1), event(2), event(3, { kind: 'REQUEST', isError: true, status: 409 })]
    expect((await send(owner, batch)).status).toBe(204)
    expect((await send(owner, batch)).status).toBe(204)
    const { entries } = await list(owner)
    expect(entries.map((entry) => entry.label)).toEqual(['Bước 3', 'Bước 2', 'Bước 1'])
    expect(entries[0]!.actor).toBe('integration_owner')
    expect((await list(owner, '?errors=1')).entries.map((entry) => entry.label)).toEqual(['Bước 3'])
  })

  it('phân trang không lặp không sót', async () => {
    await send(owner, [event(1), event(2), event(3)])
    const first = await list(owner, '?limit=2')
    expect(first.entries).toHaveLength(2)
    const second = await list(owner, `?limit=2&before=${first.nextCursor!}`)
    expect(second.entries.map((entry) => entry.label)).toEqual(['Bước 1'])
    expect(second.nextCursor).toBeNull()
  })

  it('xem một lỗi kèm các thao tác ngay trước, không kèm thao tác sau', async () => {
    await send(owner, [event(1), event(2, { isError: true }), event(3)])
    const target = (await list(owner, '?errors=1')).entries[0]!
    const response = await owner.agent.get(`${URL}/${target.id}/context`)
    expect((response.body as { entries: Entry[] }).entries.map((entry) => entry.label)).toEqual(['Bước 1', 'Bước 2'])
  })

  it('lọc theo nhân viên; dòng của người dùng trước không gán cho người đang gửi', async () => {
    await send(owner, [event(1), event(2, { own: false })])
    const staff = await owner.agent.get(`${URL}/staff`)
    const [person] = (staff.body as { staff: { id: number }[] }).staff
    expect((await list(owner, `?userId=${person!.id}`)).entries.map((entry) => entry.label)).toEqual(['Bước 1'])
    expect((await list(owner)).entries[0]!.actor).toBeNull()
  })

  it('không có quyền xem nhật ký thì ghi được nhưng không đọc được', async () => {
    const staff = await login('integration_reception')
    expect((await send(staff, [event(1)])).status).toBe(204)
    expect((await staff.agent.get(URL)).status).toBe(403)
    expect((await staff.agent.get(`${URL}/staff`)).status).toBe(403)
    expect((await staff.agent.get(`${URL}/1/context`)).status).toBe(403)
  })

  it('không đọc được dòng của quán khác', async () => {
    await send(owner, [event(1)])
    const id = (await list(owner)).entries[0]!.id
    await databasePool.execute('UPDATE incident_log SET venue_id = venue_id + 1')
    expect((await list(owner)).entries).toEqual([])
    expect((await owner.agent.get(`${URL}/${id}/context`)).status).toBe(404)
  })

  it('dòng quá 48 giờ không đọc được nữa và bị xoá, dòng còn hạn thì giữ', async () => {
    await send(owner, [event(1), event(2)])
    await databasePool.execute(
      "UPDATE incident_log SET occurred_at = UTC_TIMESTAMP(3) - INTERVAL 49 HOUR WHERE client_ref = 'testref-1'")
    expect((await list(owner)).entries.map((entry) => entry.label)).toEqual(['Bước 2'])
    expect(await purgeExpiredIncidents(new Date(), 1)).toBe(1)
    const [rows] = await databasePool.execute<RowDataPacket[]>('SELECT client_ref FROM incident_log')
    expect(rows.map((row) => String(row.client_ref))).toEqual(['testref-2'])
  })
})
