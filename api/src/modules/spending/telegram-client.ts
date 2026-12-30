/**
 * Gọi Telegram Bot API. Địa chỉ gọi và địa chỉ tải file đều chứa mã bot, nên không lỗi nào ở đây mang theo địa chỉ, lỗi
 * gốc hay lời mô tả của Telegram: chỉ có một mã ngắn đủ để tra trong docs/deploy.md mục 21.
 */
import { MAX_PROOF_BYTES } from '../bills/proof-image.js'
import type { IncomingMessage, Reaction } from './spending.model.js'
import { codeOfStatusLine } from './status-line.js'

const API_BASE = 'https://api.telegram.org'
const POLL_SECONDS = 50
const CALL_TIMEOUT_MS = 20_000

export class TelegramError extends Error {
  constructor(readonly code: string, readonly retryAfterSeconds: number | null = null) {
    super(`Gọi Telegram lỗi ${code}.`)
  }
}

export interface TelegramUpdate { updateId: number; message: IncomingMessage | null }

export interface TelegramClient {
  getMe(): Promise<{ username: string; readsAllMessages: boolean }>
  /** Chờ tin mới tối đa 50 giây. Gọi với `offset` là xác nhận đã nhận xong mọi tin trước đó. */
  getUpdates(offset: number | null, signal?: AbortSignal): Promise<TelegramUpdate[]>
  setReaction(chatId: number, messageId: number, reaction: Reaction): Promise<void>
  /** Nhắn chữ thường, trả lời một tin. */
  reply(chatId: number, messageId: number, text: string): Promise<void>
  download(fileId: string): Promise<Buffer>
}

export function parseBotToken(content: string): string {
  const token = content.trim()
  if (!/^\d{6,}:[A-Za-z0-9_-]{30,}$/.test(token)) {
    throw new Error('File mã bot phải chỉ có đúng mã BotFather gửi, dạng 123456789:abc...')
  }
  return token
}

interface ApiReply { ok?: unknown; result?: unknown; error_code?: unknown; parameters?: { retry_after?: unknown } }

export function connectTelegram(token: string, base = API_BASE): TelegramClient {
  // Phần trước dấu hai chấm của mã bot là mã tài khoản của chính bot, không phải bí mật.
  const botId = Number(token.split(':')[0])
  const request = async (path: string, init: RequestInit, timeoutMs: number, signal?: AbortSignal): Promise<{ status: number; bytes: Buffer }> => {
    const timeout = AbortSignal.timeout(timeoutMs)
    try {
      const response = await fetch(`${base}${path}`, {
        ...init, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
      return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()) }
    } catch {
      throw new TelegramError('NO_REPLY')
    }
  }
  const call = async (method: string, body: object, timeoutMs = CALL_TIMEOUT_MS, signal?: AbortSignal): Promise<unknown> => {
    const { status, bytes } = await request(`/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }, timeoutMs, signal)
    let reply: ApiReply | null = null
    try { reply = JSON.parse(bytes.toString()) as ApiReply | null } catch { /* Trang lỗi của cổng trung gian. */ }
    if (reply?.ok === true) return reply.result
    const code = Number(reply?.error_code)
    if (!Number.isInteger(code)) throw new TelegramError(`HTTP_${status}`)
    const wait = Number(reply?.parameters?.retry_after)
    throw new TelegramError(`TELEGRAM_${code}`, Number.isFinite(wait) && wait > 0 ? wait : null)
  }
  return {
    async getMe() {
      const me = await call('getMe', {}) as { username?: unknown; can_read_all_group_messages?: unknown }
      return { username: String(me.username), readsAllMessages: me.can_read_all_group_messages === true }
    },
    async getUpdates(offset, signal) {
      const result = await call('getUpdates', {
        ...(offset === null ? {} : { offset }), timeout: POLL_SECONDS, allowed_updates: ['message', 'edited_message'],
      }, (POLL_SECONDS + 15) * 1000, signal)
      return Array.isArray(result) ? result.flatMap((item) => toUpdate(item, botId) ?? []) : []
    },
    async setReaction(chatId, messageId, reaction) {
      await call('setMessageReaction', { chat_id: chatId, message_id: messageId, reaction: [{ type: 'emoji', emoji: reaction }] })
    },
    async reply(chatId, messageId, text) {
      await call('sendMessage', {
        chat_id: chatId, text, reply_parameters: { message_id: messageId, allow_sending_without_reply: true },
        link_preview_options: { is_disabled: true },
      })
    },
    async download(fileId) {
      const file = await call('getFile', { file_id: fileId }) as { file_path?: unknown; file_size?: unknown }
      if (Number(file.file_size) > MAX_PROOF_BYTES) throw new TelegramError('TOO_LARGE')
      if (typeof file.file_path !== 'string') throw new TelegramError('NO_FILE')
      const { status, bytes } = await request(`/file/bot${token}/${encodeURI(file.file_path)}`, {}, CALL_TIMEOUT_MS)
      if (status !== 200) throw new TelegramError(`HTTP_${status}`)
      if (bytes.length > MAX_PROOF_BYTES) throw new TelegramError('TOO_LARGE')
      return bytes
    },
  }
}

interface RawChat { id?: unknown; type?: unknown; title?: unknown }
interface RawPhoto { file_id?: unknown; width?: unknown; file_size?: unknown }
interface RawMessage {
  message_id?: unknown; date?: unknown; edit_date?: unknown; chat?: RawChat; sender_chat?: RawChat
  from?: { id?: unknown; is_bot?: unknown; first_name?: unknown; last_name?: unknown; username?: unknown }
  text?: unknown; caption?: unknown; media_group_id?: unknown; photo?: unknown
  document?: { file_id?: unknown; mime_type?: unknown }
  reply_to_message?: { message_id?: unknown; forum_topic_created?: unknown; from?: { id?: unknown }; text?: unknown }; external_reply?: unknown
  migrate_to_chat_id?: unknown; migrate_from_chat_id?: unknown
}

const textOf = (value: unknown) => typeof value === 'string' && value ? value : null
const idOf = (value: unknown) => Number.isSafeInteger(value) ? value as number : null

/** Cỡ lớn nhất còn lưu được; mọi cỡ đều quá lớn thì lấy cỡ nhỏ nhất, để vẫn ghi nhận là đã có ảnh. */
function pickPhoto(sizes: unknown): string | null {
  if (!Array.isArray(sizes)) return null
  const bySize = (sizes as RawPhoto[]).toSorted((a, b) => Number(b.width) - Number(a.width))
  const best = bySize.find((size) => !(Number(size.file_size) > MAX_PROOF_BYTES)) ?? bySize.at(-1)
  return textOf(best?.file_id)
}

function toMessage(raw: RawMessage, isEdit: boolean, botId: number): IncomingMessage | null {
  const chatId = idOf(raw.chat?.id)
  const messageId = idOf(raw.message_id)
  const date = idOf(isEdit ? raw.edit_date ?? raw.date : raw.date)
  if (chatId === null || messageId === null || date === null || !['group', 'supergroup'].includes(String(raw.chat?.type))) return null
  const userId = idOf(raw.from?.id)
  // Admin ẩn danh và tin gửi thay mặt kênh có `sender_chat`; `from` khi đó là tài khoản chung của Telegram.
  const isPerson = userId !== null && !raw.sender_chat && raw.from?.is_bot !== true
  const fullName = [raw.from?.first_name, raw.from?.last_name].filter(textOf).join(' ')
  const username = textOf(raw.from?.username)
  const reply = raw.reply_to_message
  // Chỉ tin dòng do chính bot viết: ai cũng chép được một dòng y như vậy.
  const botLine = reply?.from?.id === botId ? textOf(reply.text) : null
  const isImageFile = ['image/jpeg', 'image/png'].includes(String(raw.document?.mime_type))
  return {
    chat: { id: chatId, title: textOf(raw.chat?.title) ?? 'Nhóm không tên' },
    messageId, sentAt: new Date(date * 1000), isEdit,
    from: isPerson ? { id: userId, name: username ? `${fullName} (@${username})`.trim() : fullName } : null,
    anonymousName: isPerson ? null : textOf(raw.sender_chat?.title),
    text: textOf(raw.text) ?? textOf(raw.caption),
    // Trong nhóm có chủ đề, tin nào cũng "trả lời" tin mở chủ đề.
    replyTo: reply && !reply.forum_topic_created ? idOf(reply.message_id) ?? 0 : raw.external_reply ? 0 : null,
    replyToCode: botLine === null ? null : codeOfStatusLine(botLine),
    photoFileId: pickPhoto(raw.photo) ?? (isImageFile ? textOf(raw.document?.file_id) : null),
    mediaGroupId: textOf(raw.media_group_id),
    migratedTo: idOf(raw.migrate_to_chat_id), migratedFrom: idOf(raw.migrate_from_chat_id),
  }
}

/** `message` trống: tin không liên quan, nhưng vẫn phải đi qua để xác nhận. */
export function toUpdate(value: unknown, botId: number): TelegramUpdate | null {
  const raw = value as { update_id?: unknown; message?: RawMessage; edited_message?: RawMessage } | null
  const updateId = idOf(raw?.update_id)
  if (!raw || updateId === null) return null
  const source = raw.message ?? raw.edited_message
  return { updateId, message: source && typeof source === 'object' ? toMessage(source, !raw.message, botId) : null }
}
