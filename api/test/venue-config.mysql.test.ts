/** Đợt 2 — cấu hình theo quán trên trang Admin: VAT (404), tính năng (001), tài khoản nhận tiền (402), địa chỉ trên bill (403), gọi món (207). Số tài khoản trong file là số giả. */
import { randomUUID } from 'node:crypto'

import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import type { BillView } from '../src/modules/bills/bill.model.js'
import { closeBill, previewBill, readBillView } from '../src/modules/bills/bill.repository.js'
import { getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import { createAndAssignBooking, createWalkIn, getBookingById } from '../src/modules/bookings/booking.repository.js'
import { listAuditEntries } from '../src/modules/operations/audit.repository.js'
import { createWaiterOrder } from '../src/modules/orders/order.repository.js'
import {
  actor, businessDate, clearFixture, initializeFixture, login, loginAtPortal, otherVenueId, resetFixture, seedFixtureAccount,
  signInAtPortal, tableId,
} from './support/integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './support/menu-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

async function rows<T>(sql: string, values: (string | number)[] = []): Promise<(RowDataPacket & T)[]> {
  const [result] = await databasePool.execute<(RowDataPacket & T)[]>(sql, values)
  return result
}

async function put(path: string, body: object, username = 'integration_owner') {
  const session = await login(username)
  return session.agent.put(`/api/v1/settings${path}`)
    .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).send(body)
}

async function settings(username = 'integration_reception'): Promise<Record<string, unknown>> {
  return (await (await login(username)).agent.get('/api/v1/settings')).body as Record<string, unknown>
}

const codeOf = (response: { body: unknown }) => (response.body as { error?: { code: string } }).error?.code

const configLogs = () => rows<{ changes: unknown; actor_user_id: string; venue_id: string }>(
  "SELECT changes, actor_user_id, venue_id FROM operation_log WHERE action = 'VENUE_SETTINGS_UPDATED' ORDER BY id")

/** Bàn có đúng một món 100.000đ. */
async function visitWithOneDrink(): Promise<number> {
  const category = await insertMenuCategory(actor.venueId, 'WHISKY')
  const itemId = await insertMenuItem({
    venueId: actor.venueId, categoryId: category, code: 'GIN', name: 'GIN', station: 'BAR', verifiedByUserId: actor.userId,
  })
  const variantId = await insertMenuVariant({ venueId: actor.venueId, itemId, code: 'GLASS', unit: 'GLASS' })
  const priceId = await insertMenuPrice(actor.venueId, variantId, 100_000)
  const { visitId } = await createWalkIn(actor, { tableIds: [tableId], partySize: 2, businessDate })
  await createWaiterOrder(actor, {
    visitId, lines: [{ variantId, priceId, priceVersion: 1, quantity: 1 }], idempotencyKey: randomUUID(),
  })
  return visitId
}
const issue = (visitId: number): Promise<BillView> => closeBill(actor, { visitId, idempotencyKey: randomUUID() })

const nameVenue = (code: string) => databasePool.execute('UPDATE venues SET code = ? WHERE id = ?', [code, actor.venueId])

mysqlDescribe('Cấu hình theo quán (MySQL)', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  describe('404 — VAT', () => {
    it('đặt 8%: món 100.000đ ra VAT 8% 8.000đ, tổng 108.000đ', async () => {
      const visitId = await visitWithOneDrink()
      expect((await previewBill(actor, visitId)).totalVnd).toBe(110_000)

      const saved = await put('/vat', { vatRateBasisPoints: 800 })
      expect(saved.status, JSON.stringify(saved.body)).toBe(200)
      expect(saved.body).toMatchObject({ vatRateBasisPoints: 800 })

      const bill = await issue(visitId)
      expect(bill).toMatchObject({ subtotalVnd: 100_000, vatRateBasisPoints: 800, vatVnd: 8_000, totalVnd: 108_000 })
      expect(bill.charges.map((charge) => charge.explanation)).toContain('VAT 8%')
    })

    it('bill đã xuất giữ nguyên mức và số tiền sau khi đổi VAT', async () => {
      const issued = await issue(await visitWithOneDrink())
      expect(issued).toMatchObject({ vatRateBasisPoints: 1000, totalVnd: 110_000 })
      expect((await put('/vat', { vatRateBasisPoints: 800 })).status).toBe(200)
      expect(await readBillView(databasePool, actor, issued.id))
        .toMatchObject({ vatRateBasisPoints: 1000, vatVnd: 10_000, totalVnd: 110_000 })
    })

    it('chỉ người có quyền đổi được, và chỉ đổi quán của mình', async () => {
      expect((await put('/vat', { vatRateBasisPoints: 800 }, 'integration_reception')).status).toBe(403)
      expect((await put('/vat', { vatRateBasisPoints: 800 })).status).toBe(200)
      expect((await rows<{ vat_rate_basis_points: number }>(
        'SELECT vat_rate_basis_points FROM venues WHERE id = ?', [otherVenueId]))[0]!.vat_rate_basis_points).toBe(1000)
      expect(await settings()).toMatchObject({ vatRateBasisPoints: 800 })
    })

    it('nhật ký ghi ai đổi, từ mức nào sang mức nào; lưu lại mức cũ thì không ghi', async () => {
      await put('/vat', { vatRateBasisPoints: 800 })
      await put('/vat', { vatRateBasisPoints: 800 })
      const logs = await configLogs()
      expect(logs).toHaveLength(1)
      expect(logs[0]).toMatchObject({
        actor_user_id: '9802', venue_id: String(actor.venueId),
        changes: [{ type: 'vat_rate_basis_points', before: 1000, value: 800, setting: 'VAT: 10% → 8%' }],
      })
      const audit = await listAuditEntries(actor, { limit: 50 })
      expect(JSON.stringify(audit)).toContain('VAT: 10% → 8%')
    })

    it('từ chối mức sai', async () => {
      for (const body of [
        {}, { vatRateBasisPoints: '800' }, { vatRateBasisPoints: 8.5 }, { vatRateBasisPoints: -1 },
        { vatRateBasisPoints: 2001 }, { vatRateBasisPoints: 800, venueId: otherVenueId },
      ]) {
        const response = await put('/vat', body)
        expect([response.status, codeOf(response)], JSON.stringify(body)).toEqual([400, 'INVALID_VAT_RATE'])
      }
    })
  })

  describe('001 — bật/tắt tính năng', () => {
    it.each([['21GAM', false], ['MID9', true], ['BLANK', true]])('%s chưa cấu hình: form nhóm khách %s', async (code, on) => {
      await nameVenue(code)
      expect(await settings()).toMatchObject({ features: { guestMix: on } })
    })

    it('bật ở một quán không đổi quán khác; có nhật ký; lưu lại giá trị cũ thì không ghi', async () => {
      await nameVenue('21GAM')
      expect((await put('/features', { guestMix: true })).body).toMatchObject({ features: { guestMix: true } })
      await put('/features', { guestMix: true })
      expect(await rows('SELECT 1 FROM venue_settings WHERE venue_id <> ?', [actor.venueId])).toEqual([])
      expect((await configLogs()).map((log) => log.changes)).toEqual([[
        { type: 'feature', key: 'guestMix', before: false, value: true, setting: 'Đếm khách theo nhóm: Tắt → Bật' },
      ]])
    })

    it('tắt cờ không làm mất nhóm khách đã lưu, kể cả khi booking được sửa bằng form cũ', async () => {
      await nameVenue('MID9')
      const guestMix = { local: 1, russian: 2, european: 0, asian: 1, foreignUnknown: 0 }
      const booking = await createAndAssignBooking(actor, {
        guestName: 'Khach nhom', partySize: 4, guestMix, tableIds: [tableId], businessDate, sourceCode: 'HOTLINE',
        expectedAt: `${businessDate}T21:00:00+07:00`,
      }, new Date(`${businessDate}T19:00:00+07:00`))
      expect((await put('/features', { guestMix: false })).body).toMatchObject({ features: { guestMix: false } })
      const session = await login()
      const edited = await session.agent.put(`/api/v1/bookings/${booking.id}`)
        .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).set('Idempotency-Key', randomUUID())
        .send({
          version: booking.version, guestName: 'Khach nhom doi ten', partySize: 4, sourceCode: 'HOTLINE', businessDate,
          expectedAt: `${businessDate}T21:00:00+07:00`,
        })
      expect(edited.status, JSON.stringify(edited.body)).toBe(200)
      expect(await getBookingById(actor, booking.id)).toMatchObject({ guestName: 'Khach nhom doi ten', guestMix })
      expect((await put('/features', { guestMix: true })).body).toMatchObject({ features: { guestMix: true } })
    })

    it('text Zalo tách dòng khách Việt / nước ngoài theo đúng cờ này', async () => {
      await nameVenue('MID9')
      expect(await getDailyBookingTextInput(actor, businessDate)).toHaveProperty('splitGuestMix', true)
      await put('/features', { guestMix: false })
      expect(await getDailyBookingTextInput(actor, businessDate)).not.toHaveProperty('splitGuestMix')
      await nameVenue('GAM21')
      await put('/features', { guestMix: true })
      expect(await getDailyBookingTextInput(actor, businessDate)).toHaveProperty('splitGuestMix', true)
    })

    it('từ chối người không có quyền và giá trị sai', async () => {
      expect((await put('/features', { guestMix: true }, 'integration_reception')).status).toBe(403)
      for (const body of [{}, { guestMix: 'true' }, { guestMix: true, social: true }]) {
        expect(codeOf(await put('/features', body)), JSON.stringify(body)).toBe('INVALID_FEATURES')
      }
    })
  })

  describe('402 — tài khoản nhận tiền', () => {
    const fake = {
      bankBin: '970407', accountNumber: '1111000022223', accountName: 'Công ty Thử Nghiệm', venueShortName: 'mid9', isDemo: false,
    }
    const kept = { bankBin: fake.bankBin, accountName: fake.accountName, venueShortName: 'MID9', isDemo: false }
    const account = async (username = 'integration_owner') =>
      (await login(username)).agent.get('/api/v1/settings/payment-account')

    it('chưa khai thì trống, không có số mặc định, coi là DEMO', async () => {
      await nameVenue('MID9')
      expect((await account()).body).toEqual({
        bankBin: null, accountNumberMasked: null, accountName: null, venueShortName: null, defaultShortName: 'MID9', isDemo: true,
      })
    })

    it('khai xong: đọc lại chỉ thấy số đã che, bill mới có QR đúng tài khoản và tên quán', async () => {
      await nameVenue('MID9')
      const saved = await put('/payment-account', fake)
      expect(saved.status, JSON.stringify(saved.body)).toBe(200)
      expect(JSON.stringify(saved.body)).not.toContain('payment')
      const read = await account()
      expect(read.body).toEqual({
        bankBin: '970407', accountNumberMasked: '•••2223', accountName: 'Công ty Thử Nghiệm', venueShortName: 'MID9',
        defaultShortName: 'MID9', isDemo: false,
      })
      const bill = await issue(await visitWithOneDrink())
      expect(bill.qr!.payload).toContain('0010A000000727')
      expect(bill.qr!.payload).toContain('0113' + fake.accountNumber)
      expect(bill.qr).toMatchObject({
        transferNote: `MID9 ${bill.billCode}`, isDemo: false,
        beneficiary: { bankBin: '970407', accountName: 'CONG TY THU NGHIEM' },
      })
    })

    it('nhật ký che số tài khoản, và ghi cả khi chỉ đổi số', async () => {
      await put('/payment-account', fake)
      await put('/payment-account', { ...kept, accountNumber: '9999000022223' })
      await put('/payment-account', kept)
      const logs = await configLogs()
      expect(logs).toHaveLength(2)
      const text = JSON.stringify([logs, await listAuditEntries(actor, { limit: 50 })])
      expect(text).toContain('•••2223')
      expect(text).not.toContain(fake.accountNumber)
      expect(text).not.toContain('9999000022223')
      expect(JSON.stringify(logs[1]!.changes)).toContain('Số tài khoản: •••2223 → •••2223 (số khác)')
    })

    it('đổi tài khoản: bill đã xuất vẫn hiện đúng tài khoản nằm trong mã QR của nó, kèm nhãn không chuyển tiền', async () => {
      await put('/payment-account', { ...fake, isDemo: true })
      const issued = await issue(await visitWithOneDrink())
      await put('/payment-account', { ...fake, bankBin: '970415', accountNumber: '5555000066667', accountName: 'Tai khoan moi' })
      const again = await readBillView(databasePool, actor, issued.id)
      expect(again.qr!.payload).toBe(issued.qr!.payload)
      expect(again.qr).toMatchObject({
        beneficiary: { bankBin: '970407', accountName: 'CONG TY THU NGHIEM', accountNumber: issued.qr!.beneficiary.accountNumber },
        isDemo: true,
      })
    })

    it('chỉ người có quyền đọc và sửa được; quán khác không bị đụng', async () => {
      expect((await account('integration_reception')).status).toBe(403)
      expect((await put('/payment-account', fake, 'integration_reception')).status).toBe(403)
      expect(JSON.stringify(await settings())).not.toContain('bank')
      await put('/payment-account', fake)
      expect(await rows('SELECT 1 FROM venue_settings WHERE venue_id <> ?', [actor.venueId])).toEqual([])
    })

    it('từ chối giá trị sai; đổi ngân hàng hoặc khai lần đầu thì phải nhập số tài khoản', async () => {
      for (const body of [
        { ...fake, bankBin: '97040' }, { ...fake, accountNumber: '12 34' }, { ...fake, accountNumber: '123' },
        { ...fake, accountName: '***' }, { ...fake, venueShortName: 'QUAN QUA DAI TEN' }, { ...fake, isDemo: 'false' },
        { ...fake, venueId: otherVenueId },
      ]) {
        const response = await put('/payment-account', body)
        expect([response.status, codeOf(response)], JSON.stringify(body)).toEqual([400, 'INVALID_PAYMENT_ACCOUNT'])
      }
      expect(codeOf(await put('/payment-account', kept))).toBe('ACCOUNT_NUMBER_REQUIRED')
      await put('/payment-account', fake)
      expect(codeOf(await put('/payment-account', { ...kept, bankBin: '970415' }))).toBe('ACCOUNT_NUMBER_REQUIRED')
      expect((await put('/payment-account', kept)).status).toBe(200)
    })
  })

  describe('403 — địa chỉ trên bill', () => {
    it('có địa chỉ thì tạm tính, bill và bản in lại đều mang; xoá thì hết', async () => {
      const visitId = await visitWithOneDrink()
      expect((await previewBill(actor, visitId)).venueAddress).toBeNull()

      const saved = await put('/invoice', { address: '  Số 1   Đường Thử ' })
      expect(saved.status, JSON.stringify(saved.body)).toBe(200)
      expect(saved.body).toMatchObject({ invoice: { address: 'Số 1 Đường Thử' } })
      expect((await previewBill(actor, visitId)).venueAddress).toBe('Số 1 Đường Thử')
      const bill = await issue(visitId)
      expect(bill.venueAddress).toBe('Số 1 Đường Thử')
      expect((await readBillView(databasePool, actor, bill.id)).venueAddress).toBe('Số 1 Đường Thử')

      expect((await put('/invoice', { address: ' ' })).body).toMatchObject({ invoice: { address: '' } })
      expect((await readBillView(databasePool, actor, bill.id)).venueAddress).toBeNull()
    })

    it('chỉ người có quyền sửa, quán khác không đổi, có nhật ký', async () => {
      expect((await put('/invoice', { address: 'Số 1' }, 'integration_reception')).status).toBe(403)
      await put('/invoice', { address: 'Số 1' })
      await put('/invoice', { address: 'Số 1' })
      expect(await rows('SELECT 1 FROM venue_settings WHERE venue_id <> ?', [actor.venueId])).toEqual([])
      expect((await configLogs()).map((log) => log.changes)).toEqual([[
        { type: 'invoice', key: 'address', before: '', value: 'Số 1', setting: 'Địa chỉ trên bill: (trống) → Số 1' },
      ]])
    })

    it('từ chối giá trị sai', async () => {
      for (const body of [{}, { address: null }, { address: 'x'.repeat(121) }, { address: 'Số 1', logo: 'x' }]) {
        expect(codeOf(await put('/invoice', body)), JSON.stringify(body)).toBe('INVALID_INVOICE')
      }
    })
  })

  describe('207 — nhóm mở sẵn và ghi chú nhanh', () => {
    const unset = { defaultCategoryCode: null, quickNotes: null }
    const category = async (venueId: number, code: string, isActive = 1) =>
      rows('INSERT INTO menu_categories (venue_id, code, name, display_order, is_active) VALUES (?, ?, ?, 9, ?)',
        [venueId, code, `Nhom ${code}`, isActive])
    const options = async (username = 'integration_owner') =>
      (await login(username)).agent.get('/api/v1/settings/ordering-categories')

    it('chưa cấu hình thì trả null để web giữ cách cũ; đặt rồi thì mọi vai đọc được; bỏ được', async () => {
      expect(await settings()).toMatchObject({ ordering: unset })
      await category(actor.venueId, 'CFG_BEER')
      const ordering = { defaultCategoryCode: 'CFG_BEER', quickNotes: { BAR: ['Ít đá', 'Ly lạnh'], KITCHEN: [] } }
      const saved = await put('/ordering', ordering)
      expect(saved.status, JSON.stringify(saved.body)).toBe(200)
      expect(saved.body).toMatchObject({ ordering })
      expect((await (await login('integration_reception')).agent.get('/api/v1/settings')).body).toMatchObject({ ordering })
      expect(await rows('SELECT 1 FROM venue_settings WHERE venue_id <> ?', [actor.venueId])).toEqual([])
      expect((await put('/ordering', unset)).body).toMatchObject({ ordering: unset })
    })

    it('danh sách nhóm để chọn chỉ có nhóm đang bật của quán mình, chỉ người cấu hình đọc được', async () => {
      await category(actor.venueId, 'CFG_ON')
      await category(actor.venueId, 'CFG_OFF', 0)
      await category(otherVenueId, 'CFG_OTHER')
      const codes = ((await options()).body as { code: string }[]).map((row) => row.code)
      expect(codes).toContain('CFG_ON')
      expect(codes).not.toContain('CFG_OFF')
      expect(codes).not.toContain('CFG_OTHER')
      expect((await options('integration_reception')).status).toBe(403)
    })

    it('từ chối nhóm của quán khác, nhóm đã tắt, người không có quyền và ghi chú sai', async () => {
      await category(actor.venueId, 'CFG_OFF', 0)
      await category(otherVenueId, 'CFG_OTHER')
      for (const defaultCategoryCode of ['CFG_OFF', 'CFG_OTHER', 'KHONG_CO']) {
        expect(codeOf(await put('/ordering', { ...unset, defaultCategoryCode }))).toBe('MENU_CATEGORY_NOT_FOUND')
      }
      expect((await put('/ordering', unset, 'integration_reception')).status).toBe(403)
      for (const BAR of [[''], ['a · b'], ['Ít đá', 'ít đá'], ['x'.repeat(31)], Array.from({ length: 13 }, (_, i) => `n${i}`), 'Ít đá']) {
        const response = await put('/ordering', { ...unset, quickNotes: { BAR, KITCHEN: [] } })
        expect(codeOf(response), JSON.stringify(BAR)).toBe('INVALID_ORDERING')
      }
    })

    it('nhật ký ghi nhóm và ghi chú trước, sau; lưu lại y cũ thì không ghi', async () => {
      await category(actor.venueId, 'CFG_BEER')
      const ordering = { defaultCategoryCode: 'CFG_BEER', quickNotes: { BAR: ['Ly lạnh'], KITCHEN: [] } }
      await put('/ordering', ordering)
      await put('/ordering', ordering)
      const logs = await configLogs()
      expect(logs).toHaveLength(1)
      const text = JSON.stringify(logs[0]!.changes)
      expect(text).toContain('Nhóm mở sẵn: Mặc định → CFG_BEER')
      expect(text).toContain('Ghi chú nhanh: Mặc định → Bar: Ly lạnh; Bếp: không có')
    })
  })

  describe('quyền venue.settings.manage — Chủ quán và Admin (chốt 24/12/2026)', () => {
    const sections: [string, object, string][] = [
      ['/vat', { vatRateBasisPoints: 800 }, 'VAT'],
      ['/features', { guestMix: true }, 'Đếm khách theo nhóm'],
      ['/invoice', { address: 'Số 1' }, 'Địa chỉ trên bill'],
      ['/ordering', { defaultCategoryCode: null, quickNotes: { BAR: ['Ly lạnh'], KITCHEN: [] } }, 'Ghi chú nhanh'],
      ['/payment-account', {
        bankBin: '970407', accountNumber: '1111000022223', accountName: 'CONG TY THU', venueShortName: 'THU', isDemo: true,
      }, 'Số tài khoản'],
    ]
    const reads = ['/payment-account', '/ordering-categories']
    type Portal = Parameters<typeof signInAtPortal>[1]
    type Session = Awaited<ReturnType<typeof signInAtPortal>>
    const send = (session: Session, path: string, body: object) => session.agent.put(`/api/v1/settings${path}`)
      .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken).send(body)

    async function admin(id: number, accessLevel: 'WRITE' | 'READ_ONLY', venueId = actor.venueId): Promise<string> {
      const username = `cfg_admin_${id}`
      await seedFixtureAccount(id, username, 'ADMIN', venueId)
      await databasePool.execute('UPDATE membership_roles SET access_level = ? WHERE membership_id = ?', [accessLevel, id])
      return username
    }

    it('chỉ vai Chủ quán và Admin được cấp; venue.configure vẫn của riêng Chủ quán', async () => {
      const grants = await rows<{ permission: string; role: string }>(
        `SELECT p.code AS permission, r.code AS role FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
         WHERE p.code IN ('venue.configure', 'venue.settings.manage') ORDER BY p.code, r.code`)
      expect(grants).toEqual([
        { permission: 'venue.configure', role: 'OWNER' },
        { permission: 'venue.settings.manage', role: 'ADMIN' },
        { permission: 'venue.settings.manage', role: 'OWNER' },
      ])
    })

    it('Admin sửa được cả năm mục ở quán mình; nhật ký ghi đúng Admin đó', async () => {
      const session = await signInAtPortal(await admin(9811, 'WRITE'), 'admin')
      for (const [path, body, label] of sections) {
        const response = await send(session, path, body)
        expect(response.status, `${path} ${JSON.stringify(response.body)}`).toBe(200)
        const last = (await configLogs()).at(-1)!
        expect(last).toMatchObject({ actor_user_id: '9811', venue_id: String(actor.venueId) })
        expect(JSON.stringify(last.changes)).toContain(label)
      }
      expect(await configLogs()).toHaveLength(sections.length)
      for (const path of reads) expect((await session.agent.get(`/api/v1/settings${path}`)).status, path).toBe(200)
      expect(JSON.stringify((await session.agent.get('/api/v1/settings/payment-account')).body)).not.toContain('1111000022223')
    })

    it('Admin không sửa được cấu hình cũ', async () => {
      const session = await signInAtPortal(await admin(9811, 'WRITE'), 'admin')
      const before = await settings()
      const response = await send(session, '', {
        quickTimes: ['21:00'], upcomingMinutes: 99, noShowMinutes: 99,
        businessDayStartLocal: '18:00', businessDayCutoffLocal: '05:00',
      })
      expect([response.status, codeOf(response)]).toEqual([403, 'PERMISSION_DENIED'])
      expect(await settings()).toEqual(before)
    })

    it('Admin của quán khác không vào được quán này; phiên đang mở mất quyền ngay khi bị gỡ khỏi quán', async () => {
      const stranger = await loginAtPortal(await admin(9812, 'WRITE', otherVenueId), 'admin')
      expect(stranger.status).toBe(403)

      const session = await signInAtPortal(await admin(9811, 'WRITE'), 'admin')
      await databasePool.execute('UPDATE membership_roles SET venue_id = ? WHERE membership_id = 9811', [otherVenueId])
      for (const [path, body] of sections) {
        expect([401, 403], path).toContain((await send(session, path, body)).status)
      }
      expect(await rows('SELECT 1 FROM venue_settings')).toEqual([])
      expect(await configLogs()).toEqual([])
    })

    it('Admin sửa quán mình thì quán khác không đổi', async () => {
      const session = await signInAtPortal(await admin(9811, 'WRITE'), 'admin')
      for (const [path, body] of sections) {
        await send(session, path, body)
        expect((await send(session, path, { ...body, venueId: otherVenueId })).status, path).toBe(400)
      }
      expect(await rows('SELECT 1 FROM venue_settings WHERE venue_id <> ?', [actor.venueId])).toEqual([])
      expect(await rows('SELECT vat_rate_basis_points AS vat FROM venues WHERE id <> ?', [actor.venueId]))
        .toEqual([{ vat: 1000 }, { vat: 1000 }])
    })

    it.each<[string, string, Portal]>([
      ['Admin chỉ xem', 'READ_ONLY', 'admin'],
      ['Lễ tân', 'RECEPTIONIST', 'receptionist'],
      ['Chăm sóc khách', 'CUSTOMER_CARE', 'customer-care'],
      ['Thu ngân', 'CASHIER', 'cashier'],
      ['Phục vụ', 'WAITER', 'waiter'],
      ['Bartender', 'BAR', 'preparation'],
      ['Đầu bếp', 'KITCHEN', 'preparation'],
    ])('%s không sửa được, cũng không đọc được tài khoản nhận tiền kể cả dạng che', async (_name, role, portal) => {
      let username = 'cfg_staff'
      if (role === 'READ_ONLY') username = await admin(9813, 'READ_ONLY')
      else await seedFixtureAccount(9813, username, role)
      const session = await signInAtPortal(username, portal)
      for (const [path, body] of sections) expect((await send(session, path, body)).status, path).toBe(403)
      for (const path of reads) expect((await session.agent.get(`/api/v1/settings${path}`)).status, path).toBe(403)
      expect(await configLogs()).toEqual([])
    })
  })
})
