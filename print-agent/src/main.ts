/**
 * Chương trình in phiếu Bar/Bếp ở quán. Máy chủ ở ngoài internet không gọi vào được máy in trong quán, nên chương trình này
 * đi hỏi việc rồi in. Cách cài: README.md.
 *
 *   node src/main.ts                              chạy
 *   node src/main.ts --test 192.0.2.10 [58|80]    in một phiếu thử thẳng ra máy in, không qua máy chủ
 */
import { appendFileSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { ApiError, runStation, type AgentDeps } from './agent.ts'
import { readConfig, type Config } from './config.ts'
import { toEscPos } from './escpos.ts'
import { renderTicket } from './render.ts'
import type { PrintJob, Station } from './ticket.ts'
import { PrinterError, printerErrorCode, send } from './transport.ts'

/** Nơi đặt `cau-hinh.json` và nhật ký: cạnh chương trình. Biến môi trường chỉ để test. */
const root = process.env.IN_PHIEU_THU_MUC ?? join(import.meta.dirname, '..')
const LOG_FILE = join(root, 'nhat-ky.log')
const MAX_LOG_BYTES = 1024 * 1024

function log(message: string): void {
  const line = `${new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', hour12: false })} ${message}`
  console.log(line)
  try {
    if ((statSync(LOG_FILE, { throwIfNoEntry: false })?.size ?? 0) > MAX_LOG_BYTES) renameSync(LOG_FILE, `${LOG_FILE}.cu`)
    appendFileSync(LOG_FILE, `${line}\r\n`)
  } catch {
    // Ổ đĩa đầy hay file bị khoá không được làm ngừng in.
  }
}

async function print(job: PrintJob): Promise<void> {
  let data: Buffer
  try {
    data = toEscPos(renderTicket(job))
  } catch {
    throw new PrinterError('RENDER_FAILED')
  }
  await send(job.printer, data)
}

function api({ apiUrl, token }: Config, signal: AbortSignal): AgentDeps['api'] {
  const call = async (path: string, body: object): Promise<unknown> => {
    const response = await fetch(`${apiUrl}/api/v1/print-agent${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      // Không đi theo chuyển hướng: mã không được gửi tới địa chỉ khác địa chỉ trong file cấu hình.
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new ApiError(response.status)
    }
    return response.json()
  }
  return {
    claim: async (station) => ((await call('/claim', { stations: [station], limit: 1 })) as { jobs: PrintJob[] }).jobs,
    report: async (job, result) => { await call(`/jobs/${job.id}/result`, { leaseId: job.leaseId, ...result }) },
  }
}

async function testPrint(address: string | undefined, paper: string | undefined): Promise<void> {
  if (!address || (paper && paper !== '58' && paper !== '80')) {
    throw new Error('Cách dùng: --test <địa chỉ máy in> [58|80]. Ví dụ: --test 192.0.2.10 58')
  }
  const job: PrintJob = {
    id: 0, leaseId: '', station: 'BAR', kind: 'TICKET', reprint: false, paperMm: paper === '80' ? 80 : 58,
    printer: { kind: address.startsWith('\\\\') ? 'WINDOWS_SHARE' : 'NETWORK', address },
    tableLabel: 'IN THỬ', sentAt: new Date().toISOString(), orderedBy: 'Chương trình in',
    lines: [{ quantity: 1, name: 'Ắ Ằ Ẵ Ặ Ễ Ộ Ỡ Ự Ỹ Đ', note: 'Đọc rõ các dấu này là in được tiếng Việt' }],
  }
  await print(job).catch((error: unknown) => { throw new Error(`Chưa in được: ${printerErrorCode(error)}. Xem bảng lỗi trong README.`) })
  console.log('Đã gửi phiếu thử tới máy in.')
}

async function run(): Promise<void> {
  const config = readConfig(join(root, 'cau-hinh.json'))
  const stop = new AbortController()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { stop.abort() })
  const deps: AgentDeps = {
    api: api(config, stop.signal),
    print,
    sleep: (ms) => delay(ms, undefined, { signal: stop.signal }).catch(() => undefined),
    now: Date.now,
    log,
    signal: stop.signal,
  }
  log('Chương trình in đã chạy.')
  const stations: Station[] = ['BAR', 'KITCHEN']
  await Promise.all(stations.map((station) => runStation(station, deps)))
  log('Chương trình in đã dừng.')
}

try {
  if (process.argv[2] === '--test') await testPrint(process.argv[3], process.argv[4])
  else await run()
} catch (error) {
  log(error instanceof Error ? error.message : 'Lỗi không rõ.')
  process.exitCode = 1
}
