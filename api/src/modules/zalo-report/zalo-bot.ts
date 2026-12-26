/**
 * Gọi Zalo Bot API. Địa chỉ gọi chứa Bot Token, nên không lỗi nào ở đây mang theo địa chỉ, lỗi gốc hay lời mô tả của Zalo:
 * chỉ có một mã ngắn đủ để tra trong docs/deploy.md mục 20.
 */
const API_BASE = 'https://bot-api.zaloplatforms.com'
const SEND_TIMEOUT_MS = 20_000
const POLL_SECONDS = 30

/**
 * - `sent`: Zalo đã nhận.
 * - `retry`: chắc chắn Zalo chưa nhận, thử lại được mà không sợ trùng.
 * - `unknown`: đứt giữa chừng, không rõ đã nhận hay chưa.
 * - `rejected`: Zalo từ chối vì cấu hình hoặc hạn mức; thử lại cũng vậy.
 */
export interface SendOutcome { kind: 'sent' | 'retry' | 'unknown' | 'rejected'; code: string }

export interface GroupMessage { chatId: string; text: string }

export interface ZaloBot {
  sendMessage(chatId: string, text: string): Promise<SendOutcome>
  /** Chờ tin mới tối đa 30 giây. Chỉ trả tin trong nhóm. */
  nextGroupMessages(): Promise<GroupMessage[]>
}

/** Lỗi xảy ra trước khi gửi được byte nào. */
const NOT_CONNECTED = new Set([
  'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT',
])
/** 403 trong bảng mã của Zalo Bot là "lỗi hệ thống, thử lại sau", không phải cấm. */
const ZALO_TEMPORARY = new Set([403, 503])

export function parseBotToken(content: string): string {
  const token = content.trim()
  if (!/^\d{6,}:[^\s/?#\u0080-\uffff]{8,}$/.test(token)) {
    throw new Error('File Bot Token phải chỉ có đúng mã Zalo gửi, dạng 123456789:abc...')
  }
  return token
}

interface ApiReply { ok?: unknown; error_code?: unknown; result?: unknown }

export function connectZaloBot(token: string, base = API_BASE): ZaloBot {
  const call = async (method: string, body: object, timeoutMs: number): Promise<{ status: number; reply: ApiReply | null }> => {
    const response = await fetch(`${base}/bot${token}/${method}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const reply = await response.json().catch(() => null) as ApiReply | null
    return { status: response.status, reply: reply !== null && typeof reply === 'object' ? reply : null }
  }
  return {
    async sendMessage(chatId, text) {
      try {
        const { status, reply } = await call('sendMessage', { chat_id: chatId, text }, SEND_TIMEOUT_MS)
        if (reply?.ok === true) return { kind: 'sent', code: 'OK' }
        const zaloCode = Number(reply?.error_code)
        if (!Number.isInteger(zaloCode)) {
          // Không phải câu trả lời của Zalo Bot (cổng trung gian, trang lỗi): 4xx là chưa tới nơi, còn lại thì không rõ.
          return { kind: status >= 400 && status < 500 ? 'rejected' : 'unknown', code: `HTTP_${status}` }
        }
        return { kind: ZALO_TEMPORARY.has(zaloCode) ? 'retry' : 'rejected', code: `ZALO_${zaloCode}` }
      } catch (error) {
        const code = (error as { cause?: { code?: unknown } }).cause?.code
        return typeof code === 'string' && NOT_CONNECTED.has(code)
          ? { kind: 'retry', code } : { kind: 'unknown', code: 'NO_REPLY' }
      }
    },
    async nextGroupMessages() {
      let answer: Awaited<ReturnType<typeof call>>
      try {
        answer = await call('getUpdates', { timeout: String(POLL_SECONDS) }, (POLL_SECONDS + 15) * 1000)
      } catch {
        throw new Error('Không gọi được Zalo.')
      }
      const { status, reply } = answer
      if (reply?.ok !== true) {
        const code = Number(reply?.error_code ?? status)
        if (code === 408) return []
        throw new Error(`Zalo trả lỗi ${code}.`)
      }
      return [reply.result].flat().flatMap((event) => {
        const message = (event as { message?: { text?: unknown; chat?: { id?: unknown; chat_type?: unknown } } } | null)?.message
        return message?.chat?.chat_type === 'GROUP' && typeof message.chat.id === 'string'
          ? [{ chatId: message.chat.id, text: typeof message.text === 'string' ? message.text : '' }] : []
      })
    },
  }
}
