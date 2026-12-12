/**
 * Kế hoạch 3 cơ sở, Task 6 — Review Focus 2: cookie phiên của subdomain này
 * mang sang API cơ sở khác phải bị từ chối. Phiên gắn tổ chức/venue của
 * tiến trình API đã cấp nó, nên kể cả cookie lọt sang (cùng tên cookie, cùng
 * database) API cơ sở khác vẫn trả 401.
 *
 * Hai app trong cùng tiến trình test: app cơ sở 1 nạp như bình thường, app
 * MID9 nạp lại toàn bộ module với ORGANIZATION_ID/VENUE_ID = 11 — đúng như
 * hai instance systemd đọc hai file env khác nhau.
 */
import type { Express } from 'express'
import type { Pool, RowDataPacket } from 'mysql2/promise'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { app } from '../src/app.js'
import { hashPassword } from '../src/auth/password.js'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { actor, clearFixture, initializeFixture, resetFixture } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const PASSWORD = 'mat-khau-chu-quan-du-dai-2026'
const USER_ID = 9850

let mid9App: Express
let mid9Pool: Pool

async function grantOwner(organizationId: number, venueId: number, membershipId: number): Promise<void> {
  await databasePool.execute('INSERT INTO memberships (id, organization_id, user_id) VALUES (?, ?, ?)', [membershipId, organizationId, USER_ID])
  await databasePool.execute(
    `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id)
     SELECT ?, ?, id, ? FROM roles WHERE code = 'OWNER'`,
    [organizationId, membershipId, venueId],
  )
}

function login(target: Express) {
  return request(target).post('/api/v1/auth/login').set('Origin', env.webOrigin)
    .send({ username: 'chu_quan', password: PASSWORD, portal: 'admin' })
}

function sessionCookie(response: request.Response): string {
  const header = response.headers['set-cookie'] as unknown as string[]
  const cookie = header.find((value) => value.startsWith(`${env.session.cookieName}=`))
  if (!cookie) throw new Error('Không có cookie phiên')
  // Host-only: không có Domain thì trình duyệt không gửi cookie của
  // mid9.gam21ofhanoi.com sang blank.gam21ofhanoi.com hay ngược lại.
  expect(cookie).not.toMatch(/;\s*domain=/i)
  return cookie.split(';')[0]!
}

mysqlDescribe('Phiên không đi chéo cơ sở (DB _test)', () => {
  beforeAll(async () => {
    await initializeFixture()
    vi.resetModules()
    vi.stubEnv('ORGANIZATION_ID', '11')
    vi.stubEnv('VENUE_ID', '11')
    try {
      mid9App = (await import('../src/app.js')).app
      mid9Pool = (await import('../src/database/pool.js')).databasePool
    } finally {
      vi.unstubAllEnvs()
    }
  })
  beforeEach(async () => {
    await resetFixture()
    await databasePool.execute("INSERT INTO organizations (id, code, name) VALUES (11, 'MID9', 'MID9')")
    await databasePool.execute("INSERT INTO venues (id, organization_id, code, name) VALUES (11, 11, 'MID9', 'MID9')")
    await databasePool.execute(
      "INSERT INTO users (id, username, display_name, password_hash) VALUES (?, 'chu_quan', 'Chủ quán', ?)",
      [USER_ID, await hashPassword(PASSWORD)],
    )
    await grantOwner(actor.organizationId, actor.venueId, 9850)
    await grantOwner(11, 11, 9851)
  })
  afterAll(async () => {
    await clearFixture()
    await mid9Pool.end()
    await databasePool.end()
  })

  it('cookie cấp ở cơ sở 1 bị API MID9 từ chối; đăng nhập thẳng MID9 thì vào MID9', async () => {
    const home = await login(app)
    expect(home.status).toBe(200)
    expect((home.body as { user: { venueId: number } }).user.venueId).toBe(actor.venueId)
    const cookie = sessionCookie(home)

    expect((await request(app).get('/api/v1/auth/me').set('Cookie', cookie)).status).toBe(200)
    expect((await request(mid9App).get('/api/v1/auth/me').set('Cookie', cookie)).status).toBe(401)

    const mid9 = await login(mid9App)
    expect(mid9.status).toBe(200)
    expect((mid9.body as { user: { organizationId: number; venueId: number } }).user)
      .toMatchObject({ organizationId: 11, venueId: 11 })
    const mid9Cookie = sessionCookie(mid9)
    expect((await request(mid9App).get('/api/v1/auth/me').set('Cookie', mid9Cookie)).status).toBe(200)
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', mid9Cookie)).status).toBe(401)

    // Đăng nhập MID9 không đá phiên cơ sở 1 của cùng tài khoản.
    expect((await request(app).get('/api/v1/auth/me').set('Cookie', cookie)).status).toBe(200)
    const [sessions] = await databasePool.execute<RowDataPacket[]>(
      'SELECT organization_id FROM auth_sessions WHERE user_id = ? AND revoked_at IS NULL ORDER BY organization_id',
      [USER_ID],
    )
    expect(sessions.map((row) => Number(row.organization_id))).toEqual([actor.organizationId, 11])
  })
})
