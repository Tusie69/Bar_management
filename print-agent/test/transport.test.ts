import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { toEscPos } from '../src/escpos.ts'
import { renderTicket } from '../src/render.ts'
import { copyToShare, printerErrorCode, send } from '../src/transport.ts'
import { fakePrinter, job, type FakePrinter } from './support.ts'

const ASK_PAPER = Buffer.from([0x10, 0x04, 0x04])
const PAPER_OK = Buffer.from([0x12])
const PAPER_OUT = Buffer.from([0x72])
const network = (address: string) => ({ kind: 'NETWORK' as const, address })
const failure = (pending: Promise<void>) => pending.then(() => 'OK', printerErrorCode)
const fast = { timeoutMs: 400, statusMs: 60, settleMs: 40, bytesPerSecond: 1e9 }

describe('gửi máy in mạng', () => {
  let printer: FakePrinter | undefined
  afterEach(async () => { await printer?.close(); printer = undefined })

  it('máy in không biết trả lời trạng thái: nhận đúng câu hỏi giấy rồi đúng từng byte của phiếu', async () => {
    printer = await fakePrinter()
    const data = toEscPos(renderTicket(job()))
    await send(network(printer.address), data, fast)
    await expect.poll(() => printer!.received().length).toBeGreaterThanOrEqual(ASK_PAPER.length + data.length)
    expect(printer.received().equals(Buffer.concat([ASK_PAPER, data]))).toBe(true)
  })

  it('máy in báo còn giấy: hỏi lại sau khi in, xong thì tính là in được', async () => {
    printer = await fakePrinter((chunk, socket) => { if (chunk.subarray(-3).equals(ASK_PAPER)) socket.write(PAPER_OK) })
    const data = Buffer.from('phiếu')
    await send(network(printer.address), data, fast)
    expect(printer.received().equals(Buffer.concat([ASK_PAPER, data, ASK_PAPER]))).toBe(true)
  })

  it('hết giấy từ trước: không gửi phiếu', async () => {
    printer = await fakePrinter((_chunk, socket) => { socket.write(PAPER_OUT) })
    expect(await failure(send(network(printer.address), Buffer.from('phiếu'), fast))).toBe('PRINTER_OUT_OF_PAPER')
    expect(printer.received().equals(ASK_PAPER)).toBe(true)
  })

  it('hết giấy giữa chừng: báo mã khác, vì có thể đã ra một phần', async () => {
    let asked = 0
    printer = await fakePrinter((chunk, socket) => {
      if (chunk.subarray(-3).equals(ASK_PAPER)) socket.write((asked += 1) === 1 ? PAPER_OK : PAPER_OUT)
    })
    expect(await failure(send(network(printer.address), Buffer.from('phiếu'), fast))).toBe('PRINTER_PAPER_ENDED')
  })

  it('trả lời được trước khi in rồi im lặng: không tính là in được', async () => {
    let asked = 0
    printer = await fakePrinter((_chunk, socket) => { if ((asked += 1) === 1) socket.write(PAPER_OK) })
    expect(await failure(send(network(printer.address), Buffer.from('phiếu'), fast))).toBe('PRINTER_TIMEOUT')
  })

  it('phiếu dài: chờ máy in chạy hết giấy, không báo hỏng oan rồi in thêm bản nữa', async () => {
    let asked = 0
    // Máy in rẻ chỉ trả lời câu hỏi giấy sau khi in xong mọi thứ gửi trước đó.
    printer = await fakePrinter((chunk, socket) => {
      if (!chunk.subarray(-3).equals(ASK_PAPER)) return
      asked += 1
      setTimeout(() => { socket.write(PAPER_OK) }, asked === 1 ? 0 : 700)
    })
    const slip = Buffer.alloc(100 * 1024)
    expect(await failure(send(network(printer.address), slip, { ...fast, bytesPerSecond: 100 * 1024 }))).toBe('OK')
    expect(asked).toBe(2)
  })

  it('máy in tắt hoặc từ chối kết nối', async () => {
    const gone = await fakePrinter()
    await gone.close()
    expect(await failure(send(network(gone.address), Buffer.from('x'), fast))).toBe('PRINTER_UNREACHABLE')
  })

  it('máy in nhận kết nối rồi treo: hết giờ, không chờ mãi', async () => {
    const stuck = createServer((socket) => { socket.pause(); socket.on('error', () => undefined) })
    await new Promise<void>((resolve) => { stuck.listen(0, '127.0.0.1', resolve) })
    const { port } = stuck.address() as { port: number }
    const started = Date.now()
    // Đủ lớn để không nằm gọn trong bộ đệm của hệ điều hành.
    expect(await failure(send(network(`127.0.0.1:${port}`), Buffer.alloc(64 * 1024 * 1024), fast))).toBe('PRINTER_TIMEOUT')
    expect(Date.now() - started).toBeLessThan(3000)
    stuck.close()
  })

  it('máy in ngắt giữa chừng', async () => {
    printer = await fakePrinter((_chunk, socket) => { socket.resetAndDestroy() })
    expect(await failure(send(network(printer.address), Buffer.alloc(8 * 1024 * 1024), fast))).toBe('PRINTER_WRITE_FAILED')
  })

  it('địa chỉ sai dạng thì không mở kết nối', async () => {
    for (const address of ['may-in', '300.1.1.1', '192.0.2.1:0', '192.0.2.1:99999', '192.0.2.1:9100:1', '']) {
      expect(await failure(send(network(address), Buffer.from('x'), fast)), address).toBe('PRINTER_ADDRESS_INVALID')
    }
  })
})

describe('gửi máy in chia sẻ của Windows', () => {
  const share = (address: string) => ({ kind: 'WINDOWS_SHARE' as const, address })

  it('tên có ký tự lạ thì không chạy lệnh nào', async () => {
    for (const address of ['\\\\may\\in & calc', '\\\\may\\in"', '\\\\may\\%PATH%', '\\\\may\\..\\c$', 'C:\\a', '\\\\may', '\\\\may\\in ', '\\\\may\\a\\b']) {
      expect(await failure(send(share(address), Buffer.from('x'), fast)), address).toBe('PRINTER_ADDRESS_INVALID')
    }
  })

  it.runIf(process.platform === 'win32')('lệnh của Windows chép nguyên từng byte, kể cả tên có dấu cách', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'in phieu '))
    try {
      const data = Buffer.from(Array.from({ length: 1024 }, (_, index) => index & 255))
      await copyToShare(data, join(folder, 'may in gia'), 10_000)
      expect(readFileSync(join(folder, 'may in gia')).equals(data)).toBe(true)
      expect(await failure(copyToShare(data, join(folder, 'khong co', 'may in'), 10_000))).toBe('PRINTER_NOT_FOUND')
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
