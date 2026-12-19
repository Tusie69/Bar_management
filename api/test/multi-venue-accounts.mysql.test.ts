/**
 * Luật tài khoản cho Admin tổng chung ba quán (Hưng chốt 19/12/2026). Dựng đúng mô hình production:
 * một database, ba tổ chức 1 / 11 / 12; app chạy ở quán 1 (giống /v/1/admin).
 */
import type { Express } from 'express'
import type { Pool, RowDataPacket } from 'mysql2/promise'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { hashPassword } from '../src/auth/password.js'
import { databasePool } from '../src/database/pool.js'
import { actor, clearFixture, initializeFixture, resetFixture } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const ORIGIN = 'https://admin.example.com'
const HOST = 'admin.example.com'
const PASSWORD = 'mat-khau-admin-tong-2026'
const LUAN = 9870 // chủ hệ thống
const TU = 9871 // SuperAdmin thường
const BANG = 9872 // Admin Edit của Blank
const LETAN = 9873
const OTHER_OWNER = 9874

let hub: Express
let hubPool: Pool
let cookieName: string

interface Login { cookie: string; csrf: string; venueIds: number[] }

async function user(id: number, username: string, systemOwner = false): Promise<void> {
  await databasePool.execute(
    'INSERT INTO users (id, username, display_name, password_hash, is_system_owner) VALUES (?, ?, ?, ?, ?)',
    [id, username, username, await hashPassword(PASSWORD), systemOwner ? 1 : 0],
  )
}

async function grant(userId: number, venueId: number, role: string, accessLevel: string | null = null): Promise<void> {
  await databasePool.execute('INSERT IGNORE INTO memberships (organization_id, user_id) VALUES (?, ?)', [venueId, userId])
  await databasePool.execute(
    `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id, access_level)
     SELECT ?, m.id, r.id, ?, ? FROM memberships m JOIN roles r ON r.code = ?
     WHERE m.organization_id = ? AND m.user_id = ?`,
    [venueId, venueId, accessLevel, role, venueId, userId],
  )
}

async function override(userId: number, venueId: number, code: string, enabled: boolean): Promise<void> {
  await databasePool.execute(
    `INSERT INTO user_permission_overrides (organization_id, user_id, permission_id, is_enabled)
     SELECT ?, ?, id, ? FROM permissions WHERE code = ?`, [venueId, userId, enabled ? 1 : 0, code],
  )
}

async function overrides(userId: number, venueId: number): Promise<string[]> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    `SELECT CONCAT(p.code, '=', o.is_enabled) AS v FROM user_permission_overrides o JOIN permissions p ON p.id = o.permission_id
     WHERE o.organization_id = ? AND o.user_id = ? ORDER BY p.code`, [venueId, userId],
  )
  return rows.map((row) => String(row.v))
}

async function adminLevel(userId: number, venueId: number): Promise<string | null> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    `SELECT mr.access_level FROM memberships m JOIN membership_roles mr ON mr.membership_id = m.id
     JOIN roles r ON r.id = mr.role_id
     WHERE m.organization_id = ? AND m.user_id = ? AND m.status = 'ACTIVE' AND mr.revoked_at IS NULL AND r.code = 'ADMIN'`,
    [venueId, userId],
  )
  return (rows[0]?.access_level as string | undefined) ?? null
}

async function login(username: string): Promise<Login> {
  const response = await request(hub).post('/api/v1/auth/login').set('Host', HOST).set('Origin', ORIGIN)
    .send({ username, password: PASSWORD, portal: 'admin' })
  expect(response.status, JSON.stringify(response.body)).toBe(200)
  const header = response.headers['set-cookie'] as unknown as string[]
  const cookie = header.find((value) => value.startsWith(`${cookieName}=`))!.split(';')[0]!
  const body = response.body as { csrfToken: string; venueIds: number[] }
  return { cookie, csrf: body.csrfToken, venueIds: body.venueIds }
}

const get = (session: Login, path: string) =>
  request(hub).get(`/api/v1${path}`).set('Host', HOST).set('Cookie', session.cookie)
const post = (session: Login, path: string, body: object) =>
  request(hub).post(`/api/v1${path}`).set('Host', HOST).set('Origin', ORIGIN)
    .set('Cookie', session.cookie).set('X-CSRF-Token', session.csrf).send(body)

async function version(userId: number): Promise<number> {
  const [rows] = await databasePool.execute<RowDataPacket[]>('SELECT version FROM users WHERE id = ?', [userId])
  return Number(rows[0]!.version)
}

mysqlDescribe('Luật tài khoản Admin tổng ba quán (DB _test)', () => {
  beforeAll(async () => {
    await initializeFixture()
    vi.resetModules()
    vi.stubEnv('ADMIN_ORIGIN', ORIGIN)
    try {
      hub = (await import('../src/app.js')).app
      hubPool = (await import('../src/database/pool.js')).databasePool
      cookieName = (await import('../src/config/env.js')).env.session.cookieName
    } finally {
      vi.unstubAllEnvs()
    }
  })

  beforeEach(async () => {
    await resetFixture()
    expect(actor.organizationId).toBe(1)
    for (const [id, code] of [[11, 'MID9'], [12, 'BLANK']] as const) {
      await databasePool.execute('INSERT INTO organizations (id, code, name) VALUES (?, ?, ?)', [id, code, code])
      await databasePool.execute('INSERT INTO venues (id, organization_id, code, name) VALUES (?, ?, ?, ?)', [id, id, code, code])
    }
    await user(LUAN, 'luannguyen', true)
    await user(TU, 'tutuong')
    await user(BANG, 'lechibang')
    await user(LETAN, 'letan_vt')
    await user(OTHER_OWNER, 'chu_khac')
    await grant(LUAN, 1, 'OWNER')
    await grant(TU, 1, 'OWNER')
    await grant(OTHER_OWNER, 12, 'OWNER')
    await grant(BANG, 12, 'ADMIN', 'WRITE')
    await override(BANG, 12, 'customer.history.manage', false)
    await grant(LETAN, 1, 'RECEPTIONIST')
  })

  afterAll(async () => {
    await clearFixture()
    await hubPool.end()
    await databasePool.end()
  })

  it('SuperAdmin ở một quán đăng nhập Admin tổng là vào được cả ba quán', async () => {
    expect((await login('tutuong')).venueIds).toEqual([1, 11, 12])
    expect((await login('chu_khac')).venueIds).toEqual([1, 11, 12])
    // Admin Edit vẫn chỉ quán mình.
    expect((await login('lechibang')).venueIds).toEqual([12])
  })

  it('chỉ chủ hệ thống tạo SuperAdmin; SuperAdmin mới có ngay cả ba quán', async () => {
    const tu = await login('tutuong')
    expect((await post(tu, '/accounts', { username: 'sa_moi', displayName: 'SA mới', roleCode: 'OWNER' })).status).toBe(403)
    expect(((await get(tu, '/accounts')).body as { roles: { code: string }[] }).roles.map((role) => role.code)).not.toContain('OWNER')

    const luan = await login('luannguyen')
    expect(((await get(luan, '/accounts')).body as { roles: { code: string }[] }).roles.map((role) => role.code)).toContain('OWNER')
    const created = await post(luan, '/accounts', { username: 'sa_moi', displayName: 'SA mới', roleCode: 'OWNER' })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const [rows] = await databasePool.execute<RowDataPacket[]>(
      `SELECT m.organization_id FROM memberships m JOIN membership_roles mr ON mr.membership_id = m.id
       JOIN roles r ON r.id = mr.role_id JOIN users u ON u.id = m.user_id
       WHERE u.username = 'sa_moi' AND r.code = 'OWNER' ORDER BY 1`,
    )
    expect(rows.map((row) => Number(row.organization_id))).toEqual([1, 11, 12])
  })

  it('đặt lại mật khẩu SuperAdmin: chủ hệ thống làm được, SuperAdmin thường thì không; chủ hệ thống không ai đụng được', async () => {
    await login('chu_khac') // SuperAdmin của Blank có mặt ở 21GAM từ lần đăng nhập Admin tổng đầu tiên.
    const tu = await login('tutuong')
    expect((await post(tu, `/accounts/${OTHER_OWNER}/password-reset`, { version: await version(OTHER_OWNER) })).status).toBe(403)
    expect((await post(tu, `/accounts/${LUAN}/password-reset`, { version: await version(LUAN) })).body)
      .toMatchObject({ error: { code: 'SYSTEM_OWNER_PROTECTED' } })

    const luan = await login('luannguyen')
    const reset = await post(luan, `/accounts/${TU}/password-reset`, { version: await version(TU) })
    expect(reset.status).toBe(200)
    expect((reset.body as { temporaryPassword: string }).temporaryPassword).toMatch(/^.{8,}$/)
    // Khoá được SuperAdmin khác.
    expect((await post(luan, `/accounts/${TU}/status`, { version: await version(TU), status: 'DISABLED' })).status).toBe(200)
  })

  it('tích thêm 21GAM cho Admin của Blank: cùng cấp, cùng bộ quyền, hiện trong danh sách 21GAM; sửa ở đâu cũng đồng bộ', async () => {
    const tu = await login('tutuong')
    // Ở quán 1 chưa thấy Bằng: tích qua quán 12 bằng dữ liệu trực tiếp không được, nên dùng API ở quán 1
    // sau khi Bằng có mặt. Bước đầu: chủ quán đang xem quán 1 chưa có Bằng → 404.
    expect((await get(tu, `/accounts/${BANG}/venues`)).status).toBe(404)

    // Gắn Bằng vào quán 1 trước (như bấm từ trang quán Blank), rồi kiểm từ quán 1.
    await grant(BANG, 1, 'ADMIN', 'WRITE')
    await override(BANG, 1, 'customer.history.manage', false)
    const view = await get(tu, `/accounts/${BANG}/venues`)
    expect(view.body).toMatchObject({ venueIds: [1, 12] })

    // Tích thêm MID9: cấp và quyền tick y hệt.
    const added = await post(tu, `/accounts/${BANG}/venues`, { version: await version(BANG), venueIds: [1, 11, 12] })
    expect(added.status, JSON.stringify(added.body)).toBe(200)
    expect(await adminLevel(BANG, 11)).toBe('WRITE')
    expect(await overrides(BANG, 11)).toEqual(['customer.history.manage=0'])
    expect((await login('lechibang')).venueIds).toEqual([1, 11, 12])

    // Sửa quyền ở quán 1 → áp cho 11 và 12.
    const perms = await post(tu, `/accounts/${BANG}/permissions`, {
      version: await version(BANG), permissions: { 'customer.history.manage': true, 'report.read': false },
    })
    expect(perms.status, JSON.stringify(perms.body)).toBe(200)
    for (const venue of [1, 11, 12]) expect(await overrides(BANG, venue)).toEqual(['customer.history.manage=1', 'report.read=0'])

    // Đổi cấp ở quán 1 → cả ba quán thành Read-Only, phiên ở mọi quán bị thu hồi.
    const level = await post(tu, `/accounts/${BANG}/access-level`, { version: await version(BANG), accessLevel: 'READ_ONLY' })
    expect(level.status, JSON.stringify(level.body)).toBe(200)
    for (const venue of [1, 11, 12]) expect(await adminLevel(BANG, venue)).toBe('READ_ONLY')
    const [active] = await databasePool.execute<RowDataPacket[]>(
      'SELECT COUNT(*) AS n FROM auth_sessions WHERE user_id = ? AND revoked_at IS NULL', [BANG],
    )
    expect(Number(active[0]!.n)).toBe(0)

    // Bỏ tích Blank → hết quyền ở Blank, các quán khác giữ nguyên.
    expect((await post(tu, `/accounts/${BANG}/venues`, { version: await version(BANG), venueIds: [1, 11] })).status).toBe(200)
    expect(await adminLevel(BANG, 12)).toBeNull()
    expect((await login('lechibang')).venueIds).toEqual([1, 11])
    // Không cho bỏ hết, không áp cho nhân viên.
    expect((await post(tu, `/accounts/${BANG}/venues`, { version: await version(BANG), venueIds: [] })).status).toBe(400)
    expect((await get(tu, `/accounts/${LETAN}/venues`)).body).toMatchObject({ error: { code: 'TARGET_NOT_ADMIN' } })
  })

  it('xoá cứng: mất tài khoản, dữ liệu vận hành chuyển sang "Tài khoản đã xoá"', async () => {
    await databasePool.execute(
      `INSERT INTO operation_log (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id,
         action, entity_type, entity_id, reason_code)
       SELECT 1, 1, 'USER', ?, m.id, 'RESERVATION_CREATED', 'reservation', 1, 'MANUAL'
       FROM memberships m WHERE m.organization_id = 1 AND m.user_id = ?`, [LETAN, LETAN],
    )
    await login('letan_vt').catch(() => undefined)
    const tu = await login('tutuong')
    const wrong = await post(tu, `/accounts/${LETAN}/purge`, { version: await version(LETAN), confirmUsername: 'sai' })
    expect(wrong.body).toMatchObject({ error: { code: 'CONFIRMATION_MISMATCH' } })
    const purged = await post(tu, `/accounts/${LETAN}/purge`, { version: await version(LETAN), confirmUsername: 'letan_vt' })
    expect(purged.status, JSON.stringify(purged.body)).toBe(200)

    const [users] = await databasePool.execute<RowDataPacket[]>('SELECT id FROM users WHERE id = ?', [LETAN])
    expect(users).toHaveLength(0)
    const [log] = await databasePool.execute<RowDataPacket[]>(
      `SELECT u.display_name, m.user_id = u.id AS same FROM operation_log o
       JOIN users u ON u.id = o.actor_user_id JOIN memberships m ON m.id = o.actor_membership_id
       WHERE o.action = 'RESERVATION_CREATED'`,
    )
    expect(log[0]).toMatchObject({ display_name: 'Tài khoản đã xoá' })
    expect(Number(log[0]!.same)).toBe(1)
    const [audit] = await databasePool.execute<RowDataPacket[]>(
      "SELECT changes FROM operation_log WHERE action = 'USER_ACCOUNT_PURGED' AND entity_id = ?", [LETAN],
    )
    expect(JSON.stringify(audit[0]!.changes)).not.toContain('letan_vt')
    // Tên đăng nhập dùng lại được ngay.
    expect((await post(tu, '/accounts', { username: 'letan_vt', displayName: 'Mới', roleCode: 'RECEPTIONIST' })).status).toBe(201)
  })

  it('xoá cứng SuperAdmin chỉ chủ hệ thống; không ai xoá được chủ hệ thống', async () => {
    await login('chu_khac')
    const tu = await login('tutuong')
    expect((await post(tu, `/accounts/${OTHER_OWNER}/purge`, {
      version: await version(OTHER_OWNER), confirmUsername: 'chu_khac',
    })).body).toMatchObject({ error: { code: 'OWNER_PROTECTED' } })
    expect((await post(tu, `/accounts/${LUAN}/purge`, {
      version: await version(LUAN), confirmUsername: 'luannguyen',
    })).body).toMatchObject({ error: { code: 'SYSTEM_OWNER_PROTECTED' } })
    const luan = await login('luannguyen')
    expect((await post(luan, `/accounts/${OTHER_OWNER}/purge`, {
      version: await version(OTHER_OWNER), confirmUsername: 'chu_khac',
    })).status).toBe(200)
    expect((await post(luan, `/accounts/${LUAN}/purge`, {
      version: await version(LUAN), confirmUsername: 'luannguyen',
    })).body).toMatchObject({ error: { code: 'CANNOT_MANAGE_SELF' } })
  })
})
