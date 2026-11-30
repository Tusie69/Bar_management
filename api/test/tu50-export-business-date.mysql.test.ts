/**
 * TU-50 — `GET /bookings/export` phải tự xác định ngày kinh doanh.
 *
 * Lỗi gốc: endpoint bắt buộc có `?date=` và tin hoàn toàn vào ngày do thiết bị gửi lên. Ngày đó
 * tới từ trạng thái màn hình và đồng hồ của máy Lễ tân, nên sau 00:00 (hoặc khi Lễ tân đang xem
 * trước một ngày khác) tiêu đề in ra một ngày mà server không hề kiểm. Không có chốt nào ở
 * backend để phát hiện.
 *
 * Sau sửa: thiếu `date` nghĩa là "ca đang chạy" và server quy đổi bằng `getBusinessDate` theo
 * mốc cắt của chính địa điểm. Cùng một biến `date` vừa truy vấn booking vừa tạo tiêu đề, nên
 * tiêu đề và dữ liệu không thể lệch nhau. Header `X-Business-Date` nói rõ text là của ngày nào.
 *
 * Các mốc giờ bắt buộc của `getBusinessDate` được kiểm riêng trong `business-date.test.ts` bằng
 * thời điểm truyền tay, không phụ thuộc giờ thực; file này kiểm phần đi dây ở route thật.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { getBusinessDate } from '../src/modules/bookings/business-date.js'
import { getVenueShift } from '../src/modules/venues/venue-shift.js'
import { applicationNow } from '../src/time/application-clock.js'
import { actor, businessDate, clearFixture, initializeFixture, login, resetFixture } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const SHORT_WEEKDAY = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']

/** Tiêu đề mà formatter phải in ra cho một ngày kinh doanh, tính độc lập với code của nó. */
function expectedTitle(date: string): string {
  const [year, month, day] = date.split('-').map(Number)
  const weekday = SHORT_WEEKDAY[new Date(Date.UTC(year!, month! - 1, day, 12)).getUTCDay()]
  return `Danh sách bàn đặt 21Gam ${weekday}, ${day}/${month}`
}

mysqlDescribe('TU-50 ngày kinh doanh của API xuất text', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(clearFixture)

  it('không cần `date`: server tự chọn ngày kinh doanh và nói ra ngày đó', async () => {
    const { agent } = await login()
    const expected = getBusinessDate(applicationNow(), await getVenueShift(actor))

    const response = await agent.get('/api/v1/bookings/export')

    expect(response.status).toBe(200)
    expect(response.headers['x-business-date']).toBe(expected)
    expect(response.headers['content-type']).toContain('text/plain')
    expect(response.text.split('\n')[0]).toBe(expectedTitle(expected))
  })

  it('tiêu đề và dữ liệu luôn dùng chung một ngày kinh doanh', async () => {
    const { agent } = await login()

    const auto = await agent.get('/api/v1/bookings/export')
    const explicit = await agent.get(`/api/v1/bookings/export?date=${businessDate}`)

    // Tiêu đề xuất hiện hai lần trong text (đầu và trước phần thống kê); cả hai phải là ngày
    // trong header, và không được lẫn ngày nào khác.
    for (const response of [auto, explicit]) {
      const date = response.headers['x-business-date']!
      const titles = response.text.match(/Danh sách bàn đặt 21Gam [^\n]+/g) ?? []
      expect(titles).toHaveLength(2)
      expect(new Set(titles)).toEqual(new Set([expectedTitle(date)]))
      expect(response.headers['content-disposition']).toContain(`21gam-bookings-${date}.txt`)
    }
    expect(explicit.headers['x-business-date']).toBe(businessDate)
  })

  it('vẫn đọc đúng ngày được truyền lên, không âm thầm đổi sang ngày hiện tại', async () => {
    const { agent } = await login()

    const response = await agent.get('/api/v1/bookings/export?date=2030-10-20')

    expect(response.status).toBe(200)
    expect(response.headers['x-business-date']).toBe('2030-10-20')
    expect(response.text.split('\n')[0]).toBe(expectedTitle('2030-10-20'))
  })

  it('`date` sai định dạng vẫn bị từ chối, không rơi về ngày hiện tại', async () => {
    const { agent } = await login()

    const response = await agent.get('/api/v1/bookings/export?date=24-10-2030')

    expect(response.status).toBe(400)
    expect((response.body as { error?: { code?: string } }).error?.code).toBe('INVALID_BUSINESS_DATE')
  })
})
