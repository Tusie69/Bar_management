/**
 * Gửi báo cáo cuối ca vào nhóm Zalo rồi thoát. Chạy theo `21gam-zalo-report.timer`, hoặc gọi tay:
 *   node dist/modules/zalo-report/zalo-report.cli.js                               gửi ca vừa chốt nếu đang trong giờ gửi
 *   node dist/modules/zalo-report/zalo-report.cli.js --preview [YYYY-MM-DD]        chỉ in tin của ba quán, không gửi
 *   node dist/modules/zalo-report/zalo-report.cli.js --resend YYYY-MM-DD --venue 11  gửi lại một ngày của một quán
 *   node dist/modules/zalo-report/zalo-report.cli.js --find-chat                   in mã các nhóm vừa nhắn cho bot
 */
import { readFile } from 'node:fs/promises'

import '../../config/env.js'
import { committedReadPool, databasePool } from '../../database/pool.js'
import { applicationNow } from '../../time/application-clock.js'
import { VENUES } from '../sheet-report/settings.js'
import { parseCommand } from './command.js'
import { buildMessage } from './message.js'
import { sendReports } from './send.js'
import { closedBusinessDate, isSendingTime, readZaloReportConfig } from './settings.js'
import { loadShiftReport } from './shift-report.js'
import { connectZaloBot, parseBotToken } from './zalo-bot.js'

const FIND_CHAT_MS = 10 * 60_000

async function openBot(tokenFile: string) {
  return connectZaloBot(parseBotToken(await readFile(tokenFile, 'utf8')))
}

async function preview(businessDate: string, sheetLink: string | null): Promise<void> {
  for (const venue of VENUES) {
    const report = await loadShiftReport(venue, businessDate)
    console.log(`\n--- ${venue.name} ---`)
    console.log(report ? buildMessage(venue.name, report, { resend: false, sheetLink }) : 'Không có dữ liệu, sẽ không gửi.')
  }
}

async function findChat(tokenFile: string): Promise<void> {
  const bot = await openBot(tokenFile)
  console.log('Vào từng nhóm, tag bot hoặc trả lời một tin của bot, và nhắn tên quán. Chờ 10 phút, Ctrl+C để dừng.')
  const deadline = Date.now() + FIND_CHAT_MS
  while (Date.now() < deadline) {
    for (const { chatId, text } of await bot.nextGroupMessages()) {
      console.log(`Nhóm ${chatId}: "${text.replace(/\p{Cc}/gu, ' ').slice(0, 80)}"`)
    }
  }
}

async function main(): Promise<void> {
  const now = applicationNow()
  const command = parseCommand(process.argv.slice(2), closedBusinessDate(now))
  if (command.kind === 'find-chat') {
    const tokenFile = process.env.ZALO_REPORT_TOKEN_FILE?.trim()
    if (!tokenFile) throw new Error('Thiếu ZALO_REPORT_TOKEN_FILE.')
    return findChat(tokenFile)
  }
  const config = readZaloReportConfig(process.env)
  if (command.kind === 'preview') return preview(command.businessDate, config?.sheetLink ?? null)
  if (!config) {
    console.log('Báo cáo Zalo chưa bật (thiếu ZALO_REPORT_TOKEN_FILE và ZALO_REPORT_CHATS).')
    return
  }
  if (command.kind === 'scheduled' && !isSendingTime(now, config.sendAt)) return

  const venues = command.kind === 'resend' ? VENUES.filter((venue) => venue.venueId === command.venueId) : VENUES
  if (command.kind === 'resend' && !config.chats.has(command.venueId)) throw new Error('Quán này chưa khai nhóm Zalo.')
  const results = await sendReports(
    await openBot(config.tokenFile), config, venues, command.businessDate, { force: command.kind === 'resend' },
  )
  for (const result of results) (result.ok ? console.log : console.error)(result.text)
  if (results.some((result) => !result.ok)) process.exitCode = 1
}

try {
  await main()
} catch (error) {
  console.error('Không gửi được báo cáo Zalo.', error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await Promise.all([databasePool.end(), committedReadPool.end()])
}
