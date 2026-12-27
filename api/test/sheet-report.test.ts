import { createVerify, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { splitInstant, type DailyRow } from '../src/modules/sheet-report/daily-rows.js'
import { connectSheets, parseServiceAccountKey, signedAssertion, type SheetsClient } from '../src/modules/sheet-report/google-sheets.js'
import { currentBusinessDate, readSheetReportConfig, resolveMonths, VENUES } from '../src/modules/sheet-report/settings.js'
import {
  columnLetter, COLUMNS, monthDates, monthTabRequests, sheetSerial, summaryMonthRequests, tabName, valueRanges, weeksOf,
  renamedHeaders, renamedSummaryLabels, type ValueRange,
} from '../src/modules/sheet-report/sheet-layout.js'
import { defaultMonths, syncReport, type SyncInput } from '../src/modules/sheet-report/sync.js'

const day = (businessDate: string, values: Partial<DailyRow> = {}): DailyRow => ({
  businessDate, revenue: null, bills: null, marketingBills: null, marketingRevenue: null, shareholderBills: null,
  shareholderRevenue: null, staffBills: null, staffRevenue: null, guests: null, bookingGuests: null, walkInGuests: null,
  shareholderGuests: null, staffGuests: null, earlyGuests: null, lateGuests: null, returningGuests: null,
  newGuests: null, localGuests: null, foreignGuests: null, asianGuests: null, europeanGuests: null, russianGuests: null,
  foreignRevenue: null, check: '', ...values,
})
const headers = COLUMNS.map((column) => column.header)

/** Google Sheet giả: nhớ tab, tiêu đề và ô đã ghi bằng `writeValues`. */
function fakeSheet(initial: Record<string, unknown[][]> = {}) {
  const tabs = new Map(Object.entries(initial))
  const batches: object[][] = []
  const writes: ValueRange[][] = []
  const client: SheetsClient = {
    listSheets: () => Promise.resolve([...tabs.keys()].map((title, sheetId) => ({ sheetId, title, columnCount: 26 }))),
    batchUpdate: (requests) => {
      batches.push(requests)
      for (const request of requests as { addSheet?: { properties: { title: string } } }[]) {
        const title = request.addSheet?.properties.title
        if (title) tabs.set(title, title === 'Tổng hợp' ? [['']] : [headers])
      }
      return Promise.resolve()
    },
    readValues: (ranges) => Promise.resolve(ranges.map((range) => {
      const [, title = '', cells] = /^'(.+)'!(.+)$/.exec(range) ?? []
      const rows = tabs.get(title) ?? []
      return structuredClone(cells === '1:1' ? rows.slice(0, 1) : rows)
    })),
    writeValues: (data) => {
      writes.push(data)
      for (const { range, values } of data) {
        const [, title = '', letters = '', first] = /^'(.+)'!([A-Z]+)(\d+)/.exec(range) ?? []
        const column = [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1
        const rows = tabs.get(title) ?? []
        values.forEach((cells, index) => { (rows[Number(first) - 1 + index] ??= [])[column] = cells[0] })
        tabs.set(title, rows)
      }
      return Promise.resolve()
    },
  }
  return { client, tabs, batches, writes }
}

function input(overrides: Partial<SyncInput> = {}): SyncInput {
  return {
    venues: VENUES, months: ['2026-12'], currentMonth: '2026-12', now: new Date('2026-12-25T10:00:00Z'),
    loadRows: (_venue, from) => Promise.resolve([day(from, { guests: 4, revenue: 100_000 })]), ...overrides,
  }
}

describe('lịch của báo cáo Google Sheet', () => {
  it('ngày kinh doanh cắt lúc 05:00 giờ Việt Nam', () => {
    expect(currentBusinessDate(new Date('2026-12-31T21:59:00Z'))).toBe('2026-12-31')
    expect(currentBusinessDate(new Date('2026-12-31T22:00:00Z'))).toBe('2027-01-01')
  })

  it('ghi lại tháng trước đến hết ngày 5, kể cả qua năm', () => {
    expect(defaultMonths('2027-01-05')).toEqual(['2026-12', '2027-01'])
    expect(defaultMonths('2027-01-06')).toEqual(['2027-01'])
  })

  it('--all bắt đầu từ ngày đầu có dữ liệu; tham số sai thì báo lỗi', async () => {
    const now = new Date('2026-12-25T10:00:00Z')
    const first = () => Promise.resolve('2026-10-23')
    expect((await resolveMonths(['--all'], now, first)).months).toEqual(['2026-10', '2026-11', '2026-12'])
    expect((await resolveMonths(['--from', '2026-11-20', '--to', '2026-11-21'], now, first)).months).toEqual(['2026-11'])
    for (const args of [['--from', '2026-02-30'], ['--from', '2026-12-26'], ['--tat-ca'], ['--from', '2026-11-01', '2026-11-02']]) {
      await expect(resolveMonths(args, now, first)).rejects.toThrow('Cách dùng')
    }
  })

  it('mốc khách sớm/muộn, kể cả mốc sau nửa đêm', () => {
    expect(new Date(splitInstant('2026-12-24', '22:30')).toISOString()).toBe('2026-12-24T15:30:00.000Z')
    expect(new Date(splitInstant('2026-12-24', '00:30')).toISOString()).toBe('2026-12-24T17:30:00.000Z')
  })
})

describe('cấu hình', () => {
  it('chưa khai là tắt; khai một nửa hoặc ngày sai là lỗi', () => {
    expect(readSheetReportConfig({})).toBeNull()
    expect(() => readSheetReportConfig({ SHEET_REPORT_ID: 'x' })).toThrow('đủ cả')
    const base = { SHEET_REPORT_ID: 'x', SHEET_REPORT_KEY_FILE: '/k' }
    expect(readSheetReportConfig({ ...base, SHEET_REPORT_START_DATES: '11:2026-12-01' })?.startDates.get(11)).toBe('2026-12-01')
    expect(() => readSheetReportConfig({ ...base, SHEET_REPORT_START_DATES: '99:2026-12-01' })).toThrow('START_DATES')
    expect(() => readSheetReportConfig({ ...base, SHEET_REPORT_START_DATES: '1:2026-02-30' })).toThrow('START_DATES')
  })
})

describe('bố cục', () => {
  it('chữ cột, ngày dạng số và tên tab', () => {
    expect([0, 25, 26, 51, 52].map(columnLetter)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA'])
    expect(sheetSerial('2026-12-25')).toBe(46_381)
    expect(tabName('2026-12', { organizationId: 12, venueId: 12, name: 'Blank' })).toBe('T12.2026 Blank')
    expect(monthDates('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' })
  })

  it('tuần thứ Hai đến Chủ nhật; tuần vắt tháng lấy đúng dòng cuối tháng trước', () => {
    const weeks = weeksOf('2026-12')
    expect(weeks[0]).toEqual({ label: '30/11 - 06/12', previousRows: [31, 31], rows: [2, 7] })
    expect(weeks.map((week) => week.rows)).toEqual([[2, 7], [8, 14], [15, 21], [22, 28]])
    expect(weeksOf('2027-01')[0]).toEqual({ label: '28/12 - 03/01', previousRows: [29, 32], rows: [2, 4] })
    expect(weeksOf('2026-11')[0]).toEqual({ label: '26/10 - 01/11', previousRows: [27, 32], rows: [2, 2] })
  })

  it('công thức chỉ dùng dấu chấm phẩy, không trỏ tới tab chưa có', () => {
    const venue = { organizationId: 12, venueId: 12, name: 'Blank' }
    const alone = JSON.stringify(monthTabRequests(5, 'T12.2026 Blank', '2026-12'))
    expect(alone).not.toContain('T11.2026')
    const linked = JSON.stringify(monthTabRequests(5, 'T12.2026 Blank', '2026-12', 'T11.2026 Blank'))
    expect(linked).toContain("SUM('T11.2026 Blank'!B31:B31;B2:B7)")
    const formulas = [...(alone + linked + JSON.stringify(summaryMonthRequests(1, 1, '2026-12', [venue])))
      .matchAll(/"formulaValue":"((?:[^"\\]|\\.)*)"/g)].map((match) => match[1])
    expect(formulas.length).toBeGreaterThan(50)
    expect(formulas.filter((formula) => formula?.includes(','))).toEqual([])
  })

  it('Doanh thu Local ở cột Tổng chỉ cộng các quán đã phân loại khách', () => {
    const requests = JSON.stringify(summaryMonthRequests(1, 1, '2026-12', VENUES))
    expect(requests).toContain('=IF(ISNUMBER(D27);D3-D27;\\"\\")')
    expect(requests).toContain('=IF(COUNT(B30:D30)=0;\\"\\";SUM(B30:D30))')
    expect(requests).not.toContain('E3-E27')
  })

  it('chưa có doanh thu thì các ô trung bình và tỉ trọng để trống, không hiện 0', () => {
    const requests = JSON.stringify(summaryMonthRequests(1, 1, '2026-12', VENUES))
    expect(requests).toContain('=IF(ISNUMBER(B3);IFERROR(B3/B5;\\"\\");\\"\\")')
    expect(requests).not.toContain('"=IFERROR(')
  })

  it('không bao giờ ghi vào Khách mời, Review, Note', () => {
    const ranges = valueRanges('T', [headers], [day('2026-12-01')]).map((item) => item.range)
    const manualColumns = ['Khách mời', 'Review', 'Note'].map((header) => columnLetter(headers.indexOf(header)))
    expect(manualColumns).toEqual(['N', 'Z', 'AA'])
    for (const manual of manualColumns) expect(ranges.some((range) => range.startsWith(`'T'!${manual}2`))).toBe(false)
    expect(ranges).toHaveLength(COLUMNS.length - 3)
  })

  it('không có dữ liệu ra ô trống, số 0 thật vẫn là 0', () => {
    const written = valueRanges('T', [headers], [day('2026-12-01', { bills: 0 })])
    expect(written.find((item) => item.range.includes('!B2'))?.values).toEqual([['']])
    expect(written.find((item) => item.range.includes('!C2'))?.values).toEqual([[0]])
  })

  it('cột bị đổi chỗ thì ghi theo tiêu đề; mất, trùng cột hoặc xê dịch ngày thì dừng', () => {
    const moved = ['Note', ...headers.filter((header) => header !== 'Note')]
    const rows = [day('2026-12-01', { revenue: 7 })]
    expect(valueRanges('T', [moved], rows).find((item) => item.values[0]?.[0] === 7)?.range).toBe("'T'!C2:C2")
    expect(() => valueRanges('T', [headers.filter((header) => header !== 'Tổng khách')], rows)).toThrow('không thấy cột "Tổng khách"')
    expect(() => valueRanges('T', [[...headers, 'Doanh thu']], rows)).toThrow('bị lặp')
    expect(() => valueRanges('T', [headers, [sheetSerial('2026-12-02')]], rows)).toThrow('dòng 2')
    expect(() => valueRanges('T', [headers, [sheetSerial('2026-12-01')]], rows)).not.toThrow()
  })
})

describe('đồng bộ', () => {
  it('file trống: dựng Tổng hợp và ba tab; lần sau không dựng lại', async () => {
    const sheet = fakeSheet({ 'Trang tính1': [] })
    const first = await syncReport(sheet.client, input())
    expect(first).toEqual({ writtenTabs: ['T12.2026 21GAM', 'T12.2026 MID9', 'T12.2026 Blank'], errors: [] })
    expect(sheet.batches).toHaveLength(2)
    await syncReport(sheet.client, input())
    expect(sheet.batches).toHaveLength(2)
    expect(sheet.writes[1]).toEqual(sheet.writes[0])
  })

  describe('tab dựng trước 27/12/2026 còn tên Foreigner', () => {
    const oldHeaders = COLUMNS.map((column) => column.oldHeader ?? column.header)
    const oldTab = () => {
      const cells: unknown[] = oldHeaders.map(() => '')
      cells[0] = sheetSerial('2026-12-01')
      cells[headers.indexOf('Review')] = 'Khách khen nhạc'
      cells[headers.indexOf('Khách mời')] = 3
      return [[...oldHeaders], cells]
    }
    const at = (rows: unknown[][] | undefined, header: string, index = 1) => rows?.[index]?.[headers.indexOf(header)]

    it('đổi tên tại chỗ, giữ vị trí cột và ô nhập tay; chạy lại không đổi thêm', async () => {
      const summary = [['BÁO CÁO'], ['Hạng mục'], ['Doanh thu'], ['Khách Foreigner'], ['Khách local']]
      const sheet = fakeSheet({
        'Tổng hợp': summary, 'T11.2026 MID9': oldTab(),
        'T12.2026 21GAM': oldTab(), 'T12.2026 MID9': oldTab(), 'T12.2026 Blank': oldTab(),
      })
      const load = input({ loadRows: (_venue, from) => Promise.resolve([day(from, { guests: 4, foreignGuests: 2 })]) })
      expect((await syncReport(sheet.client, load)).errors).toEqual([])
      expect(sheet.batches).toEqual([])
      for (const title of ['T11.2026 MID9', 'T12.2026 21GAM', 'T12.2026 MID9', 'T12.2026 Blank']) {
        expect(sheet.tabs.get(title)?.[0], title).toEqual(headers)
        expect(at(sheet.tabs.get(title), 'Review')).toBe('Khách khen nhạc')
        expect(at(sheet.tabs.get(title), 'Khách mời')).toBe(3)
      }
      expect(at(sheet.tabs.get('T12.2026 MID9'), 'Khách NNN')).toBe(2)
      expect(at(sheet.tabs.get('T11.2026 MID9'), 'Khách NNN')).toBe('')
      expect(sheet.tabs.get('Tổng hợp')?.map((row) => row[0]).slice(1))
        .toEqual(['Hạng mục', 'Doanh thu', 'Khách NNN', 'Local'])

      const rename = (data: ValueRange[] | undefined) => data?.filter((item) => /^'T1\d.*![A-Z]+1$/.test(item.range)) ?? []
      expect(rename(sheet.writes[0]).length).toBeGreaterThan(0)
      for (const run of [1, 2]) {
        await syncReport(sheet.client, load)
        expect(rename(sheet.writes[run])).toEqual([])
        expect(sheet.tabs.get('T12.2026 MID9')?.[0]).toEqual(headers)
      }
    })

    it('có cả tên cũ lẫn tên mới: báo lỗi, không ghi số và không đổi tiêu đề của tab đó', async () => {
      const both = oldTab()
      both[0]!.push('Khách NNN')
      const sheet = fakeSheet({
        'Tổng hợp': [['']], 'T12.2026 21GAM': oldTab(), 'T12.2026 MID9': both, 'T12.2026 Blank': oldTab(),
      })
      const result = await syncReport(sheet.client, input())
      expect(result.errors).toHaveLength(1)
      expect(result.errors[0]).toContain('bị lặp')
      expect(sheet.writes[0]?.some((item) => item.range.includes('MID9'))).toBe(false)
      expect(result.writtenTabs).toEqual(['T12.2026 21GAM', 'T12.2026 Blank'])
    })

    it('tiêu đề đã đổi tay sang tên khác thì không đụng', () => {
      expect(renamedHeaders('T', [])).toEqual([])
      expect(renamedHeaders('T', undefined)).toEqual([])
      expect(renamedHeaders('T', headers)).toEqual([])
      expect(renamedSummaryLabels([[''], ['Ghi chú: Khách Foreigner tăng']])).toEqual([])
    })
  })

  it('tháng cũ không có dữ liệu thì không dựng tab', async () => {
    const sheet = fakeSheet()
    await syncReport(sheet.client, input({
      months: ['2026-11', '2026-12'], loadRows: (_venue, from) => Promise.resolve([day(from)]),
    }))
    expect([...sheet.tabs.keys()].filter((title) => title.startsWith('T11'))).toEqual([])
    expect(sheet.tabs.has('T12.2026 Blank')).toBe(true)
  })

  it('một quán lỗi: hai quán kia vẫn ghi, không đóng dấu giờ mới', async () => {
    const sheet = fakeSheet()
    const result = await syncReport(sheet.client, input({
      loadRows: (venue, from) => venue.name === 'MID9'
        ? Promise.reject(new Error('mất kết nối')) : Promise.resolve([day(from, { guests: 1 })]),
    }))
    expect(result.writtenTabs).toEqual(['T12.2026 21GAM', 'T12.2026 Blank'])
    expect(result.errors).toEqual(['T12.2026 MID9: mất kết nối'])
    expect(sheet.writes[0]?.some((item) => item.range.includes('Tổng hợp'))).toBe(false)
  })
})

describe('kết nối Google', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const key = { client_email: 'bot@example.test', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }

  it('chữ ký đăng nhập kiểm được bằng khoá công khai', () => {
    const [head, body, signature] = signedAssertion(key, new Date('2026-12-25T00:00:00Z')).split('.')
    expect(createVerify('RSA-SHA256').update(`${head}.${body}`).verify(publicKey, signature ?? '', 'base64url')).toBe(true)
    expect(JSON.parse(Buffer.from(body ?? '', 'base64url').toString())).toMatchObject({
      iss: 'bot@example.test', scope: 'https://www.googleapis.com/auth/spreadsheets',
    })
  })

  it('lỗi của Google nêu lý do nhưng không lộ khoá hay token', async () => {
    const replies = [
      new Response(JSON.stringify({ access_token: 'BI-MAT' })),
      new Response(JSON.stringify({ error: { message: 'The caller does not have permission' } }), { status: 403 }),
    ]
    const client = await connectSheets('id', key, () => Promise.resolve(replies.shift() ?? new Response(null, { status: 500 })))
    const error = await client.listSheets().catch((reason: unknown) => reason) as Error
    expect(error.message).toContain('HTTP 403')
    expect(error.message).not.toContain('BI-MAT')
    expect(() => parseServiceAccountKey('{"private_key":"BI-MAT"}')).toThrow(/^File khoá Google thiếu/)
    expect(() => parseServiceAccountKey('BI-MAT')).toThrow(/^File khoá Google không phải JSON hợp lệ\.$/)
  })
})
