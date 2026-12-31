/** File chi tiết có món của iPOS, qua HTTP thật và MySQL thật. File thử dùng số liệu bịa. */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { parseDetail } from '../src/modules/ipos/detail-file.js'
import { clearFixture, initializeFixture, resetFixture, signInAtPortal } from './support/integration-fixture.js'
import { buildD07, buildDetail, SECRETS, type FakeDetailBill } from './support/ipos-file.js'
import { configureIpos, IPOS_NIGHT, iposBill, iposRange, loadIpos } from './support/ipos-nights.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '') ? describe : describe.skip
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

/** Khớp `iposBill(code, 200_000)`: tiền món 200.000, phí 20.000. */
const detail = (code: string, over: Partial<FakeDetailBill> = {}): FakeDetailBill => ({
  code, out: `${IPOS_NIGHT}T23:15:00`, fee: 20_000,
  lines: [{ name: 'Gin Tonic', quantity: 1, price: 150_000, unit: 'LY' }, { name: 'Bia', quantity: 2, price: 25_000 }], ...over,
})
const home = (bills: FakeDetailBill[], options = {}) => buildDetail([{ id: '900001', name: 'NHÀ', bills }], options)
const parse = (bills: FakeDetailBill[], options = {}) => parseDetail(home(bills, options), '900001')

describe('đọc file chi tiết', () => {
  it('đọc đúng món, giảm giá riêng của món, giảm giá cả bill và bill 0 đồng', () => {
    const bills = parse([
      detail('AAAA11111'),
      detail('AAAA22222', { lines: [{ name: ' Soju  Đào ', quantity: 2, price: 100_000, amount: 180_000 }], fee: 18_000 }),
      detail('AAAA33333', { discount: 50_000, fee: 15_000 }),
      detail('AAAA44444', { discount: 200_000, fee: 0 }),
      detail('AAAA55555', { fee: 0, lines: [{ name: 'Nước lọc', quantity: 3, price: 0 }] }),
    ])
    expect(bills.map(({ shortCode, feeVnd, discountVnd, totalVnd }) => [shortCode, feeVnd, discountVnd, totalVnd])).toEqual([
      ['11111', 20_000, 0, 220_000], ['22222', 18_000, 0, 198_000], ['33333', 15_000, 50_000, 165_000], ['44444', 0, 200_000, 0], ['55555', 0, 0, 0],
    ])
    expect(bills[1]!.lines).toEqual([
      { lineNo: 1, itemCode: '', itemName: 'Soju Đào', groupName: null, unit: null, quantity: 2, unitPriceVnd: 100_000, amountVnd: 180_000 },
    ])
    expect(bills[4]!.lines[0]).toMatchObject({ quantity: 3, amountVnd: 0 })
    expect(bills[0]!.closedAt.toISOString()).toBe(`${IPOS_NIGHT}T16:15:00.000Z`)
    for (const secret of SECRETS) expect(JSON.stringify(bills)).not.toContain(secret)
  })

  it.each([
    ['dòng món đứng trước mọi bill', () => home([detail('AAAA11111')], { orphan: true }), 'IPOS_BAD_VALUE'],
    ['thiếu cột', () => home([detail('AAAA11111')], { dropColumn: 'Thành tiền' }), 'IPOS_COLUMN_MISSING'],
    ['tải nhầm D07', () => buildD07('SHORT', [{ id: '900001', name: 'NHÀ', bills: [iposBill('MA1', 200_000)] }]), 'IPOS_WRONG_REPORT'],
    ['file quán khác', () => buildDetail([{ id: '900002', name: 'KIA', bills: [detail('AAAA11111')] }]), 'IPOS_STORE_MISSING'],
    ['không có bill', () => home([]), 'IPOS_NO_BILLS'],
    ['món cộng lại khác tổng bill', () => home([detail('AAAA11111', { total: 230_000 })]), 'IPOS_LINES_MISMATCH'],
  ])('%s thì từ chối', (_name, bytes, code) => {
    expect(() => parseDetail(bytes(), '900001')).toThrow(expect.objectContaining({ code }))
  })
})

mysqlDescribe('tải file chi tiết (MySQL)', () => {
  let session: Awaited<ReturnType<typeof signInAtPortal>>
  const send = (path: string, bytes: Buffer, csrf = session.csrfToken) => session.agent.post(`/api/v1/accounting/ipos${path}`)
    .set('Origin', env.webOrigin).set('x-csrf-token', csrf).set('Content-Type', XLSX).send(bytes)
  const upload = async (bytes: Buffer) => {
    const preview = await send('/lines/preview', bytes)
    if (preview.status !== 200) return preview
    return send(`/lines?sha256=${(preview.body as { sha256: string }).sha256}`, bytes)
  }
  const codeOf = (response: { body: unknown }) => (response.body as { error?: { code: string } }).error?.code
  const stored = async () => (await databasePool.query<RowDataPacket[]>('SELECT * FROM ipos_bill_lines ORDER BY bill_code, line_no'))[0]
  const night = async () => ((await session.agent.get(`/api/v1/accounting/ipos/nights?from=${iposRange.from}&to=${iposRange.to}`)).body as {
    nights: { night: string; billsWithoutItems: number }[]
  }).nights

  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await configureIpos()
    session = await signInAtPortal('integration_accountant', 'accountant')
  })
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  it('xem trước không ghi; nhập xong thì đêm hết thiếu món; không chữ riêng tư nào được giữ', async () => {
    await loadIpos([iposBill('AAAA11111', 200_000), iposBill('AAAA22222', 200_000), iposBill('KHONG', 0)])
    expect(await night()).toMatchObject([{ night: IPOS_NIGHT, billsWithoutItems: 2 }])
    const bytes = home([detail('AAAA11111'), detail('AAAA22222')])
    const preview = await send('/lines/preview', bytes)
    expect(preview.body).toMatchObject({ bills: 2, lines: 4, totalVnd: 440_000, period: { from: IPOS_NIGHT, to: IPOS_NIGHT }, skippedNight: null })
    expect(await stored()).toEqual([])
    const saved = await upload(bytes)
    expect(saved.status).toBe(201)
    expect((await stored()).map((row) => row.bill_code as string)).toEqual(['AAAA11111', 'AAAA11111', 'AAAA22222', 'AAAA22222'])
    expect(await night()).toMatchObject([{ billsWithoutItems: 0 }])
    const seen = JSON.stringify([preview.body, saved.body, await stored(), (await databasePool.query('SELECT * FROM operation_log'))[0]])
    for (const secret of SECRETS) expect(seen).not.toContain(secret)
  })

  it('hai bill trùng 5 ký tự cuối: khác đêm hoặc khác tiền thì nối đúng, cùng đêm cùng tiền thì từ chối', async () => {
    await loadIpos([
      iposBill('X111111', 200_000), iposBill('Y111111', 200_000, { out: '2026-10-25T23:15:00' }),
      iposBill('X222222', 200_000), iposBill('Y222222', 100_000),
    ])
    const small = detail('Y222222', { fee: 10_000, lines: [{ name: 'Bia', quantity: 4, price: 25_000 }] })
    expect((await upload(home([detail('Y111111', { out: '2026-10-25T23:15:00' }), small]))).status).toBe(201)
    expect([...new Set((await stored()).map((row) => row.bill_code as string))]).toEqual(['Y111111', 'Y222222'])

    await loadIpos([iposBill('X333333', 200_000), iposBill('Y333333', 200_000)])
    expect(codeOf(await upload(home([detail('X333333')])))).toBe('IPOS_BILL_AMBIGUOUS')
    expect(codeOf(await upload(home([detail('X333333'), detail('X333333')])))).toBe('IPOS_BILL_AMBIGUOUS')
  })

  it('chưa có D07: từ chối cả file; nhập lại D07 với tổng khác: món cũ thôi được tính', async () => {
    const response = await upload(home([detail('AAAA11111')]))
    expect(codeOf(response)).toBe('IPOS_BILL_MISSING')
    expect(JSON.stringify(response.body)).toContain('tải D07')
    await loadIpos([iposBill('AAAA11111', 200_000)])
    expect(codeOf(await upload(home([detail('AAAA11111'), detail('AAAA99999')])))).toBe('IPOS_BILL_MISSING')
    expect(await stored()).toEqual([])
    await upload(home([detail('AAAA11111')]))
    await loadIpos([iposBill('AAAA11111', 300_000)])
    expect(await night()).toMatchObject([{ billsWithoutItems: 1 }])
  })

  it('thiếu mã bảo mật hoặc file đã đổi thì không nhập', async () => {
    await loadIpos([iposBill('AAAA11111', 200_000)])
    const bytes = home([detail('AAAA11111')])
    expect((await send('/lines/preview', bytes, 'sai')).status).toBe(403)
    expect(codeOf(await send('/lines', bytes))).toBe('IPOS_PREVIEW_REQUIRED')
    expect(codeOf(await send(`/lines?sha256=${'0'.repeat(64)}`, bytes))).toBe('IPOS_FILE_CHANGED')
    expect(await stored()).toEqual([])
  })
})
