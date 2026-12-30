/** Máy chủ Telegram giả: giữ tin tới khi bot xác nhận bằng `offset`, ghi lại mọi lời gọi. Không test nào gọi Telegram thật. */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export const FAKE_TOKEN = `123456:${'bi-mat-'.repeat(5)}`

type Json = Record<string, unknown>
export interface Call { method: string; body: Json }

export interface FakeTelegram {
  base: string
  calls: Call[]
  /** Biểu tượng đang nằm trên từng tin, khoá là `nhóm/tin`. */
  reactions: Map<string, string>
  /** Dòng bot đã nhắn: trả lời tin nào, chữ gì. */
  sent: { target: string; messageId: number; text: string }[]
  files: Map<string, Buffer>
  /** Câu trả lời lỗi cho những lần gọi kế tiếp của một method; `null` là đứt kết nối. */
  fail(method: string, ...replies: ({ status: number; body: Json | string } | null)[]): void
  push(update: Json): number
  pending(): number
  close(): Promise<void>
}

export async function startFakeTelegram(): Promise<FakeTelegram> {
  const calls: Call[] = []
  const reactions = new Map<string, string>()
  const sent: FakeTelegram['sent'] = []
  const files = new Map<string, Buffer>()
  const failures = new Map<string, ({ status: number; body: Json | string } | null)[]>()
  let updates: ({ update_id: number } & Json)[] = []
  let sequence = 700

  const answer = (method: string, body: Json): unknown => {
    switch (method) {
      case 'getMe':
        return { id: 1, is_bot: true, username: 'quan_bot', can_read_all_group_messages: true }
      case 'getUpdates': {
        const offset = body.offset as number | undefined
        if (offset !== undefined) updates = updates.filter((update) => update.update_id >= offset)
        return updates.slice(0, 100)
      }
      case 'setMessageReaction':
        reactions.set(`${String(body.chat_id)}/${String(body.message_id)}`, (body.reaction as { emoji: string }[])[0]!.emoji)
        return true
      case 'sendMessage': {
        const messageId = 5000 + sent.length
        const { message_id: target } = body.reply_parameters as { message_id: number }
        sent.push({ target: `${String(body.chat_id)}/${target}`, messageId, text: String(body.text) })
        return { message_id: messageId }
      }
      case 'getFile':
        return { file_id: body.file_id, file_size: files.get(String(body.file_id))?.length, file_path: `photos/${String(body.file_id)}.jpg` }
      default:
        return undefined
    }
  }

  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const path = request.url ?? ''
      const isFile = path.startsWith('/file/')
      const method = isFile ? 'file' : path.slice(path.lastIndexOf('/') + 1)
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) as Json : {}
      calls.push({ method, body })
      const queue = failures.get(method)
      if (queue?.length) {
        const failure = queue.shift()!
        if (failure === null) { request.socket.destroy(); return }
        response.writeHead(failure.status).end(typeof failure.body === 'string' ? failure.body : JSON.stringify(failure.body))
        return
      }
      if (!path.includes(`/bot${FAKE_TOKEN}/`)) {
        response.writeHead(401).end('{"ok":false,"error_code":401,"description":"Unauthorized"}')
        return
      }
      if (isFile) {
        const file = files.get(path.slice(path.lastIndexOf('/') + 1).replace(/\.jpg$/, ''))
        response.writeHead(file ? 200 : 404).end(file)
        return
      }
      const result = answer(method, body)
      const send = () => {
        response.writeHead(result === undefined ? 404 : 200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify(result === undefined ? { ok: false, error_code: 404 } : { ok: true, result }))
      }
      // Hỏi mà chưa có tin thì chờ một chút, như Telegram thật.
      if (method === 'getUpdates' && (result as unknown[]).length === 0) setTimeout(send, 20)
      else send()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, reactions, sent, files,
    fail: (method, ...replies) => { failures.set(method, [...failures.get(method) ?? [], ...replies]) },
    push: (update) => { sequence += 1; updates.push({ update_id: sequence, ...update }); return sequence },
    pending: () => updates.length,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }),
  }
}
