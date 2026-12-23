import express from 'express'
import request from 'supertest'
import { beforeEach, expect, it, vi } from 'vitest'
import { attachAuthentication } from '../src/auth/authenticated-actor.js'
import { errorHandler } from '../src/middleware/error-handler.js'
import { customerHistoryRouter } from '../src/modules/visits/customer-history.route.js'
import { listAnonymousVisits, listDuplicateCustomers } from '../src/modules/visits/customer-history.repository.js'
import { getCustomerProfile, revealCustomerPhone, searchCustomers } from '../src/modules/visits/customer-directory.repository.js'
import { assertPhoneDisclosureAllowed } from '../src/modules/bookings/phone-rate-limit.js'
import { AppError } from '../src/errors/app-error.js'
import { hasPermission } from '../src/auth/auth.service.js'
vi.mock('../src/auth/auth.service.js', () => ({ hasPermission: vi.fn() }))
vi.mock('../src/auth/auth.middleware.js', async (original) => ({
  ...await original<typeof import('../src/auth/auth.middleware.js')>(),
  requireAuthentication: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireCsrfProtection: (_req: unknown, _res: unknown, next: () => void) => next(),
}))
vi.mock('../src/modules/visits/customer-directory.repository.js', () => ({
  searchCustomers: vi.fn(), getCustomerProfile: vi.fn(), revealCustomerPhone: vi.fn(),
}))
vi.mock('../src/modules/bookings/phone-rate-limit.js', () => ({
  phoneDisclosureLimiter: null, assertPhoneDisclosureAllowed: vi.fn(),
}))
vi.mock('../src/modules/visits/customer-history.repository.js', () => ({
  listAnonymousVisits: vi.fn(), assignAnonymousVisit: vi.fn(), undoAnonymousAssignment: vi.fn(),
  listDuplicateCustomers: vi.fn(), mergeDuplicateCustomers: vi.fn(), dismissDuplicateCustomers: vi.fn(),
}))
const app = express()
app.use(express.json())
app.use((req, _res, next) => {
  attachAuthentication(req, { actor: { organizationId: 1, venueId: 1, userId: 1, membershipId: 1, portal: 'admin' },
    portal: 'admin', username: 'test', displayName: 'Owner', sessionToken: 'test', mustChangePassword: false }); next()
})
app.use(customerHistoryRouter)
app.get('/unrelated', (_req, res) => res.json({ ok: true }))
app.use(errorHandler)
beforeEach(() => { vi.clearAllMocks(); vi.mocked(hasPermission).mockResolvedValue(true) })
it.each(['from=2030-02-30&to=2030-03-01', 'from=2030-02-02&to=2030-02-01', 'from=2020-01-01&to=2030-01-01',
  'from=2030-01-01', 'from=2030-01-01&to=2030-01-02&pageSize=51', 'from=2030-01-01&to=2030-01-02&page=0'])('rejects malformed range %s with 422', async (query) => {
  await request(app).get(`/visits/anonymous?${query}`).expect(422)
  expect(listAnonymousVisits).not.toHaveBeenCalled()
})
it('requires read permission and does not intercept unrelated routes', async () => {
  vi.mocked(hasPermission).mockResolvedValue(false)
  await request(app).get('/customers/duplicates').expect(403)
  await request(app).get('/unrelated').expect(200)
})
it.each(['/visits/1/customer-assignment', '/visits/1/customer-assignment/undo', '/customers/duplicates/merge', '/customers/duplicates/dismiss'])(
  'validates writes %s and refuses permission before processing', async (path) => {
    await request(app).post(path).send({ version: true }).expect(422)
    vi.mocked(hasPermission).mockResolvedValue(false)
    await request(app).post(path).send({}).expect(403)
  })

it('searches the customer directory and trims nothing the repository needs', async () => {
  vi.mocked(searchCustomers).mockResolvedValue([])
  await request(app).get('/customers?q=An').expect(200)
  expect(searchCustomers).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 1 }), 'An', { guestGroup: null, includeSpend: true })
  await request(app).get('/customers').expect(200)
  expect(searchCustomers).toHaveBeenLastCalledWith(expect.anything(), '', { guestGroup: null, includeSpend: true })
})
it.each([`q=${'a'.repeat(121)}`, 'q=one&q=two'])('rejects a malformed search term %s with 422', async (query) => {
  await request(app).get(`/customers?${query}`).expect(422)
  expect(searchCustomers).not.toHaveBeenCalled()
})
it('keeps /customers/duplicates ahead of /customers/:id', async () => {
  vi.mocked(listDuplicateCustomers).mockResolvedValue({ pairs: [], page: 1, pageSize: 20, total: 0, canMerge: true } as never)
  await request(app).get('/customers/duplicates').expect(200)
  expect(getCustomerProfile).not.toHaveBeenCalled()
  expect(listDuplicateCustomers).toHaveBeenCalled()
})
it.each(['0', '-1', 'abc'])('rejects customer id %s with 422', async (id) => {
  await request(app).get(`/customers/${id}`).expect(422)
  expect(getCustomerProfile).not.toHaveBeenCalled()
})
it('refuses the directory without customer.view_masked', async () => {
  vi.mocked(hasPermission).mockResolvedValue(false)
  await request(app).get('/customers?q=An').expect(403)
  await request(app).get('/customers/7').expect(403)
  expect(searchCustomers).not.toHaveBeenCalled()
  expect(getCustomerProfile).not.toHaveBeenCalled()
})

it('reveals a customer phone only with both directory and phone-reveal permissions', async () => {
  vi.mocked(revealCustomerPhone).mockResolvedValue('+84901234567')
  vi.mocked(hasPermission).mockImplementation((_actor, code) => Promise.resolve(code !== 'customer.phone.reveal'))
  await request(app).post('/customers/7/phone:reveal').send({ reason: 'CALLBACK' }).expect(403)
  expect(revealCustomerPhone).not.toHaveBeenCalled()

  vi.mocked(hasPermission).mockImplementation((_actor, code) => Promise.resolve(code !== 'customer.view_masked'))
  await request(app).post('/customers/7/phone:reveal').send({ reason: 'CALLBACK' }).expect(403)
  expect(revealCustomerPhone).not.toHaveBeenCalled()

  vi.mocked(hasPermission).mockResolvedValue(true)
  const response = await request(app).post('/customers/7/phone:reveal').send({ reason: 'CALLBACK' }).expect(200)
  expect(response.body).toEqual({ phoneNumber: '+84901234567' })
  expect(response.headers['cache-control']).toContain('no-store')
  expect(revealCustomerPhone).toHaveBeenCalledWith(expect.objectContaining({ userId: 1 }), 7, 'CALLBACK')
  expect(assertPhoneDisclosureAllowed).toHaveBeenCalledWith(null, 1, 'c7')
})

it('rejects a reveal without a reason or with a bad id, and honours the rate limit', async () => {
  await request(app).post('/customers/7/phone:reveal').send({}).expect(422)
  await request(app).post('/customers/abc/phone:reveal').send({ reason: 'CALLBACK' }).expect(422)
  vi.mocked(assertPhoneDisclosureAllowed).mockImplementation(() => {
    throw new AppError(429, 'PHONE_REVEAL_RATE_LIMITED', 'Đã mở số điện thoại quá nhiều lần.')
  })
  await request(app).post('/customers/7/phone:reveal').send({ reason: 'CALLBACK' }).expect(429)
  expect(revealCustomerPhone).not.toHaveBeenCalled()
})

