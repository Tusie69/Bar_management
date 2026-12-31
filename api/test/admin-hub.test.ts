import { beforeEach, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'
import { env } from '../src/config/env.js'
import { reportRouter } from '../src/modules/reports/report.route.js'
import { adminScopes, venueToken } from '../src/auth/admin-hub.js'
import { login, logoutSession } from '../src/auth/auth.service.js'
import { hashSessionToken } from '../src/auth/session-security.js'
import { requireTrustedOrigin } from '../src/auth/auth.middleware.js'
import { authRouter } from '../src/auth/auth.route.js'
import { errorHandler } from '../src/middleware/error-handler.js'
import { combineReports } from '../src/modules/reports/combined-report.js'

const db = vi.hoisted(() => ({
  execute: vi.fn<(sql: string, args: unknown[]) => unknown>(), beginTransaction: vi.fn(), rollback: vi.fn(), commit: vi.fn(), release: vi.fn(),
}))
vi.mock('../src/database/pool.js', () => ({ databasePool: { ...db, getConnection: () => Promise.resolve(db) } }))
vi.mock('../src/auth/password.js', () => ({ verifyPassword: vi.fn(() => Promise.resolve(true)) }))
vi.mock('../src/config/env.js', async importOriginal => {
  const { env } = await importOriginal<typeof import('../src/config/env.js')>()
  return { env: { ...env, adminOrigin: 'https://admin.example.com', organizationId: 1, venueId: 1 } }
})

const app = express()
app.use(express.json(), requireTrustedOrigin, authRouter, reportRouter, errorHandler)
const hubLogin = () => login('owner', 'example', 'admin', undefined, undefined, true)
const inserted = () => db.execute.mock.calls.filter(([sql]) => sql.includes('INSERT INTO auth_sessions'))
beforeEach(() => {
  vi.clearAllMocks()
  db.execute.mockImplementation((sql: string, args: unknown[]) => {
    if (sql.includes('FROM users AS u')) return [[{
      user_id: 8, username: 'owner', user_status: 'ACTIVE', password_hash: 'example',
      membership_id: args[0], membership_status: 'ACTIVE', must_change_password: 0,
    }]]
    if (sql.includes('SELECT 1 FROM venues')) return [args[0] === 1 ? [] : [{}]]
    if (sql.includes('INSERT INTO auth_sessions')) return [{ insertId: args[0] }]
    return [[]]
  })
})

it('chỉ tạo phiên tại cơ sở có quyền, kể cả khi không có quyền tại quán đầu tiên', async () => {
  const result = await hubLogin()
  expect(result.venueIds).toEqual([11, 12])
  expect(result.authentication.actor.venueId).toBe(11)
  expect(inserted().map(([, args]) => args[3])).toEqual(
    adminScopes.slice(1).map(scope => hashSessionToken(venueToken(result.cookieToken, scope))),
  )
  expect(db.commit).toHaveBeenCalledOnce()
})

it('đăng xuất chỉ thu hồi các phiên sinh từ cùng cookie', async () => {
  const result = await hubLogin()
  const tokens: Buffer[] = []
  db.execute.mockImplementation((sql: string, args: unknown[]) => {
    if (sql.includes('SELECT id, membership_id FROM auth_sessions')) {
      tokens.push(args[2] as Buffer)
      if (args[0] !== 1) return [[{ id: args[0], membership_id: args[0] }]]
    }
    return [[]]
  })
  await logoutSession(result.authentication.actor, result.cookieToken)
  expect(tokens).toEqual(adminScopes.map(scope => hashSessionToken(venueToken(result.cookieToken, scope))))
  const updates = db.execute.mock.calls.filter(([sql]) => sql.includes('UPDATE auth_sessions'))
  expect(updates.map(([, args]) => args[0])).toEqual([11, 12])
})

it('huỷ toàn bộ giao dịch nếu tạo phiên cuối thất bại', async () => {
  const run = db.execute.getMockImplementation()!
  db.execute.mockImplementation((sql: string, args: unknown[]) => {
    if (sql.includes('INSERT INTO auth_sessions') && args[0] === 12) throw new Error('offline')
    return run(sql, args)
  })
  await expect(hubLogin()).rejects.toThrow('offline')
  expect(db.rollback).toHaveBeenCalledOnce()
  expect(db.commit).not.toHaveBeenCalled()
})

it('chặn đăng nhập sai cổng hoặc sai origin trước khi tạo phiên', async () => {
  for (const [host, origin, portal] of [
    ['admin.example.com', 'https://admin.example.com', 'cashier'],
    ['admin.example.com', 'http://localhost:5173', 'admin'],
    ['localhost', 'http://localhost:5173', 'admin'],
  ] as const) {
    await request(app).post('/login').set('Host', host).set('Origin', origin)
      .send({ username: 'owner', password: 'example', portal }).expect(403)
  }
  expect(db.execute).not.toHaveBeenCalled()
})

it('từ chối tổng hợp trước khi đọc doanh thu nếu thiếu report.read ở Blank', async () => {
  db.execute.mockImplementation((sql: string, args: unknown[]) => {
    if (sql.includes('FROM auth_sessions AS s')) {
      const id = args.at(-2)
      return [[{
        session_id: id, organization_id: id, membership_id: id, user_id: 8, portal: 'admin',
        membership_status: 'ACTIVE', venue_status: 'ACTIVE', user_status: 'ACTIVE', portal_role_active: 1,
      }]]
    }
    if (sql.includes('SELECT DISTINCT p.code') && args[0] !== 12) return [[{ code: 'report.read' }]]
    return [[]]
  })
  await request(app).get('/business?scope=all&from=2026-12-01&to=2026-12-01')
    .set('Host', 'admin.example.com').set('Cookie', env.session.cookieName + '=test').expect(403)
  expect(db.execute.mock.calls.some(([sql, args]) => sql.includes('SELECT DISTINCT p.code') && args[0] === 12)).toBe(true)
  expect(db.execute.mock.calls.some(([sql]) => sql.includes('FROM bills'))).toBe(false)
})

it('cộng theo ngày, nguồn và tính lại các tỷ lệ từ tổng gốc', () => {
  const reports = [1, 11, 12].map((venueId, i) => {
    const count = i + 1
    const day = { source: 'APP' as const, gap: false, ignoredAppBills: 0, businessDate: '2026-12-01', revenueVnd: 100, paidBills: count, guests: 2 * count, visits: 1,
      guestMix: { local: 0, russian: 0, european: 0, asian: 0, foreignUnknown: 0, unclassified: 2 * count,
        asianCountries: { chinese: 0, indian: 0, japanese: 0, korean: 0, other: 0, unsplit: 0 } } }
    return { venueId, report: {
      range: { from: day.businessDate, to: day.businessDate },
      totals: { ...day, subtotalVnd: 90, vatVnd: 10, tableTurns: 1, outstandingVnd: 20, outstandingBills: 1,
        revenuePerGuestVnd: null, averageBillVnd: null,
        spendBasis: { revenueVnd: 100, guests: 2 * count }, ipos: { bills: 0, revenueVnd: 0, missingNights: 0, pendingNights: 0, ignoredAppBills: 0 } },
      byDate: [day],
      bySource: [{ code: 'A', name: 'A', booked: count + 1, checkedIn: 1, cancelled: 1, noShow: i, arrivalRate: null }],
    } }
  })
  const result = combineReports(reports)
  expect(result.totals).toMatchObject({ revenueVnd: 300, averageBillVnd: 50, revenuePerGuestVnd: 25, outstandingVnd: 60 })
  expect(result.byDate[0]?.paidBills).toBe(6)
  expect(result.bySource[0]?.arrivalRate).toBe(0.5)
  expect(result.byVenue).toHaveLength(3)
})
