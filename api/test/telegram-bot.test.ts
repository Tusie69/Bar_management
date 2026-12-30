import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MAX_PROOF_BYTES } from '../src/modules/bills/proof-image.js'
import { parseCliCommand } from '../src/modules/spending/cli-command.js'
import type { BotStore } from '../src/modules/spending/bot-store.js'
import type { MessageEffect } from '../src/modules/spending/spending.model.js'
import { runBot } from '../src/modules/spending/telegram-bot.js'
import { connectTelegram, parseBotToken, TelegramError, toUpdate, type TelegramUpdate } from '../src/modules/spending/telegram-client.js'
import { FAKE_TOKEN, startFakeTelegram, type FakeTelegram } from './support/fake-telegram.js'
import { jpegWithLocation } from './support/proof-images.js'

let telegram: FakeTelegram
beforeEach(async () => { telegram = await startFakeTelegram() })
afterEach(async () => { await telegram.close() })

const group = { id: -100, type: 'supergroup', title: 'Nhóm thử' }
const person = { id: 5, is_bot: false, first_name: 'An', last_name: 'Bình', username: 'an' }
const raw = (over: object = {}) => ({ message_id: 9, date: 1_900_000_000, chat: group, from: person, text: 'chào', ...over })
const read = (over: object = {}, key = 'message') => toUpdate({ update_id: 1, [key]: raw(over) }, 123456)?.message

describe('đọc tin Telegram', () => {
  it('tin thường, tin sửa', () => {
    expect(read()).toEqual({
      chat: { id: -100, title: 'Nhóm thử' }, messageId: 9, sentAt: new Date(1_900_000_000_000), isEdit: false,
      from: { id: 5, name: 'An Bình (@an)' }, anonymousName: null, text: 'chào', replyTo: null, replyToCode: null, photoFileId: null, mediaGroupId: null,
      migratedTo: null, migratedFrom: null,
    })
    expect(read({ edit_date: 1_900_000_060 }, 'edited_message')).toMatchObject({ isEdit: true, sentAt: new Date(1_900_000_060_000) })
  })

  it('tin riêng, tin kênh, loại khác và dữ liệu lạ: bỏ qua nhưng vẫn có mã để đi tiếp', () => {
    expect(read({ chat: { id: 5, type: 'private' } })).toBeNull()
    expect(read({}, 'channel_post')).toBeNull()
    expect(read({ message_id: 'x' })).toBeNull()
    expect(toUpdate({ update_id: 4 }, 1)).toEqual({ updateId: 4, message: null })
    expect(toUpdate({}, 1)).toBeNull()
    expect(toUpdate(null, 1)).toBeNull()
  })

  it('admin ẩn danh và tin thay mặt kênh không có mã người', () => {
    const anonymous = { id: 1087968824, is_bot: true, first_name: 'Group' }
    expect(read({ from: anonymous, sender_chat: group })).toMatchObject({ from: null, anonymousName: 'Nhóm thử' })
    expect(read({ sender_chat: { id: -5, title: 'Kênh' } })).toMatchObject({ from: null, anonymousName: 'Kênh' })
  })

  it('tin trả lời; trả lời tin ở nhóm khác là "không biết"; tin mở chủ đề không phải tin được trả lời', () => {
    expect(read({ reply_to_message: { message_id: 3 } })).toMatchObject({ replyTo: 3 })
    expect(read({ external_reply: {} })).toMatchObject({ replyTo: 0 })
    expect(read({ reply_to_message: { message_id: 3, forum_topic_created: {} } })).toMatchObject({ replyTo: null })
  })

  it('trả lời dòng bot đã nhắn thì đọc được số đề xuất; tin của người khác chép y như vậy thì không', () => {
    const line = { message_id: 3, text: 'Số 12 · mua đèn 700k đang ở trạng thái: Chờ duyệt.' }
    expect(read({ reply_to_message: { ...line, from: { id: 123456, is_bot: true } } })).toMatchObject({ replyTo: 3, replyToCode: 12 })
    expect(read({ reply_to_message: { ...line, from: { id: 5, is_bot: false } } })).toMatchObject({ replyTo: 3, replyToCode: null })
    expect(read({ reply_to_message: { ...line, from: { id: 777, is_bot: true } } })).toMatchObject({ replyToCode: null })
    expect(read({ reply_to_message: { message_id: 3, text: 'Chưa hiểu lệnh', from: { id: 123456, is_bot: true } } })).toMatchObject({ replyTo: 3, replyToCode: null })
  })

  it('ảnh: chọn cỡ lớn nhất không quá mức lưu được; nhận file JPEG và PNG; chú thích là chữ của tin', () => {
    const photo = [{ file_id: 's', width: 90, file_size: 1000 }, { file_id: 'm', width: 800, file_size: MAX_PROOF_BYTES }, { file_id: 'l', width: 1280, file_size: MAX_PROOF_BYTES + 1 }]
    expect(read({ text: undefined, photo, caption: 'xong', media_group_id: 'g' })).toMatchObject({ photoFileId: 'm', text: 'xong', mediaGroupId: 'g' })
    expect(read({ photo: [photo[2]] })).toMatchObject({ photoFileId: 'l' })
    expect(read({ document: { file_id: 'd', mime_type: 'image/png' } })).toMatchObject({ photoFileId: 'd' })
    expect(read({ document: { file_id: 'd', mime_type: 'application/pdf' } })).toMatchObject({ photoFileId: null })
  })

  it('nhóm đổi mã', () => {
    expect(read({ migrate_to_chat_id: -200 })).toMatchObject({ migratedTo: -200 })
    expect(read({ migrate_from_chat_id: -50 })).toMatchObject({ migratedFrom: -50 })
  })
})

describe('gọi Telegram', () => {
  const client = () => connectTelegram(FAKE_TOKEN, telegram.base)

  it('chỉ xin tin mới và tin sửa; đặt đúng một biểu tượng', async () => {
    telegram.push({ message: raw() })
    expect((await client().getUpdates(null)).map((update) => update.updateId)).toEqual([701])
    expect(telegram.calls[0]!.body).toMatchObject({ allowed_updates: ['message', 'edited_message'] })
    expect(telegram.calls[0]!.body).not.toHaveProperty('offset')
    await client().setReaction(-100, 9, '👀')
    expect(telegram.calls[1]!.body).toEqual({ chat_id: -100, message_id: 9, reaction: [{ type: 'emoji', emoji: '👀' }] })
  })

  it('nhắn một dòng trả lời đúng tin; tin đó đã bị xoá thì vẫn nhắn', async () => {
    await client().reply(-100, 9, 'Số 1 · mua *đèn* <b>')
    expect(telegram.calls[0]).toEqual({ method: 'sendMessage', body: {
      chat_id: -100, text: 'Số 1 · mua *đèn* <b>', reply_parameters: { message_id: 9, allow_sending_without_reply: true },
      link_preview_options: { is_disabled: true },
    } })
  })

  it.each([
    [{ status: 401, body: { ok: false, error_code: 401, description: FAKE_TOKEN } }, 'TELEGRAM_401', null],
    [{ status: 409, body: { ok: false, error_code: 409 } }, 'TELEGRAM_409', null],
    [{ status: 429, body: { ok: false, error_code: 429, parameters: { retry_after: 7 } } }, 'TELEGRAM_429', 7],
    [{ status: 502, body: '<html>' }, 'HTTP_502', null],
    [null, 'NO_REPLY', null],
  ])('lỗi %j chỉ mang mã ngắn', async (reply, code, retryAfter) => {
    for (const [method, call] of [
      ['getUpdates', () => client().getUpdates(1)], ['setMessageReaction', () => client().setReaction(1, 2, '👍')],
      ['sendMessage', () => client().reply(1, 2, 'x')], ['getFile', () => client().download('x')], ['getMe', () => client().getMe()],
    ] as const) {
      telegram.fail(method, reply)
      const error = await call().then(() => null, (reason: unknown) => reason)
      expect(error).toBeInstanceOf(TelegramError)
      expect(error).toMatchObject({ code, retryAfterSeconds: retryAfter })
      expect(`${String((error as Error).stack)}${JSON.stringify(error)}${String((error as Error).cause)}`).not.toContain('bi-mat')
    }
  })

  it('tải ảnh; quá cỡ thì không tải; đứt giữa chừng không lộ địa chỉ', async () => {
    telegram.files.set('a', jpegWithLocation())
    expect(await client().download('a')).toEqual(jpegWithLocation())
    telegram.files.set('to', Buffer.alloc(MAX_PROOF_BYTES + 1))
    await expect(client().download('to')).rejects.toMatchObject({ code: 'TOO_LARGE' })
    expect(telegram.calls.filter((call) => call.method === 'file')).toHaveLength(1)
    telegram.fail('file', null, { status: 404, body: 'x' })
    await expect(client().download('a')).rejects.toMatchObject({ code: 'NO_REPLY' })
    await expect(client().download('a')).rejects.toMatchObject({ code: 'HTTP_404' })
  })

  it('đọc file mã: bỏ xuống dòng, từ chối nội dung lạ mà không in ra', () => {
    expect(parseBotToken(`${FAKE_TOKEN}\n`)).toBe(FAKE_TOKEN)
    expect(() => parseBotToken('Token: bi-mat')).toThrow(/^(?!.*bi-mat)/)
  })
})

/** Kho giả trong bộ nhớ: đủ để kiểm vòng lặp. Kho thật có test MySQL riêng. */
function memoryStore() {
  const handled: number[] = []
  let offset: number | null = null
  const store = {
    readOffset: vi.fn(() => Promise.resolve(offset)),
    markAlive: vi.fn(() => Promise.resolve()),
    handle: vi.fn((update: TelegramUpdate): Promise<MessageEffect | null> => {
      handled.push(update.updateId)
      offset = update.updateId + 1
      return Promise.resolve(update.message ? { reaction: '👀', onMessageId: update.message.messageId, text: `dòng ${update.updateId}` } : null)
    }),
    skip: vi.fn((update: TelegramUpdate) => { offset = update.updateId + 1; return Promise.resolve() }),
    dueReceipts: vi.fn(() => Promise.resolve([] as { id: number; fileId: string; attempts: number }[])),
    saveReceipt: vi.fn(() => Promise.resolve()),
    failReceipt: vi.fn(() => Promise.resolve()),
  } satisfies BotStore
  return { store, handled }
}

describe('vòng lặp của bot', () => {
  const logs: string[] = []
  const waits: number[] = []
  /** Chạy tới khi `done` đúng rồi dừng bot như systemd dừng, hoặc tới khi bot tự dừng. */
  async function run(store: BotStore, done: () => boolean = () => false) {
    logs.length = 0
    waits.length = 0
    const stop = new AbortController()
    const bot = runBot({
      client: connectTelegram(FAKE_TOKEN, telegram.base), store, signal: stop.signal,
      log: (line) => { logs.push(line) },
      sleep: (ms) => { waits.push(ms); return new Promise((resolve) => setTimeout(resolve, 1)) },
    })
    let ended = false
    const outcome = bot.then(() => null, (error: unknown) => error).finally(() => { ended = true })
    try {
      await vi.waitFor(() => { if (!ended && !done()) throw new Error('chưa xong') }, { timeout: 4000, interval: 5 })
    } finally {
      stop.abort()
    }
    const error = await outcome
    expect(`${logs.join('\n')}${String(error)}`).not.toContain('bi-mat')
    return error
  }

  it('ghi từng tin rồi mới xác nhận; mỗi tin một biểu tượng và một dòng trạng thái', async () => {
    const { store, handled } = memoryStore()
    for (const id of [1, 2, 3]) telegram.push({ message: raw({ message_id: id }) })
    await run(store, () => telegram.pending() === 0)
    expect(handled).toEqual([701, 702, 703])
    expect([...telegram.reactions.keys()]).toEqual(['-100/1', '-100/2', '-100/3'])
    expect(telegram.sent.map(({ target, text }) => [target, text])).toEqual([['-100/1', 'dòng 701'], ['-100/2', 'dòng 702'], ['-100/3', 'dòng 703']])
    expect(new Set(telegram.calls.map((call) => call.method))).toEqual(new Set(['getUpdates', 'setMessageReaction', 'sendMessage']))
  })

  it('database hỏng: chờ rồi thử lại đúng tin đó, không bỏ tin', async () => {
    const { store, handled } = memoryStore()
    const down = Object.assign(new Error('x'), { code: 'ECONNREFUSED' })
    for (let i = 0; i < 8; i += 1) store.handle.mockImplementationOnce(() => Promise.reject(down))
    telegram.push({ message: raw({ message_id: 1 }) })
    telegram.push({ message: raw({ message_id: 2 }) })
    await run(store, () => telegram.pending() === 0)
    expect(handled).toEqual([701, 702])
    expect(store.skip).not.toHaveBeenCalled()
    expect(waits.slice(0, 3)).toEqual([1000, 2000, 4000])
    expect(Math.max(...waits)).toBeLessThanOrEqual(60_000)
  })

  it('tin làm hỏng câu ghi thì sau ba lần bỏ qua tin đó, các tin sau vẫn chạy', async () => {
    const { store, handled } = memoryStore()
    const normal = store.handle.getMockImplementation()!
    store.handle.mockImplementation((update) => update.updateId === 701 ? Promise.reject(new TypeError('bi-mat nội dung')) : normal(update))
    telegram.push({ message: raw({ message_id: 1 }) })
    telegram.push({ message: raw({ message_id: 2 }) })
    await run(store, () => telegram.pending() === 0)
    expect(handled).toEqual([702])
    expect(store.handle).toHaveBeenCalledTimes(4)
    expect(logs.join()).toContain('701')
  })

  it('đặt biểu tượng hỏng thì ghi log và đi tiếp; 429 thì chờ đúng số giây rồi đặt lại', async () => {
    const { store } = memoryStore()
    telegram.fail('setMessageReaction', { status: 400, body: { ok: false, error_code: 400 } },
      { status: 429, body: { ok: false, error_code: 429, parameters: { retry_after: 3 } } })
    for (const id of [1, 2]) telegram.push({ message: raw({ message_id: id }) })
    await run(store, () => telegram.reactions.size === 1)
    expect([...telegram.reactions.keys()]).toEqual(['-100/2'])
    // Nhóm không cho biểu tượng thì vẫn có dòng trạng thái.
    expect(telegram.sent.map(({ target }) => target)).toContain('-100/1')
    expect(waits).toEqual([3000])
    expect(logs.join()).toContain('TELEGRAM_400')
  })

  it('đọc bù nhiều tin về cùng một đề xuất thì chỉ nhắn dòng cuối', async () => {
    const { store } = memoryStore()
    const normal = store.handle.getMockImplementation()!
    store.handle.mockImplementation(async (update) => ({ ...(await normal(update))!, onMessageId: 1 }))
    for (const id of [1, 2]) telegram.push({ message: raw({ message_id: id }) })
    await run(store, () => telegram.pending() === 0)
    expect(telegram.sent).toMatchObject([{ target: '-100/1', text: 'dòng 702' }])
  })

  it('nhắn hỏng: 429 thì chờ rồi nhắn lại; không rõ đã tới chưa thì không nhắn lại, để khỏi trùng', async () => {
    const { store } = memoryStore()
    telegram.fail('sendMessage', { status: 429, body: { ok: false, error_code: 429, parameters: { retry_after: 3 } } })
    telegram.push({ message: raw({ message_id: 1 }) })
    await run(store, () => telegram.sent.length === 1)
    expect(waits).toEqual([3000])
    telegram.fail('sendMessage', null)
    for (const id of [2, 3]) telegram.push({ message: raw({ message_id: id }) })
    await run(store, () => telegram.sent.length === 2)
    expect(telegram.sent.map(({ target }) => target)).toEqual(['-100/1', '-100/3'])
    expect(logs.join()).toContain('Không nhắn được trạng thái: NO_REPLY')
  })

  it('hỏi tin gặp 429 thì chờ đúng retry_after; 409, 502 và mất mạng thì chờ rồi hỏi lại', async () => {
    const { store, handled } = memoryStore()
    telegram.fail('getUpdates', { status: 429, body: { ok: false, error_code: 429, parameters: { retry_after: 42 } } },
      { status: 409, body: { ok: false, error_code: 409 } }, { status: 502, body: 'x' }, null)
    telegram.push({ message: raw() })
    await run(store, () => handled.length === 1)
    expect(waits[0]).toBe(42_000)
    expect(waits).toHaveLength(4)
    expect(store.markAlive.mock.calls.length).toBeGreaterThan(0)
    expect(logs.join()).toContain('tiến trình khác')
  })

  it('mã bot sai hoặc đã đổi thì dừng hẳn, để systemd chạy lại với mã mới', async () => {
    const { store } = memoryStore()
    telegram.fail('getUpdates', { status: 401, body: { ok: false, error_code: 401 } })
    const error = await run(store)
    expect(String(error)).toContain('Mã bot')
  })

  it('tải ảnh đến lượt: lưu bản đã làm sạch; hỏng tạm thời thì hẹn lại, hỏng hẳn thì thôi', async () => {
    const { store } = memoryStore()
    telegram.files.set('tot', jpegWithLocation())
    telegram.files.set('khong-phai-anh', Buffer.from('<html>'))
    telegram.files.set('to', Buffer.alloc(MAX_PROOF_BYTES + 1))
    telegram.files.set('dut', jpegWithLocation())
    telegram.fail('file', null)
    store.dueReceipts.mockResolvedValueOnce([{ id: 4, fileId: 'dut', attempts: 2 }, { id: 1, fileId: 'tot', attempts: 0 },
      { id: 2, fileId: 'khong-phai-anh', attempts: 0 }, { id: 3, fileId: 'to', attempts: 0 }, { id: 5, fileId: 'tot', attempts: 0 }])
    await run(store, () => store.saveReceipt.mock.calls.length === 2)
    const [id, image] = store.saveReceipt.mock.calls[0] as unknown as [number, { contentType: string; bytes: Buffer }]
    expect([id, image.contentType, image.bytes.includes('GPS')]).toEqual([1, 'image/jpeg', false])
    expect(store.failReceipt.mock.calls).toEqual([[4, 'NO_REPLY', 4], [2, 'INVALID_PROOF_IMAGE', null], [3, 'TOO_LARGE', null]])
  })
})

describe('lệnh trên máy chủ', () => {
  it('đọc lệnh', () => {
    expect(parseCliCommand(['run'])).toEqual({ kind: 'run' })
    expect(parseCliCommand(['groups'])).toEqual({ kind: 'groups' })
    expect(parseCliCommand(['link', '-1001234567890', '11'])).toEqual({ kind: 'link', chatId: -1001234567890, venueId: 11 })
    for (const wrong of [[], ['link'], ['link', '100', '11'], ['link', '-100', 'mid9'], ['run', 'x'], ['xoá']]) {
      expect(() => parseCliCommand(wrong)).toThrow('Cách dùng')
    }
  })
})

