/**
 * Vòng lặp của bot: hỏi tin → ghi database → thả biểu tượng và nhắn dòng trạng thái → tải ảnh.
 *
 * Tin chỉ được xác nhận với Telegram ở lần hỏi sau, khi vị trí đọc đã nằm trong database. Hỏng ở bước nào thì quay lại đọc
 * vị trí từ database, nên không mất tin và không ghi hai lần. Log chỉ có mã lỗi và mã tin, không có nội dung.
 */
import { AppError } from '../../errors/app-error.js'
import { stripImageMetadata } from '../bills/proof-image.js'
import type { BotStore, DueReceipt } from './bot-store.js'
import { FatalBotError, type MessageEffect } from './spending.model.js'
import { TelegramError, type TelegramClient, type TelegramUpdate } from './telegram-client.js'

const MAX_WAIT_MS = 60_000
/** Một tin làm hỏng câu ghi quá số lần này thì bỏ qua, để không chặn mọi tin sau. */
const MAX_BROKEN_TRIES = 3
const MAX_RECEIPT_TRIES = 20
const MAX_RECEIPT_WAIT_MINUTES = 360
/** Tải lại cũng vậy: ảnh quá lớn, hoặc Telegram nói file không dùng được. */
const PERMANENT_FILE_ERRORS = new Set(['TOO_LARGE', 'NO_FILE', 'TELEGRAM_400'])

export interface BotDeps {
  client: TelegramClient
  store: BotStore
  signal: AbortSignal
  log: (line: string) => void
  sleep: (ms: number) => Promise<void>
}

function codeOf(error: unknown): string {
  if (error instanceof TelegramError || error instanceof AppError) return error.code
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : error instanceof Error ? error.name : 'UNKNOWN'
}

/** Lỗi do chính nội dung tin, không phải do database đang hỏng: dữ liệu không hợp lệ (22…), sai ràng buộc (23…), lỗi code. */
function isBrokenUpdate(error: unknown): boolean {
  const { code, sqlState } = error as { code?: unknown; sqlState?: unknown }
  return typeof sqlState === 'string' ? /^2[23]/.test(sqlState) : code === undefined
}

interface PendingAnswer { chatId: number; effect: MessageEffect }

export async function runBot({ client, store, signal, log, sleep }: BotDeps): Promise<void> {
  let failures = 0
  let broken = { updateId: 0, tries: 0 }

  async function record(update: TelegramUpdate, answers: Map<string, PendingAnswer>): Promise<void> {
    try {
      const effect = await store.handle(update)
      // Đọc bù nhiều tin một lượt thì mỗi đề xuất chỉ cần trạng thái cuối cùng.
      if (effect && update.message) {
        const chatId = update.message.chat.id
        answers.set(`${chatId}/${effect.onMessageId}`, { chatId, effect })
      }
    } catch (error) {
      if (!isBrokenUpdate(error)) throw error
      broken = { updateId: update.updateId, tries: broken.updateId === update.updateId ? broken.tries + 1 : 1 }
      if (broken.tries < MAX_BROKEN_TRIES) throw error
      log(`Bỏ qua tin có mã cập nhật ${update.updateId} vì không ghi được: ${codeOf(error)}.`)
      await store.skip(update)
    }
  }

  /** Chỉ thử lại khi Telegram nói rõ là chưa nhận (429). Mất mạng thì tin có thể đã tới, nhắn lại sẽ thành hai dòng. */
  async function tell(failure: string, call: () => Promise<void>): Promise<void> {
    try {
      try {
        await call()
      } catch (error) {
        const wait = error instanceof TelegramError ? error.retryAfterSeconds : null
        // Chờ lâu hơn một phút thì thà thiếu một lần báo còn hơn ngừng nhận tin.
        if (wait === null || wait * 1000 > MAX_WAIT_MS) throw error
        await sleep(wait * 1000)
        await call()
      }
    } catch (error) {
      log(`${failure}: ${codeOf(error)}.`)
    }
  }

  async function answer({ chatId, effect: { onMessageId, reaction, text } }: PendingAnswer): Promise<void> {
    await tell('Không thả được biểu tượng', () => client.setReaction(chatId, onMessageId, reaction))
    await tell('Không nhắn được trạng thái', () => client.reply(chatId, onMessageId, text))
  }

  async function fetchReceipt({ id, fileId, attempts }: DueReceipt): Promise<void> {
    let image
    try {
      image = stripImageMetadata(await client.download(fileId))
    } catch (error) {
      const code = codeOf(error)
      const giveUp = error instanceof AppError || PERMANENT_FILE_ERRORS.has(code) || attempts + 1 >= MAX_RECEIPT_TRIES
      const wait = error instanceof TelegramError && error.retryAfterSeconds !== null
        ? Math.ceil(error.retryAfterSeconds / 60) : Math.min(2 ** attempts, MAX_RECEIPT_WAIT_MINUTES)
      log(`Chưa tải được ảnh chuyển khoản số ${id}: ${code}${giveUp ? ', thôi thử' : ''}.`)
      await store.failReceipt(id, code, giveUp ? null : wait)
      return
    }
    await store.saveReceipt(id, image)
  }

  while (!signal.aborted) {
    try {
      const updates = await client.getUpdates(await store.readOffset(), signal)
      await store.markAlive()
      const answers = new Map<string, PendingAnswer>()
      try {
        for (const update of updates) {
          if (signal.aborted) break
          await record(update, answers)
        }
      } finally {
        for (const pending of answers.values()) await answer(pending)
      }
      for (const receipt of await store.dueReceipts()) {
        if (signal.aborted) break
        await fetchReceipt(receipt)
      }
      failures = 0
    } catch (error) {
      // Dừng bot thì lần hỏi đang chờ bị ngắt: không phải lỗi.
      if (signal.aborted) return
      if (error instanceof FatalBotError) throw error
      const code = codeOf(error)
      if (code === 'TELEGRAM_401' || code === 'TELEGRAM_404') throw new FatalBotError('Mã bot sai hoặc đã bị đổi. Đặt lại file mã bot.')
      const wait = error instanceof TelegramError && error.retryAfterSeconds !== null
        ? error.retryAfterSeconds * 1000 : Math.min(1000 * 2 ** failures, MAX_WAIT_MS)
      failures += 1
      log(`${code === 'TELEGRAM_409' ? 'Có tiến trình khác đang dùng mã bot này' : 'Bot tạm dừng'}: ${code}, thử lại sau ${wait / 1000} giây.`)
      await sleep(wait)
    }
  }
}
