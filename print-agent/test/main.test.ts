/** Chạy đúng chương trình thật: API giả, máy in giả. */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { toEscPos } from '../src/escpos.ts'
import { renderTicket } from '../src/render.ts'
import type { PrintJob } from '../src/ticket.ts'
import { fakePrinter, job, type FakePrinter } from './support.ts'

const token = `pa_${'b'.repeat(43)}`
const main = join(import.meta.dirname, '..', 'src', 'main.ts')

describe('chương trình in', () => {
  const folder = mkdtempSync(join(tmpdir(), 'in-phieu-test-'))
  let child: ChildProcess | undefined
  let server: Server | undefined
  let printer: FakePrinter | undefined
  afterEach(async () => {
    child?.kill()
    server?.close()
    await printer?.close()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  })

  it('lấy phiếu, in đúng byte, báo kết quả; nhật ký không có mã và không có nội dung phiếu', async () => {
    printer = await fakePrinter()
    const item: PrintJob = job({ printer: { kind: 'NETWORK', address: printer.address } })
    const waiting = [item]
    const calls: { path: string; authorization: string | undefined; body: Record<string, unknown> }[] = []
    server = createServer((request, response) => {
      let text = ''
      request.on('data', (chunk: Buffer) => { text += chunk.toString() })
      request.on('end', () => {
        const body = JSON.parse(text) as Record<string, unknown>
        calls.push({ path: request.url!, authorization: request.headers.authorization, body })
        response.setHeader('Content-Type', 'application/json')
        const mine = request.url!.endsWith('/claim') && (body.stations as string[])[0] === 'BAR'
        response.end(JSON.stringify(request.url!.endsWith('/claim') ? { jobs: mine ? waiting.splice(0, 1) : [] } : { accepted: true }))
      })
    })
    await new Promise<void>((resolve) => { server!.listen(0, '127.0.0.1', resolve) })
    writeFileSync(join(folder, 'cau-hinh.json'), JSON.stringify({
      apiUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token,
    }))
    child = spawn(process.execPath, [main], { env: { ...process.env, IN_PHIEU_THU_MUC: folder }, stdio: 'ignore' })

    await expect.poll(() => calls.find((call) => call.path.includes('/jobs/')), { timeout: 15_000 }).toMatchObject({
      path: '/api/v1/print-agent/jobs/1/result', authorization: `Bearer ${token}`, body: { leaseId: item.leaseId, ok: true },
    })
    expect(printer.received().subarray(3).equals(toEscPos(renderTicket(item)))).toBe(true)
    expect(calls[0]).toMatchObject({ path: '/api/v1/print-agent/claim', body: { limit: 1 } })
    const logs = readFileSync(join(folder, 'nhat-ky.log'), 'utf8')
    expect(logs).toContain('[Bar] Đã in phiếu 1.')
    for (const secret of [token, 'Mojito', 'Ít đá', item.leaseId]) expect(logs).not.toContain(secret)
  }, 20_000)
})
