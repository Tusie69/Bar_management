/**
 * Báo cáo kiểm tra 26/12/2026.
 * P2-05: bản text tải sẵn không kèm SĐT và không ghi nhật ký; chỉ lần bấm Xuất mới ghi.
 * P2-06: thao tác ghi trả `X-Change-Seq` để máy vừa thao tác không làm mới lần thứ hai vì tín hiệu của chính nó.
 */
import { randomUUID } from 'node:crypto'
import type { RowDataPacket } from 'mysql2'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { actor, businessDate, clearFixture, initializeFixture, login, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const phone = '0901234567'

const exportLogs = async () => {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    `SELECT id FROM operation_log WHERE action = 'CUSTOMER_PHONE_EXPORT'`,
  )
  return rows.length
}
const venueSeq = async () => {
  const [rows] = await databasePool.execute<RowDataPacket[]>('SELECT change_seq FROM venues WHERE id = ?', [actor.venueId])
  return Number(rows[0]!.change_seq)
}

mysqlDescribe('Tải sẵn text xuất và số thứ tự thay đổi', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(clearFixture)

  const create = async (key?: string) => {
    const session = await login()
    const call = session.agent.post('/api/v1/bookings/direct')
      .set('Origin', env.webOrigin).set('X-CSRF-Token', session.csrfToken)
    const response = await (key ? call.set('Idempotency-Key', key) : call).send({
      guestName: 'Khach co so', partySize: 2, phoneNumber: phone, sourceCode: 'HOTLINE',
      expectedAt: `${businessDate}T21:00:00+07:00`, businessDate, tableIds: [tableId],
    })
    expect(response.status, response.text).toBe(201)
    return { ...session, response }
  }

  it('tải sẵn: không có SĐT, không ghi nhật ký; bấm Xuất: có SĐT và ghi', async () => {
    const { agent } = await create(randomUUID())

    const preload = await agent.get(`/api/v1/bookings/export?date=${businessDate}&preload=1`)
    expect(preload.status).toBe(200)
    expect(preload.text).toContain('Khach co so')
    expect(preload.text).not.toContain(phone)
    expect(await exportLogs()).toBe(0)

    const exported = await agent.get(`/api/v1/bookings/export?date=${businessDate}`)
    expect(exported.text).toContain(phone)
    expect(await exportLogs()).toBe(1)
  })

  it('thao tác ghi trả đúng số thứ tự của chính nó', async () => {
    const before = await venueSeq()
    const { response } = await create(randomUUID())
    expect(Number(response.headers['x-change-seq'])).toBe(await venueSeq())
    expect(await venueSeq()).toBeGreaterThan(before)
  })

  it('không có mã chống trùng thì không trả số thứ tự', async () => {
    const { response } = await create()
    expect(response.headers['x-change-seq']).toBeUndefined()
  })
})
