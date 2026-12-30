/**
 * Vòng chạy của một trạm: hỏi việc → in → báo kết quả. Mỗi trạm một vòng riêng, nên máy in Bar hỏng không chặn máy in Bếp.
 * Không lỗi nào được làm vòng này dừng; nó chỉ dừng khi chương trình bị tắt.
 */
import type { PrintJob, Station } from './ticket.ts'
import { printerErrorCode, type PrinterErrorCode } from './transport.ts'

export interface PrintResult {
  ok: boolean
  errorCode?: PrinterErrorCode
}

/** API có trả lời, nhưng từ chối. Mất mạng là lỗi khác. */
export class ApiError extends Error {
  readonly status: number
  constructor(status: number) {
    super(`API trả lời ${status}`)
    this.status = status
  }
}

export interface AgentDeps {
  api: {
    claim: (station: Station) => Promise<PrintJob[]>
    report: (job: PrintJob, result: PrintResult) => Promise<void>
  }
  print: (job: PrintJob) => Promise<void>
  sleep: (ms: number) => Promise<void>
  /** Giờ của máy, để biết máy vừa ngủ dậy. */
  now: () => number
  log: (message: string) => void
  signal: AbortSignal
}

const POLL_MS = 2_000
const MAX_BACKOFF_MS = 30_000
const DENIED_MS = 60_000
/** API cấp lại việc sau 60 giây không báo. Phiếu nhận lâu hơn mức này thì để API cấp lại, kẻo in hai tờ. */
const STALE_MS = 45_000

const LABEL: Record<Station, string> = { BAR: 'Bar', KITCHEN: 'Bếp' }

export async function runStation(station: Station, deps: AgentDeps): Promise<void> {
  const { api, signal } = deps
  const log = (message: string) => { deps.log(`[${LABEL[station]}] ${message}`) }
  let failures = 0
  /** Gọi API tới khi có câu trả lời. `null` khi API từ chối hẳn. */
  const call = async <T>(request: () => Promise<T>): Promise<T | null> => {
    for (;;) {
      try {
        const value = await request()
        if (failures > 0) log('Đã kết nối lại.')
        failures = 0
        return value
      } catch (error) {
        const status = error instanceof ApiError ? error.status : 0
        if (status === 401 || status === 429) {
          log('Máy chủ không nhận mã này: mã sai hoặc đã bị thu hồi. Hãy tạo mã mới ở trang Cấu hình, mục Máy in.')
          await deps.sleep(DENIED_MS)
          return null
        }
        if (status >= 400 && status < 500) {
          log(`Máy chủ từ chối (${status}).`)
          await deps.sleep(POLL_MS)
          return null
        }
        if (failures === 0) log(status ? `Máy chủ đang lỗi (${status}), sẽ thử lại.` : 'Mất kết nối tới máy chủ, sẽ thử lại.')
        await deps.sleep(Math.min(MAX_BACKOFF_MS, POLL_MS * 2 ** failures))
        failures += 1
        if (signal.aborted) return null
      }
    }
  }

  while (!signal.aborted) {
    const askedAt = deps.now()
    const jobs = await call(() => api.claim(station))
    if (jobs === null) continue
    if (!jobs.length) {
      if (!signal.aborted) await deps.sleep(POLL_MS)
      continue
    }
    for (const job of jobs) {
      if (deps.now() - askedAt > STALE_MS) {
        log(`Phiếu ${job.id} nhận đã lâu, chờ máy chủ giao lại.`)
        break
      }
      const result = await printJob(job, deps)
      log(result.ok ? `Đã in phiếu ${job.id}.` : `Phiếu ${job.id} chưa in được: ${result.errorCode}.`)
      await call(() => api.report(job, result))
    }
  }
}

async function printJob(job: PrintJob, deps: AgentDeps): Promise<PrintResult> {
  try {
    await deps.print(job)
    return { ok: true }
  } catch (error) {
    return { ok: false, errorCode: printerErrorCode(error) }
  }
}
