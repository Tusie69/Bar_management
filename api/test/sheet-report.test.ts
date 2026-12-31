import { createVerify, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'

import { splitInstant, type DailyRow } from '../src/modules/sheet-report/daily-rows.js'
import { connectSheets, parseServiceAccountKey, signedAssertion, type SheetsClient } from '../src/modules/sheet-report/google-sheets.js'
import { currentBusinessDate, readSheetReportConfig, resolveMonths, VENUES } from '../src/modules/sheet-report/settings.js'
import {
  columnLetter, COLUMNS, monthDates, monthTabRequests, sheetSerial, summaryMonthRequests, tabName, valueRanges, weeksOf,
  renamedHeaders, renamedSummaryLabels, summaryInsertColumn, type ValueRange,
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

interface FakeRequest {
  addSheet?: { properties: { title: string; sheetId: number } }
  insertDimension?: { range: { sheetId: number; startIndex: number; endIndex: number } }
  updateCells?: {
    start: { sheetId: number; rowIndex: number; columnIndex: number }
    rows: { values: { userEnteredValue?: { stringValue?: string; numberValue?: number; formulaValue?: string } }[] }[]
  }
}
const columnIndex = (letters: string) => [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1

/** Google Sheet giả: nhớ tab và ô đã ghi, chèn cột như thật nhưng không tính công thức. */
function fakeSheet(initial: Record<string, unknown[][]> = {}) {
  const tabs = new Map(Object.entries(initial))
  const ids = new Map([...tabs.keys()].map((title, sheetId) => [title, sheetId]))
  const rowsOf = (sheetId: number) => tabs.get([...ids].find(([, id]) => id === sheetId)?.[0] ?? '') ?? []
  const batches: object[][] = []
  const writes: ValueRange[][] = []
  const client: SheetsClient = {
    listSheets: () => Promise.resolve([...ids].map(([title, sheetId]) => ({ sheetId, title, columnCount: 26 }))),
    batchUpdate: (requests) => {
      batches.push(requests)
      for (const { addSheet, insertDimension, updateCells } of requests as FakeRequest[]) {
        if (addSheet) {
          tabs.set(addSheet.properties.title, [])
          ids.set(addSheet.properties.title, addSheet.properties.sheetId)
        }
        if (insertDimension) {
          const { sheetId, startIndex, endIndex } = insertDimension.range
          for (const row of rowsOf(sheetId)) if (row.length > startIndex) row.splice(startIndex, 0, ...Array<string>(endIndex - startIndex).fill(''))
        }
        if (updateCells) {
          const { sheetId, rowIndex, columnIndex: at } = updateCells.start
          const rows = rowsOf(sheetId)
          updateCells.rows.forEach(({ values }, down) => values.forEach(({ userEnteredValue: value }, right) => {
            while (rows.length <= rowIndex + down) rows.push([])
            const row = rows[rowIndex + down]!
            while (row.length < at + right) row.push('')
            row[at + right] = value?.formulaValue ?? value?.stringValue ?? value?.numberValue ?? ''
          }))
        }
      }
      return Promise.resolve()
    },
    readValues: (ranges) => Promise.resolve(ranges.map((range) => {
      const [, title = '', cells] = /^'(.+)'!(.+)$/.exec(range) ?? []
      const rows = tabs.get(title) ?? []
      const [, fromColumn, fromRow, toColumn, toRow] = /^([A-Z]*)(\d+):([A-Z]*)(\d+)$/.exec(cells ?? '') ?? []
      return structuredClone(rows.slice(Number(fromRow) - 1, Number(toRow))
        .map((row) => (fromColumn ? row.slice(columnIndex(fromColumn), columnIndex(toColumn ?? '') + 1) : row)))
    })),
    writeValues: (data) => {
      writes.push(data)
      for (const { range, values } of data) {
        const [, title = '', letters = '', first] = /^'(.+)'!([A-Z]+)(\d+)/.exec(range) ?? []
        const column = columnIndex(letters)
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

  it('lần chạy thường ghi thêm tháng iPOS vừa đổi; cờ làm mới công thức đi được với mọi cách gọi', async () => {
    const now = new Date('2026-12-25T10:00:00Z')
    const first = () => Promise.resolve('2026-10-23')
    const touched = () => Promise.resolve(['2026-09', '2026-12'])
    expect(await resolveMonths([], now, first, touched)).toEqual({ months: ['2026-09', '2026-12'], currentMonth: '2026-12', refreshFormulas: false })
    expect(await resolveMonths(['--all', '--refresh-formulas'], now, first, touched))
      .toEqual({ months: ['2026-10', '2026-11', '2026-12'], currentMonth: '2026-12', refreshFormulas: true })
    expect(await resolveMonths(['--refresh-formulas'], now, first)).toMatchObject({ months: ['2026-12'], refreshFormulas: true })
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
    expect(requests).toContain('=IF(ISNUMBER(B27);B3-B27;\\"\\")')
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

  describe('thêm tháng cũ của iPOS', () => {
    const titlesOf = (sheet: ReturnType<typeof fakeSheet>) =>
      [...new Set((sheet.tabs.get('Tổng hợp')?.[0] ?? []).slice(1).filter(Boolean))]
    const spendRow = (sheet: ReturnType<typeof fakeSheet>) =>
      sheet.tabs.get('Tổng hợp')?.find((row) => row[0] === 'Chi tiêu TB/Khách hàng') ?? []

    it('khối tháng cũ chèn đúng thứ tự, khối đang có không bị ghi đè', async () => {
      const sheet = fakeSheet()
      await syncReport(sheet.client, input({ months: ['2026-11', '2026-12'] }))
      sheet.tabs.get('Tổng hợp')!.find((row) => row[0] === 'Review')![1] = 'tự gõ'
      await syncReport(sheet.client, input({ months: ['2026-09', '2026-10'] }))
      expect(titlesOf(sheet)).toEqual(['Tháng 9/2026', 'Tháng 10/2026', 'Tháng 11/2026', 'Tháng 12/2026'])
      const moved = sheet.tabs.get('Tổng hợp')!.find((row) => row[0] === 'Review')!
      expect(moved.indexOf('tự gõ')).toBe(11)
      await syncReport(sheet.client, input({ months: ['2027-01'], currentMonth: '2027-01' }))
      expect(titlesOf(sheet).at(-1)).toBe('Tháng 1/2027')
    })

    it('chỗ chèn: trước tháng lớn hơn đầu tiên, không có thì cuối', () => {
      const head = ['x', 'Tháng 11/2026', 'Tháng 11/2026', 'Tháng 1/2027', 'Tháng 1/2027']
      expect(['2026-09', '2026-12', '2027-02'].map((month) => summaryInsertColumn(head, month))).toEqual([1, 3, 5])
      expect(summaryInsertColumn([], '2026-09')).toBe(1)
    })

    it('chi tiêu mỗi khách của quán iPOS chỉ tính ngày có cả doanh thu lẫn khách; 21GAM như cũ', async () => {
      const sheet = fakeSheet()
      await syncReport(sheet.client, input())
      const [, gam, mid9, , total] = spendRow(sheet).map(String)
      expect(gam).toBe('=IF(ISNUMBER(B3);IFERROR(B3/B5;"");"")')
      const both = ["ISNUMBER('T12.2026 MID9'!B2:B32)*('T12.2026 MID9'!B2:B32>0)", "ISNUMBER('T12.2026 MID9'!J2:J32)*('T12.2026 MID9'!J2:J32>0)"].join('*')
      const [top, bottom] = ['B', 'J'].map((letter) => `SUMPRODUCT(${both};'T12.2026 MID9'!${letter}2:${letter}32)`)
      expect(mid9).toBe(`=IF(ISNUMBER(C3);IFERROR(${top}/${bottom};"");"")`)
      const blank = (text = '') => text.replaceAll('MID9', 'Blank')
      expect(total).toBe(`=IF(ISNUMBER(E3);IFERROR(SUM(B3;${top};${blank(top)})/SUM(IF(ISNUMBER(B3);N(B5);0);${bottom};${blank(bottom)});"");"")`)
    })

    const summaryRow = (sheet: ReturnType<typeof fakeSheet>, label: string) =>
      (sheet.tabs.get('Tổng hợp')?.find((row) => row[0] === label) ?? []).map(String)
    /** Doanh thu của những đêm đã chia được nguồn, tức đêm lấy số app. */
    const appRevenue = (tab: string, header = 'D') => `SUMPRODUCT(ISNUMBER('${tab}'!${header}2:${header}32)*1;'${tab}'!B2:B32)`

    it('tỉ trọng doanh thu, bill chia cho đêm lấy số app: tiền iPOS chưa chia nguồn không kéo tỉ trọng xuống', async () => {
      const sheet = fakeSheet()
      await syncReport(sheet.client, input())
      const base = `SUM(B3;${appRevenue('T12.2026 MID9')};${appRevenue('T12.2026 Blank')})`
      expect(summaryRow(sheet, 'Doanh thu MKT (wk/hl/page)')[5]).toBe(`=IF(ISNUMBER(E9);IFERROR(E9/${base};"");"")`)
      expect(summaryRow(sheet, 'Bill NV')[5]).toBe(`=IF(ISNUMBER(E12);IFERROR(E12/${base.replaceAll('!B2:B32', '!C2:C32').replace('B3', 'B6')};"");"")`)
      expect(summaryRow(sheet, 'Khách Walkin')[5]).toBe('=IF(ISNUMBER(E15);IFERROR(E15/E5;"");"")')
      const local = summaryRow(sheet, 'Doanh thu Local (gồm khách chưa phân loại)')
      expect(local.slice(1, 3)).toEqual(['=IF(ISNUMBER(B27);B3-B27;"")', `=IF(ISNUMBER(C27);${appRevenue('T12.2026 MID9')}-C27;"")`])
    })

    it('--refresh-formulas sửa cả tỉ trọng và doanh thu Local của khối cũ; dòng đã bị xoá thì bỏ qua', async () => {
      const sheet = fakeSheet()
      await syncReport(sheet.client, input())
      const rows = sheet.tabs.get('Tổng hợp')!
      const fresh = structuredClone(rows)
      const old = ['Doanh thu MKT (wk/hl/page)', 'Bill CĐT', 'Doanh thu NNN']
      for (const row of rows) if (old.includes(String(row[0]))) row[5] = 'CŨ'
      rows.find((row) => row[0] === 'Doanh thu Local (gồm khách chưa phân loại)')![2] = 'CŨ'
      rows.find((row) => row[0] === 'Doanh thu NV')![0] = 'Dòng khác'
      fresh.find((row) => row[0] === 'Doanh thu NV')![0] = 'Dòng khác'
      const result = await syncReport(sheet.client, input({ refreshFormulas: true }))
      expect(result.errors).toEqual([])
      expect(sheet.tabs.get('Tổng hợp')!.slice(1)).toEqual(fresh.slice(1))
    })

    const alert = (formula: string) => ({ type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: formula }] })
    it('ô Kiểm tra chỉ ghi "Số iPOS" thì không tô đỏ, kể cả ở tab dựng từ trước', async () => {
      const built = monthTabRequests(7, 'T12.2026 MID9', '2026-12') as { addConditionalFormatRule?: { rule: { booleanRule: { condition: object } } } }[]
      const quiet = alert('=(AB2<>"")*(AB2<>"Số iPOS")>0')
      expect(built.find((request) => request.addConditionalFormatRule)?.addConditionalFormatRule?.rule.booleanRule.condition).toEqual(quiet)

      const sheet = fakeSheet()
      await syncReport(sheet.client, input())
      const sheets = sheet.client.listSheets.bind(sheet.client)
      const ranges = [{ sheetId: 1, startRowIndex: 1, endRowIndex: 32, startColumnIndex: 28, endColumnIndex: 29 }]
      const rule = (type: string) => ({ ranges, booleanRule: { condition: { type }, format: { backgroundColor: { red: 1 } } } })
            sheet.client.listSheets = async () => (await sheets()).map((tab) => (
        tab.title === 'T12.2026 MID9' ? { ...tab, conditionalFormats: [rule('BLANK'), rule('NOT_BLANK')] } : tab))
      const id = (await sheets()).find((tab) => tab.title === 'T12.2026 MID9')?.sheetId
      sheet.batches.length = 0
      await syncReport(sheet.client, input({ refreshFormulas: true }))
      const updates = sheet.batches.flat().filter((request) => 'updateConditionalFormatRule' in request)
      expect(updates).toEqual([{ updateConditionalFormatRule: { sheetId: id, index: 1, rule: {
        ranges, booleanRule: { condition: alert('=(AC2<>"")*(AC2<>"Số iPOS")>0'), format: { backgroundColor: { red: 1 } } },
      } } }])
    })

    /** File dựng bằng bản cũ: có tháng 11, 12, công thức cũ, và ô người khác gõ thêm. */
    async function oldFile() {
      const sheet = fakeSheet()
      await syncReport(sheet.client, input({ months: ['2026-11', '2026-12'] }))
      for (const at of [1, 2, 3, 4, 6, 7, 8, 9]) spendRow(sheet)[at] = 'CŨ'
      return sheet
    }

    it('--refresh-formulas chỉ ghi ô chi tiêu, tỉ trọng, Local và tuần đầu tháng; không có cờ thì không ghi', async () => {
      const sheet = await oldFile()
      await syncReport(sheet.client, input({ months: ['2026-10'] }))
      expect(spendRow(sheet).filter((cell) => cell === 'CŨ')).toHaveLength(8)
      const week = (title: string) => String(sheet.tabs.get(title)?.[35]?.[1])
      expect(week('T11.2026 MID9')).toBe('=IF(COUNT(B2:B2)=0;"";SUM(B2:B2))')

      const before = structuredClone([...sheet.tabs])
      const result = await syncReport(sheet.client, input({ refreshFormulas: true }))
      expect(result.errors).toEqual([])
      expect(week('T11.2026 MID9')).toBe(`=IF(COUNT('T10.2026 MID9'!B27:B32;B2:B2)=0;"";SUM('T10.2026 MID9'!B27:B32;B2:B2))`)
      expect(spendRow(sheet).map((cell, at) => (cell === 'CŨ' ? at : -1)).filter((at) => at >= 0)).toEqual([6, 11])
      expect(spendRow(sheet)[7]).toContain("'T11.2026 MID9'!B2:B32")

      const changed = before.flatMap(([title, rows]) => (sheet.tabs.get(title) ?? []).flatMap((row, index) =>
        row.flatMap((cell, at) => (cell === rows[index]?.[at] ? [] : [`${title}|${String(rows[index]?.[0])}`]))))
      // Sheet giả không dời tham chiếu khi chèn cột, nên ô tỉ trọng và Local của khối bị dời cũng hiện là đổi.
      const refreshed = [
        'Chi tiêu TB/Khách hàng', 'Doanh thu Local (gồm khách chưa phân loại)', 'Doanh thu NNN',
        ...['MKT (wk/hl/page)', 'CĐT', 'NV'].flatMap((source) => [`Bill ${source}`, `Doanh thu ${source}`]),
      ]
      const expected = [...refreshed.map((label) => `Tổng hợp|${label}`), ...VENUES.map((venue) => `T11.2026 ${venue.name}|26/10 - 01/11`)]
      expect([...new Set(changed)].filter((cell) => !expected.includes(cell))).toEqual([])
    })

    it('cột bị dời hoặc dòng tuần bị xê dịch: theo tiêu đề, hoặc báo lỗi chứ không ghi bừa', async () => {
      const sheet = await oldFile()
      for (const row of sheet.tabs.get('T11.2026 MID9')!.slice(0, 32)) row.splice(1, 0, row.length > 1 ? 'Thêm' : '')
      sheet.tabs.get('T12.2026 Blank')![35]![0] = 'khác'
      const result = await syncReport(sheet.client, input({ refreshFormulas: true }))
      expect(spendRow(sheet)[2]).toContain("'T11.2026 MID9'!C2:C32")
      expect(result.errors).toEqual([expect.stringContaining('T12.2026 Blank')])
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
