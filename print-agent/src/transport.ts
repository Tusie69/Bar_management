/** Đưa byte tới máy in: qua mạng (cổng 9100) hoặc qua máy in chia sẻ của Windows. */
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { connect, isIPv4, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { Printer } from './ticket.ts'

/** Các mã này được API lưu và trang Cấu hình dịch ra tiếng Việt; thêm mã mới thì thêm cả hai nơi. */
export type PrinterErrorCode =
  | 'PRINTER_UNREACHABLE' | 'PRINTER_TIMEOUT' | 'PRINTER_NOT_FOUND' | 'PRINTER_ADDRESS_INVALID' | 'PRINTER_WRITE_FAILED'
  | 'PRINTER_OUT_OF_PAPER' | 'PRINTER_PAPER_ENDED' | 'RENDER_FAILED' | 'UNKNOWN'

export class PrinterError extends Error {
  readonly code: PrinterErrorCode
  constructor(code: PrinterErrorCode) {
    super(code)
    this.code = code
  }
}

export const printerErrorCode = (error: unknown): PrinterErrorCode => error instanceof PrinterError ? error.code : 'UNKNOWN'

interface Timing {
  /** Cả lần gửi, tính từ lúc mở kết nối. */
  timeoutMs: number
  /** Chờ máy in trả lời còn giấy hay không. Nhiều máy rẻ không trả lời. */
  statusMs: number
  /** Chờ máy in chạy xong giấy rồi mới hỏi lại. */
  settleMs: number
  /** Tốc độ in chậm nhất chịu được, để phiếu dài không bị coi là máy in treo. */
  bytesPerSecond: number
}
/** 50 mm giấy mỗi giây × 8 điểm mỗi mm × 48 byte mỗi hàng của giấy 58 mm. */
const TIMING: Timing = { timeoutMs: 10_000, statusMs: 500, settleMs: 1_500, bytesPerSecond: 19_200 }

export async function send(printer: Printer, data: Buffer, timing: Timing = TIMING): Promise<void> {
  if (printer.kind === 'NETWORK') {
    const [host = '', port = '9100', ...rest] = printer.address.split(':')
    if (!isIPv4(host) || rest.length || !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65_535) {
      throw new PrinterError('PRINTER_ADDRESS_INVALID')
    }
    return sendToNetwork(host, Number(port), data, timing)
  }
  const { address } = printer
  if (address.length > 160 || !/^\\\\[A-Za-z0-9][A-Za-z0-9.-]{0,62}\\[A-Za-z0-9][A-Za-z0-9 _.-]{0,79}$/.test(address)
    || address.includes('..') || /[ .]$/.test(address)) {
    throw new PrinterError('PRINTER_ADDRESS_INVALID')
  }
  return copyToShare(data, address, timing.timeoutMs)
}

const CHUNK = 16 * 1024
const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })

/** DLE EOT 4: hỏi cảm biến giấy. `null` khi máy in không trả lời. */
function askPaper(socket: Socket, waitMs: number): Promise<'OK' | 'EMPTY' | null> {
  return new Promise((resolve) => {
    const done = (value: 'OK' | 'EMPTY' | null) => {
      clearTimeout(timer)
      socket.off('data', answer)
      resolve(value)
    }
    const answer = (chunk: Buffer) => {
      const status = chunk.at(-1)!
      // Byte trạng thái thật luôn có dạng 0xx1xx10; thứ khác là máy in trả lời chuyện khác.
      if ((status & 0b10010011) === 0b00010010) done((status & 0x60) === 0x60 ? 'EMPTY' : 'OK')
    }
    const timer = setTimeout(() => { done(null) }, waitMs)
    socket.on('data', answer)
    socket.write(Buffer.from([0x10, 0x04, 0x04]))
  })
}

function sendToNetwork(host: string, port: number, data: Buffer, timing: Timing): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port })
    let connected = false
    let settled = false
    const finish = (code?: PrinterErrorCode) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code) {
        socket.destroy()
        reject(new PrinterError(code))
      } else {
        socket.end()
        // Máy in giữ kết nối thì tự đóng, để nó còn nhận máy khác.
        setTimeout(() => { socket.destroy() }, 1000).unref()
        resolve()
      }
    }
    const paperMs = (data.length / timing.bytesPerSecond) * 1000
    const expire = () => { finish(connected ? 'PRINTER_TIMEOUT' : 'PRINTER_UNREACHABLE') }
    let timer = setTimeout(expire, timing.timeoutMs)
    socket.on('error', () => { finish(connected ? 'PRINTER_WRITE_FAILED' : 'PRINTER_UNREACHABLE') })
    socket.on('close', () => { finish('PRINTER_WRITE_FAILED') })
    socket.on('connect', () => {
      connected = true
      clearTimeout(timer)
      timer = setTimeout(expire, timing.timeoutMs + paperMs)
      void (async () => {
        const before = await askPaper(socket, timing.statusMs)
        if (before === 'EMPTY') { finish('PRINTER_OUT_OF_PAPER'); return }
        // Từng đoạn nhỏ: Windows nhận trọn một lần ghi rất lớn dù máy in đang treo, nên ghi một lần thì không bao giờ hết giờ.
        for (let start = 0; start < data.length && !settled; start += CHUNK) {
          await new Promise<void>((written) => { socket.write(data.subarray(start, start + CHUNK), () => { written() }) })
        }
        if (before !== null) {
          // Máy nhanh đã xong sau nửa thời gian; máy chậm thì trả lời trễ hơn.
          await wait(timing.settleMs + paperMs / 2)
          const after = await askPaper(socket, timing.statusMs * 4 + paperMs / 2)
          // Lúc nãy trả lời được mà giờ im: máy in đã treo hoặc vừa mất điện.
          if (after !== 'OK') { finish(after === 'EMPTY' ? 'PRINTER_PAPER_ENDED' : 'PRINTER_TIMEOUT'); return }
        }
        finish()
      })()
    })
  })
}

/**
 * `copy /b` của Windows gửi nguyên byte tới máy in chia sẻ. Câu lệnh là hằng số: đường dẫn đi qua biến môi trường, và tên
 * máy in đã được `send` kiểm chỉ còn chữ, số, dấu cách, gạch và chấm.
 */
export async function copyToShare(data: Buffer, target: string, timeoutMs: number): Promise<void> {
  const folder = await mkdtemp(join(tmpdir(), 'in-phieu-'))
  try {
    const source = join(folder, 'phieu.bin')
    await writeFile(source, data)
    await new Promise<void>((resolve, reject) => {
      execFile(
        process.env.ComSpec ?? 'cmd.exe',
        ['/d', '/s', '/c', '"copy /b "%IN_PHIEU_TU%" "%IN_PHIEU_TOI%" >nul 2>nul"'],
        {
          timeout: timeoutMs, windowsHide: true, windowsVerbatimArguments: true,
          env: { SystemRoot: process.env.SystemRoot, IN_PHIEU_TU: source, IN_PHIEU_TOI: target },
        },
        (error) => {
          if (!error) resolve()
          else reject(new PrinterError(error.killed ? 'PRINTER_TIMEOUT' : 'PRINTER_NOT_FOUND'))
        },
      )
    })
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => undefined)
  }
}
