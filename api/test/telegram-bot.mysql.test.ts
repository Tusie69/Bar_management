/** Bot chạy thật với MySQL và Telegram giả: cả vòng, tắt rồi bật lại, đứt giữa chừng, hai bot cùng chạy. */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { createBotStore, type BotStore } from '../src/modules/spending/bot-store.js'
import { linkChat, listChats } from '../src/modules/spending/spending.repository.js'
import { runBot } from '../src/modules/spending/telegram-bot.js'
import { connectTelegram } from '../src/modules/spending/telegram-client.js'
import { FAKE_TOKEN, startFakeTelegram, type FakeTelegram } from './support/fake-telegram.js'
import { actor, clearFixture, initializeFixture, resetFixture } from './support/integration-fixture.js'
import { jpegWithLocation } from './support/proof-images.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && process.env.DB_NAME === 'gam21_platform_it_test' ? describe : describe.skip
const chat = { id: -1001234567890, type: 'supergroup', title: 'Nhóm thử' }
const OWNER = { id: 601, is_bot: false, first_name: 'Người duyệt' }
const ACCOUNTANT = { id: 602, is_bot: false, first_name: 'Kế toán' }
const STAFF = { id: 603, is_bot: false, first_name: 'Nhân viên' }

let telegram: FakeTelegram
let messageId: number
const logs: string[] = []

const send = (from: object, over: object) => {
  messageId += 1
  telegram.push({ message: { message_id: messageId, date: 1_900_000_000 + messageId, chat, from, ...over } })
  return messageId
}
const reply = (id: number) => ({ reply_to_message: { message_id: id } })

async function rows<T>(sql: string): Promise<T[]> {
  const [result] = await databasePool.execute<RowDataPacket[]>(sql)
  return result as T[]
}
const statuses = async () => (await rows<{ status: string }>('SELECT status FROM spending_proposals ORDER BY code')).map((row) => row.status)

/** Chạy bot tới khi `done`, rồi tắt như systemd tắt. */
async function runUntil(done: () => boolean | Promise<boolean>, wrap: (store: BotStore) => BotStore = (store) => store) {
  const store = createBotStore()
  const stop = new AbortController()
  const bot = runBot({
    client: connectTelegram(FAKE_TOKEN, telegram.base), store: wrap(store), signal: stop.signal, log: (line) => { logs.push(line) },
    sleep: () => new Promise((resolve) => setTimeout(resolve, 5)),
  })
  try {
    await Promise.race([bot, vi.waitFor(async () => { if (!await done()) throw new Error('chưa xong') }, { timeout: 10_000, interval: 20 })])
  } finally {
    stop.abort()
    await bot.finally(() => store.close())
  }
}
const drained = () => telegram.pending() === 0

mysqlDescribe('Bot Telegram trên MySQL (gam21_platform_it_test only)', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    telegram = await startFakeTelegram()
    messageId = 0
    logs.length = 0
    for (const from of [OWNER, ACCOUNTANT, STAFF]) send(from, { text: 'chào' })
    await runUntil(drained)
    await linkChat(chat.id, actor.venueId)
    for (const from of [OWNER, ACCOUNTANT, STAFF]) send(from, { text: 'chào' })
    await runUntil(drained)
    await databasePool.execute('UPDATE telegram_people SET can_approve = (telegram_user_id = 601), can_pay = (telegram_user_id = 602)')
  })
  afterEach(async () => {
    expect(logs.join()).not.toContain('bi-mat')
    await telegram.close()
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('đề xuất → duyệt → ảnh chuyển khoản: đúng biểu tượng và dòng trạng thái, ảnh đã lưu và đã làm sạch', async () => {
    expect(await listChats()).toEqual([{ chatId: chat.id, title: 'Nhóm thử', venueName: 'Home' }])
    const proposal = send(STAFF, { text: '/đề xuất cọc tiền đồng phục 10 triệu' })
    await runUntil(drained)
    expect(telegram.reactions.get(`${chat.id}/${proposal}`)).toBe('👀')
    const [line] = telegram.sent
    // Người duyệt trả lời dòng bot vừa nhắn, không phải tin đề xuất.
    send(OWNER, { text: '/duyệt', reply_to_message: { message_id: line!.messageId, text: line!.text, from: { id: 123456, is_bot: true } } })
    await runUntil(drained)
    expect(telegram.reactions.get(`${chat.id}/${proposal}`)).toBe('👍')
    telegram.files.set('ck', jpegWithLocation())
    send(ACCOUNTANT, { photo: [{ file_id: 'ck', width: 800 }], ...reply(proposal) })
    await runUntil(async () => (await rows('SELECT 1 FROM spending_receipts WHERE image IS NOT NULL')).length === 1)
    expect(telegram.reactions.get(`${chat.id}/${proposal}`)).toBe('🎉')
    expect(telegram.sent.map(({ target, text }) => [target, text])).toEqual(['Chờ duyệt', 'Đã duyệt', 'Đã chi'].map((status) =>
      [`${chat.id}/${proposal}`, `Số 1 · cọc tiền đồng phục 10 triệu đang ở trạng thái: ${status}.`]))
    expect(await statuses()).toEqual(['PAID'])
    const [receipt] = await rows<{ image: Buffer; content_type: string; byte_size: number; next_attempt_at: null }>('SELECT * FROM spending_receipts')
    expect(receipt).toMatchObject({ content_type: 'image/jpeg', byte_size: receipt!.image.length, next_attempt_at: null })
    expect(receipt!.image.includes('GPS')).toBe(false)
    expect((await rows<{ last_ok_at: Date | null }>('SELECT last_ok_at FROM telegram_state'))[0]!.last_ok_at).not.toBeNull()
  })

  it('tắt bot, gửi ba tin, bật lại: đủ ba tin, mỗi tin một lần', async () => {
    for (const text of ['/đề xuất một 1tr', '/đề xuất hai 2tr', '/đề xuất ba 3tr']) send(STAFF, { text })
    expect(await statuses()).toEqual([])
    await runUntil(drained)
    expect(await rows('SELECT code, content FROM spending_proposals ORDER BY code'))
      .toEqual([{ code: 1, content: 'một 1tr' }, { code: 2, content: 'hai 2tr' }, { code: 3, content: 'ba 3tr' }])
  })

  it('đứt ngay sau khi ghi xong mà chưa kịp biết kết quả: chạy lại không ghi hai lần', async () => {
    const proposal = send(STAFF, { text: '/đề xuất một 1tr' })
    send(OWNER, { text: '/duyệt', ...reply(proposal) })
    let cuts = 2
    await runUntil(drained, (store) => ({ ...store, handle: async (update) => {
      const effect = await store.handle(update)
      if (cuts > 0) { cuts -= 1; throw Object.assign(new Error('x'), { code: 'PROTOCOL_CONNECTION_LOST' }) }
      return effect
    } }))
    expect(cuts).toBe(0)
    expect(await rows('SELECT status, version FROM spending_proposals')).toEqual([{ status: 'APPROVED', version: 2 }])
    expect(await rows("SELECT kind FROM spending_events ORDER BY id")).toEqual([{ kind: 'PROPOSED' }, { kind: 'APPROVED' }])
  })

  it('tải ảnh hỏng: vẫn đã chi, hẹn thử lại; đến lượt thì tải được', async () => {
    const proposal = send(STAFF, { text: '/đề xuất một 1tr' })
    telegram.files.set('ck', jpegWithLocation())
    telegram.fail('file', null)
    send(ACCOUNTANT, { photo: [{ file_id: 'ck', width: 800 }], ...reply(proposal) })
    await runUntil(async () => (await rows('SELECT 1 FROM spending_receipts WHERE attempts = 1')).length === 1)
    expect(await statuses()).toEqual(['PAID'])
    expect(await rows('SELECT image, last_code, next_attempt_at > UTC_TIMESTAMP(3) AS later FROM spending_receipts'))
      .toEqual([{ image: null, last_code: 'NO_REPLY', later: '1' }])
    await databasePool.execute('UPDATE spending_receipts SET next_attempt_at = UTC_TIMESTAMP(3)')
    await runUntil(async () => (await rows('SELECT 1 FROM spending_receipts WHERE image IS NOT NULL')).length === 1)
  })

  it('chỉ một bot được chạy trên một database', async () => {
    const first = createBotStore()
    const second = createBotStore()
    try {
      await first.readOffset()
      await expect(second.readOffset()).rejects.toThrow('khác đang chạy')
      first.close()
      await vi.waitFor(() => second.readOffset(), { timeout: 8000 })
    } finally {
      first.close()
      second.close()
    }
  }, 20_000)

  it('vị trí đọc quá hai ngày thì hỏi lại từ đầu, vì Telegram có thể đã đếm lại mã tin', async () => {
    const store = createBotStore()
    try {
      expect(await store.readOffset()).toBeGreaterThan(0)
      await databasePool.execute('UPDATE telegram_state SET last_update_at = UTC_TIMESTAMP(3) - INTERVAL 49 HOUR')
      expect(await store.readOffset()).toBeNull()
    } finally {
      store.close()
    }
  })
})
