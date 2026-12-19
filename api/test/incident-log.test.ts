import { describe, expect, it } from 'vitest'

import { encodeCursor, maskDigits, parseCursor, parseIncidentBatch } from '../src/modules/operations/incident-log.js'

const now = new Date('2026-12-19T14:00:00.000Z')
const event = (extra: Record<string, unknown> = {}) => ({ ref: 'abcdef12-1', at: 1_000, kind: 'TAP', label: 'Đổi bàn', ...extra })
const parse = (...events: unknown[]) => parseIncidentBatch({ sentAt: 61_000, events }, now)

describe('nhật ký sự cố · dữ liệu gửi lên', () => {
  it('tính giờ theo máy chủ, không tin đồng hồ máy nhân viên', () => {
    expect(parse(event())[0]!.occurredAt.toISOString()).toBe('2026-12-19T13:59:00.000Z')
    // Giờ "tương lai" thì lấy đúng lúc nhận.
    expect(parse(event({ at: 999_999 }))[0]!.occurredAt).toEqual(now)
  })

  it('bỏ query string và che số điện thoại ở mọi trường chữ', () => {
    const [row] = parse(event({
      kind: 'REQUEST', screen: '/guests?q=Lan', path: '/customers?phone=0912345678',
      label: 'Gọi 0912 345 678', message: 'Số +84912345678 trùng', method: 'POST', status: 409,
    }))
    expect(row).toMatchObject({ screen: '/guests', path: '/customers', label: 'Gọi •••', message: 'Số ••• trùng' })
  })

  it('giữ nguyên giờ, số tiền ngắn và mã bàn', () => {
    expect(maskDigits('B12 lúc 21:05, 1.250.000đ')).toBe('B12 lúc 21:05, 1.250.000đ')
  })

  it('cắt chữ quá dài thay vì để INSERT hỏng', () => {
    expect(parse(event({ label: 'ă'.repeat(900) }))[0]!.label).toHaveLength(160)
  })

  it('bỏ dòng đã quá 48 giờ', () => {
    expect(parseIncidentBatch({ sentAt: 48 * 3_600_000 + 1_000, events: [event()] }, now)).toEqual([])
  })

  it.each([
    null, {}, { sentAt: 1, events: [] }, { sentAt: 'x', events: [event()] },
    { sentAt: 1, events: [event({ kind: 'HACK' })] }, { sentAt: 1, events: [event({ ref: 'x y' })] },
    { sentAt: 1, events: Array.from({ length: 51 }, () => event()) },
  ])('từ chối lô sai khuôn %#', (body) => {
    expect(() => parseIncidentBatch(body, now)).toThrow('không hợp lệ')
  })

  it('con trỏ đi-về không mất thông tin', () => {
    expect(parseCursor(encodeCursor({ at: now, id: 7 }))).toEqual({ at: now, id: 7 })
    expect(() => parseCursor('abc')).toThrow()
  })
})
