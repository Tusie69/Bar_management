/**
 * Bot ghi đề xuất chi từ các nhóm Telegram. Cài đặt: docs/deploy.md mục 21.
 *   node dist/modules/spending/telegram.cli.js run                         chạy liên tục (21gam-telegram-bot.service)
 *   node dist/modules/spending/telegram.cli.js groups                      in các nhóm bot đã thấy
 *   node dist/modules/spending/telegram.cli.js link <mã nhóm> <mã quán>    gắn nhóm vào quán
 */
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

import '../../config/env.js'
import { committedReadPool, databasePool } from '../../database/pool.js'
import { createBotStore } from './bot-store.js'
import { parseCliCommand } from './cli-command.js'
import { linkChat, listChats } from './spending.repository.js'
import { runBot } from './telegram-bot.js'
import { connectTelegram, parseBotToken, TelegramError } from './telegram-client.js'

async function readToken(): Promise<string> {
  const file = process.env.TELEGRAM_TOKEN_FILE?.trim()
  if (!file) throw new Error('Thiếu TELEGRAM_TOKEN_FILE: đường dẫn tới file chứa mã bot.')
  let content: string
  try {
    content = await readFile(file, 'utf8')
  } catch {
    throw new Error(`Không đọc được file mã bot ở ${file}. Kiểm tra file đã có và người dùng gam21 đọc được.`)
  }
  return parseBotToken(content)
}

async function run(): Promise<void> {
  const client = connectTelegram(await readToken())
  const stop = new AbortController()
  for (const name of ['SIGTERM', 'SIGINT'] as const) process.once(name, () => stop.abort())
  try {
    const me = await client.getMe()
    console.log(`Bot @${me.username} đang nhận tin.`)
    if (!me.readsAllMessages) {
      console.error('Group Privacy đang bật nên bot không thấy đủ tin. Tắt trong BotFather rồi mời bot lại vào từng nhóm.')
    }
  } catch (error) {
    // Mất mạng lúc khởi động không phải lý do để dừng; mã sai thì vòng lặp sẽ báo.
    console.error('Chưa hỏi được thông tin bot.', error instanceof TelegramError ? error.code : '')
  }
  const store = createBotStore()
  try {
    await runBot({
      client, store, signal: stop.signal, log: (line) => { console.error(line) },
      sleep: (ms) => delay(ms, undefined, { signal: stop.signal }).catch(() => undefined),
    })
  } finally {
    store.close()
  }
}

async function main(): Promise<void> {
  const command = parseCliCommand(process.argv.slice(2))
  if (command.kind === 'run') return run()
  if (command.kind === 'groups') {
    const chats = await listChats()
    if (!chats.length) console.log('Bot chưa thấy nhóm nào. Mời bot vào nhóm rồi nhắn một tin.')
    for (const chat of chats) console.log(`${chat.chatId}  ${chat.title.replace(/\p{Cc}/gu, ' ')}  →  ${chat.venueName ?? 'chưa gắn quán'}`)
    return
  }
  const { title, venueName, replaced } = await linkChat(command.chatId, command.venueId)
  for (const old of replaced) console.log(`Đã gỡ nhóm "${old}" khỏi ${venueName}.`)
  console.log(`Đã gắn nhóm "${title}" vào ${venueName}.`)
}

try {
  await main()
} catch (error) {
  console.error('Bot Telegram:', error instanceof Error ? error.message : 'lỗi không rõ')
  process.exitCode = 1
} finally {
  await Promise.all([databasePool.end(), committedReadPool.end()])
}
