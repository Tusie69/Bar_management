import { describe, expect, it } from 'vitest'

import { ApiError, runStation, type AgentDeps, type PrintResult } from '../src/agent.ts'
import { PrinterError } from '../src/transport.ts'
import type { PrintJob } from '../src/ticket.ts'
import { job } from './support.ts'

/** API giả: mỗi lần `claim` lấy phần tử kế tiếp; hết thì dừng vòng chạy. */
function setup(claims: (PrintJob[] | Error)[], extra: Partial<AgentDeps> = {}) {
  const stop = new AbortController()
  const results: ({ id: number } & PrintResult)[] = []
  const waits: number[] = []
  const logs: string[] = []
  const printed: number[] = []
  const deps: AgentDeps = {
    api: {
      claim: () => {
        const next = claims.shift()
        if (next === undefined) { stop.abort(); return Promise.resolve([]) }
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
      },
      report: (item, result) => { results.push({ id: item.id, ...result }); return Promise.resolve() },
    },
    print: (item) => { printed.push(item.id); return Promise.resolve() },
    sleep: (ms) => { waits.push(ms); return Promise.resolve() },
    now: () => 0,
    log: (message) => { logs.push(message) },
    signal: stop.signal,
    ...extra,
  }
  return { deps, results, waits, logs, printed, stop }
}
const network = new TypeError('fetch failed')

describe('vòng chạy của một trạm', () => {
  it('hỏi mỗi 2 giây; có phiếu thì in, báo, rồi hỏi tiếp ngay', async () => {
    const run = setup([[], [job({ id: 1 })], [job({ id: 2 })], []])
    await runStation('BAR', run.deps)
    expect(run.printed).toEqual([1, 2])
    expect(run.results).toEqual([{ id: 1, ok: true }, { id: 2, ok: true }])
    expect(run.waits.filter((ms) => ms > 0)).toEqual([2000, 2000])
  })

  it('máy in hỏng: báo mã lỗi ngắn, vẫn chạy tiếp', async () => {
    const run = setup([[job({ id: 1 })], [job({ id: 2 })]], {
      print: (item) => item.id === 1 ? Promise.reject(new PrinterError('PRINTER_UNREACHABLE')) : Promise.resolve(),
    })
    await runStation('BAR', run.deps)
    expect(run.results).toEqual([{ id: 1, ok: false, errorCode: 'PRINTER_UNREACHABLE' }, { id: 2, ok: true }])
  })

  it('lỗi lạ khi vẽ hay in cũng không làm chương trình thoát', async () => {
    const run = setup([[job()]], { print: () => { throw new RangeError('hỏng bất ngờ') } })
    await runStation('BAR', run.deps)
    expect(run.results).toEqual([{ id: 1, ok: false, errorCode: 'UNKNOWN' }])
  })

  it('mất mạng: thử lại chậm dần tới 30 giây, có mạng thì về 2 giây', async () => {
    const run = setup([network, network, network, network, network, network, [], network])
    await runStation('BAR', run.deps)
    expect(run.waits).toEqual([2000, 4000, 8000, 16000, 30000, 30000, 2000, 2000])
  })

  it('in xong mà mất mạng lúc báo: báo lại tới khi được, không in lần hai, không hỏi phiếu mới trước khi báo xong', async () => {
    const run = setup([[job({ id: 1 })], [job({ id: 2 })]])
    let failures = 3
    const order: string[] = []
    const { claim } = run.deps.api
    run.deps.api = {
      claim: (station) => { order.push('hỏi'); return claim(station) },
      report: (item) => {
        order.push(`báo ${item.id}`)
        if (failures > 0) { failures -= 1; return Promise.reject(network) }
        return Promise.resolve()
      },
    }
    await runStation('BAR', run.deps)
    expect(run.printed).toEqual([1, 2])
    expect(order.slice(0, 6)).toEqual(['hỏi', 'báo 1', 'báo 1', 'báo 1', 'báo 1', 'hỏi'])
  })

  it('API nói kết quả không hợp lệ thì bỏ qua, không báo mãi', async () => {
    const run = setup([[job({ id: 1 })], []])
    let reports = 0
    run.deps.api.report = () => { reports += 1; return Promise.reject(new ApiError(400)) }
    await runStation('BAR', run.deps)
    expect(reports).toBe(1)
  })

  it('máy ngủ rồi thức dậy: phiếu nhận từ lâu thì không in, vì đã hết hạn giữ', async () => {
    const run = setup([[job()]])
    let clock = 0
    run.deps.now = () => { clock += 46_000; return clock }
    await runStation('BAR', run.deps)
    expect(run.printed).toEqual([])
    expect(run.results).toEqual([])
  })

  it('mã sai: nói rõ trong nhật ký và hỏi thưa đi', async () => {
    const run = setup([new ApiError(401), new ApiError(429)])
    await runStation('BAR', run.deps)
    expect(run.waits).toEqual([60_000, 60_000])
    expect(run.logs.join('\n')).toContain('mã')
  })

  it('nhật ký không có ghi chú, tên món, tên người gọi', async () => {
    const run = setup([[job()]], { print: () => Promise.reject(new PrinterError('PRINTER_TIMEOUT')) })
    await runStation('BAR', run.deps)
    const text = run.logs.join('\n')
    expect(text).toContain('PRINTER_TIMEOUT')
    for (const secret of ['Ít đá', 'Mojito', 'Nhân viên 1', '00000000-']) expect(text).not.toContain(secret)
  })
})
