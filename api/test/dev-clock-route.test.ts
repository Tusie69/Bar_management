/** Đổi giờ giả lập: mọi vai. Dữ liệu mẫu: vẫn chỉ người có `venue.configure`. */
import express, { type NextFunction, type Request, type Response } from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ isSuperAdmin: false, save: vi.fn(), seed: vi.fn(), reset: vi.fn() }))
const actor = { organizationId: 1, venueId: 1, userId: 5, membershipId: 5 }

vi.mock('../src/auth/auth.middleware.js', () => {
  const pass = (_request: Request, _response: Response, next: NextFunction) => { next() }
  return {
    requireAuthentication: pass,
    requireCsrfProtection: pass,
    requirePermission: () => (_request: Request, response: Response, next: NextFunction) => {
      if (state.isSuperAdmin) next()
      else response.status(403).json({ error: { code: 'PERMISSION_DENIED' } })
    },
  }
})
vi.mock('../src/auth/authenticated-actor.js', () => ({
  getAuthentication: () => ({ displayName: 'Phục vụ (Dev)' }), requireAuthenticatedActor: () => actor,
}))
vi.mock('../src/auth/auth.service.js', () => ({ hasPermission: () => Promise.resolve(state.isSuperAdmin) }))
vi.mock('../src/modules/tables/floor-change-stream.js', () => ({ broadcastVenueEvent: () => Promise.resolve() }))
vi.mock('../src/modules/venues/venue-shift.js', () => ({ getVenueShift: () => Promise.resolve({ cutoffHour: 5 }) }))
vi.mock('../src/modules/dev/dev-clock.repository.js', () => ({
  readDevClock: (canSeedData: boolean) => ({ offsetMs: 0, now: '', canSeedData }), saveDevClock: state.save,
}))
vi.mock('../src/modules/dev/dev-data.repository.js', () => ({
  parseDevScenario: () => 'quiet', seedDevScenario: state.seed, resetDevData: state.reset,
}))

const { devRouter } = await import('../src/modules/dev/dev-clock.route.js')
const app = express().use(express.json()).use('/dev', devRouter)

describe('quyền của đồng hồ Dev', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    state.isSuperAdmin = false
    state.seed.mockResolvedValue({ scenario: 'quiet' })
  })

  it('vai không có venue.configure vẫn đổi được giờ và về giờ thật', async () => {
    for (const body of [{ preset: '23:30' }, { mode: 'real' }]) {
      const response = await request(app).put('/dev/clock').send(body)
      expect(response.status).toBe(200)
      expect(response.body).toMatchObject({ canSeedData: false })
    }
    expect(state.save).toHaveBeenCalledTimes(2)
  })

  it('vai đó không dựng và không xoá được dữ liệu mẫu', async () => {
    expect((await request(app).post('/dev/seed').send({ scenario: 'quiet' })).status).toBe(403)
    expect((await request(app).post('/dev/reset').send({})).status).toBe(403)
    expect(state.seed).not.toHaveBeenCalled()
    expect(state.reset).not.toHaveBeenCalled()
  })

  it('SuperAdmin vẫn dựng được dữ liệu mẫu', async () => {
    state.isSuperAdmin = true
    expect((await request(app).get('/dev/clock')).body).toMatchObject({ canSeedData: true })
    expect((await request(app).post('/dev/seed').send({ scenario: 'quiet' })).status).toBe(200)
  })
})
