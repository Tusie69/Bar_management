import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'

import type { DailyRow } from '../src/modules/sheet-report/daily-rows.js'
import { parseCommand } from '../src/modules/zalo-report/command.js'
import { buildMessage } from '../src/modules/zalo-report/message.js'
import { closedBusinessDate, isSendingTime, readZaloReportConfig } from '../src/modules/zalo-report/settings.js'
import type { ShiftReport } from '../src/modules/zalo-report/shift-report.js'
import { connectZaloBot, parseBotToken } from '../src/modules/zalo-report/zalo-bot.js'

const TOKEN = '123456789:bi-mat-khong-duoc-lo'
const daily: DailyRow = {
  businessDate: '2026-12-26', revenue: 45_200_000, bills: 18, marketingBills: 12, marketingRevenue: 30_000_000,
  shareholderBills: 4, shareholderRevenue: 12_200_000, staffBills: 2, staffRevenue: 3_000_000, guests: 74,
  bookingGuests: 40, walkInGuests: 20, shareholderGuests: 10, staffGuests: 4, earlyGuests: 30, lateGuests: 44,
  returningGuests: 15, newGuests: 25, localGuests: 51, foreignGuests: 23, asianGuests: 10, europeanGuests: 8,
  russianGuests: 5, foreignRevenue: 16_100_000, check: '',
}
const none = { count: 0, amountVnd: 0 }
const report = (values: Partial<ShiftReport> = {}, day: Partial<DailyRow> = {}): ShiftReport => ({
  daily: { ...daily, ...day }, unclassifiedGuests: 0, unpaid: none, unbilled: none, voided: none, refunded: none, mismatchedBills: 0, ...values,
})
const plain = { resend: false, sheetLink: null }

describe('nội dung tin', () => {
  it('đúng tên dòng và thứ tự của mẫu', () => {
    expect(buildMessage('MID9', report({ unpaid: { count: 1, amountVnd: 1_200_000 } }),
      { resend: false, sheetLink: 'https://docs.google.com/spreadsheets/d/x' })).toBe([
      'BÁO CÁO CA 26/12 - MID9',
      'Tổng doanh thu: 45.200.000đ',
      'Tổng khách thực tế: 74',
      'Tổng Bill thực tế: 18',
      'Chi tiêu TB/Khách hàng: 610.811đ',
      'Bill MKT (wk/hl/page): 12',
      'Doanh thu MKT (wk/hl/page): 30.000.000đ',
      'Bill CĐT: 4',
      'Doanh thu CĐT: 12.200.000đ',
      'Bill NV: 2',
      'Doanh thu NV: 3.000.000đ',
      'Khách sớm: 30',
      'Khách muộn: 44',
      'Khách quen (O): 15',
      'Khách lạ (N): 25',
      'Khách NNN: 23',
      'NNN Âu: 8',
      'NNN Nga: 5',
      'NNN Á: 10',
      'Doanh thu NNN: 16.100.000đ',
      'Chi tiêu TB NNN: 700.000đ',
      'Local: 51',
      'Doanh thu Local (gồm khách chưa phân loại): 29.100.000đ',
      'Review: –',
      'Lưu ý: 1 bill chưa thu (1.200.000đ)',
      'Chi tiết: https://docs.google.com/spreadsheets/d/x',
    ].join('\n'))
  })

  it('chưa có bill thì nói rõ; không có dữ liệu là "–", không phải 0', () => {
    const text = buildMessage('Blank', report({}, {
      revenue: null, bills: null, marketingBills: null, marketingRevenue: null, foreignRevenue: null, localGuests: null, foreignGuests: null,
    }), plain)
    for (const line of ['Tổng doanh thu: Chưa có bill trên app', 'Tổng khách thực tế: 74', 'Tổng Bill thực tế: –', 'Chi tiêu TB/Khách hàng: –',
      'Doanh thu MKT (wk/hl/page): –', 'Chi tiêu TB NNN: –', 'Local: –', 'Doanh thu Local (gồm khách chưa phân loại): –']) {
      expect(text.split('\n')).toContain(line)
    }
    expect(text).not.toContain('Lưu ý')
    expect(text).not.toMatch(/NaN|Infinity|null/)
  })

  it('có bill mà không có khách NNN: không chia cho 0, Local là toàn bộ doanh thu', () => {
    const lines = buildMessage('21GAM', report({}, { guests: 0, foreignGuests: 0, foreignRevenue: 0 }), plain).split('\n')
    expect(lines).toContain('Chi tiêu TB/Khách hàng: –')
    expect(lines).toContain('Chi tiêu TB NNN: –')
    expect(lines).toContain('Doanh thu NNN: 0đ')
    expect(lines).toContain('Doanh thu Local (gồm khách chưa phân loại): 45.200.000đ')
  })

  it('nhãn gửi lại và mọi cảnh báo', () => {
    const text = buildMessage('21GAM', report({
      unclassifiedGuests: 3, unbilled: { count: 2, amountVnd: 300_000 }, voided: { count: 1, amountVnd: 90_000 }, mismatchedBills: 1,
    }), { resend: true, sheetLink: null })
    expect(text).toContain('(Gửi lại) BÁO CÁO CA 26/12 - 21GAM')
    expect(text).toContain('2 bàn còn món chưa lên bill (khoảng 300.000đ); 1 bill huỷ sau khi thu (90.000đ); 1 bill lệch tiền thu; 3 khách chưa phân loại')
  })
})

describe('cấu hình', () => {
  const env = { ZALO_REPORT_TOKEN_FILE: '/t', ZALO_REPORT_CHATS: '1:a,11:b' }
  it('trống là tắt, đủ thì đọc được', () => {
    expect(readZaloReportConfig({})).toBeNull()
    expect(readZaloReportConfig(env)).toEqual({ tokenFile: '/t', chats: new Map([[1, 'a'], [11, 'b']]), sendAt: '05:10', sheetLink: null })
  })
  it.each([
    { ZALO_REPORT_CHATS: '' }, { ZALO_REPORT_TOKEN_FILE: '' }, { ZALO_REPORT_CHATS: '1:a,11:a' }, { ZALO_REPORT_CHATS: '1:a,1:b' },
    { ZALO_REPORT_CHATS: '2:a' }, { ZALO_REPORT_CHATS: 'a' }, { ZALO_REPORT_SEND_AT: '04:00' }, { ZALO_REPORT_SEND_AT: '5:10' },
    { ZALO_REPORT_SHEET_LINK: 'http://example.com' },
  ])('khai sai thì dừng: %j', (wrong) => { expect(() => readZaloReportConfig({ ...env, ...wrong })).toThrow() })

  it('chỉ gửi từ 05:10 tới 09:00 giờ Việt Nam, cho ca vừa chốt', () => {
    const at = (time: string) => new Date(`2026-12-27T${time}:00+07:00`)
    expect(['05:09', '05:10', '09:00', '09:01', '23:30'].map((time) => isSendingTime(at(time), '05:10')))
      .toEqual([false, true, true, false, false])
    expect(closedBusinessDate(at('05:10'))).toBe('2026-12-26')
    expect(closedBusinessDate(at('04:59'))).toBe('2026-12-25')
  })

  it('lệnh chạy tay', () => {
    expect(parseCommand([], '2026-12-26')).toEqual({ kind: 'scheduled', businessDate: '2026-12-26' })
    expect(parseCommand(['--preview'], '2026-12-26')).toEqual({ kind: 'preview', businessDate: '2026-12-26' })
    expect(parseCommand(['--resend', '2026-12-20', '--venue', '11'], '2026-12-26')).toEqual({ kind: 'resend', businessDate: '2026-12-20', venueId: 11 })
    expect(parseCommand(['--find-chat'], '2026-12-26')).toEqual({ kind: 'find-chat' })
    for (const wrong of [['--resend', '2026-12-20'], ['--resend', '2026-12-27', '--venue', '11'], ['--resend', '2026-12-20', '--venue', '9'], ['--gửi'], ['--preview', '2026-02-30']]) {
      expect(() => parseCommand(wrong, '2026-12-26')).toThrow('Cách dùng')
    }
  })
})

describe('gọi Zalo', () => {
  let server: Server | undefined
  afterEach(() => { server?.closeAllConnections(); server?.close(); server = undefined })
  async function zalo(status: number, body: string | null) {
    server = createServer((request, response) => {
      if (body === null) { request.socket.destroy(); return }
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(body)
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    return connectZaloBot(TOKEN, `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  }

  it.each([
    [200, '{"ok":true,"result":{"message_id":"1"}}', 'sent', 'OK'],
    [200, '{"ok":false,"error_code":401,"description":"x"}', 'rejected', 'ZALO_401'],
    [200, '{"ok":false,"error_code":422}', 'rejected', 'ZALO_422'],
    [200, '{"ok":false,"error_code":429}', 'rejected', 'ZALO_429'],
    [200, '{"ok":false,"error_code":403}', 'retry', 'ZALO_403'],
    [200, '{"ok":false,"error_code":503}', 'retry', 'ZALO_503'],
    [502, '<html>', 'unknown', 'HTTP_502'],
    [404, '<html>', 'rejected', 'HTTP_404'],
    [200, null, 'unknown', 'NO_REPLY'],
  ])('trả %s %s thì là %s', async (status, body, kind, code) => {
    const outcome = await (await zalo(status, body)).sendMessage('g', 'x')
    expect(outcome).toEqual({ kind, code })
    expect(JSON.stringify(outcome)).not.toContain('bi-mat')
  })

  it('không nối được thì chắc chắn chưa gửi', async () => {
    const bot = await zalo(200, '{}')
    await new Promise((resolve) => server!.close(resolve))
    expect(await bot.sendMessage('g', 'x')).toEqual({ kind: 'retry', code: 'ECONNREFUSED' })
    await expect(bot.nextGroupMessages()).rejects.toThrow(/^Không gọi được Zalo\.$/)
  })

  it('tìm nhóm: chỉ lấy tin nhóm, 408 là chưa có tin', async () => {
    const event = (type: string, id: string) => ({ message: { text: 'mid9', chat: { id, chat_type: type } } })
    expect(await (await zalo(200, JSON.stringify({ ok: true, result: event('GROUP', 'zgr-1') }))).nextGroupMessages())
      .toEqual([{ chatId: 'zgr-1', text: 'mid9' }])
    server!.close()
    expect(await (await zalo(200, JSON.stringify({ ok: true, result: event('PRIVATE', 'u') }))).nextGroupMessages()).toEqual([])
    server!.close()
    expect(await (await zalo(200, '{"ok":false,"error_code":408}')).nextGroupMessages()).toEqual([])
  })

  it('đọc file mã: bỏ xuống dòng, từ chối nội dung lạ mà không in ra', () => {
    expect(parseBotToken(`${TOKEN}\n`)).toBe(TOKEN)
    expect(() => parseBotToken('Bot Token: bi-mat')).toThrow(/^(?!.*bi-mat)/)
  })
})
