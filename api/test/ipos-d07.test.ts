import { describe, expect, it } from 'vitest'

import { AppError } from '../src/errors/app-error.js'
import { parseD07 } from '../src/modules/ipos/d07.js'
import { buildD07, buildXlsx, SECRETS, zip, type FakeBill, type FakeOptions } from './support/ipos-file.js'

const bill = (over: Partial<FakeBill> = {}): FakeBill => ({
  code: 'MA1', number: '01000001', out: '2030-10-24T23:15:00', table: 'S01 - KHU S', method: 'Tiền mặt', gross: 200_000, fee: 20_000, ...over,
})
const OTHER = 'QUÁN KIA'
const period = { from: '2030-10-24', to: '2030-10-24' }
const parse = (bills: FakeBill[], kind: 'SHORT' | 'LONG' = 'SHORT', options: FakeOptions = period, name = 'x.xlsx') =>
  parseD07(buildD07(kind, [
    { id: '900001', name: 'QUÁN MÌNH', bills }, { id: '900002', name: OTHER, bills: [bill({ code: 'KIA', number: '02' })] },
  ], options), name, '900001')

function failure(work: () => unknown): AppError {
  try {
    work()
  } catch (error) {
    if (error instanceof AppError) return error
    throw error
  }
  throw new Error('Đáng lẽ phải báo lỗi.')
}

describe('đọc file D07', () => {
  const two = [bill({ in: '21:04' }), bill({ code: 'MA2', number: '01000002', out: '2030-10-25T00:20:00', in: '23:50', method: 'VISA', gross: 100_000, discount: 10_000, fee: 9_000 })]

  it('hai kiểu file của cùng một đêm cho cùng danh sách bill, bỏ dòng cộng theo nhóm', () => {
    const short = parse(two).bills
    expect(short).toEqual(parse(two, 'LONG', {}).bills)
    expect(short).toEqual([
      { code: 'MA1', night: '2030-10-24', openedAt: new Date('2030-10-24T14:04:00Z'), closedAt: new Date('2030-10-24T16:15:00Z'), table: 'S01 - KHU S',
        method: 'CASH', grossVnd: 200_000, discountVnd: 0, serviceFeeVnd: 20_000, taxVnd: 0, totalVnd: 220_000 },
      { code: 'MA2', night: '2030-10-24', openedAt: new Date('2030-10-24T16:50:00Z'), closedAt: new Date('2030-10-24T17:20:00Z'), table: 'S01 - KHU S',
        method: 'CARD', grossVnd: 100_000, discountVnd: 10_000, serviceFeeVnd: 9_000, taxVnd: 0, totalVnd: 99_000 },
    ])
  })

  it('khoảng ngày lấy từ tiêu đề, rồi tên file, rồi bill', () => {
    expect(parse(two).period).toEqual({ from: '2030-10-24', to: '2030-10-24', source: 'TITLE' })
    expect(parse(two, 'LONG', {}, 'd07-24-10-2030-to-25-10-2030.xlsx').period).toEqual({ from: '2030-10-24', to: '2030-10-25', source: 'FILE_NAME' })
    expect(parse(two, 'LONG', {}).period).toEqual({ from: '2030-10-24', to: '2030-10-24', source: 'BILLS' })
    // Tên file ghi ngày không có thật hoặc ngược thì không tin.
    expect(parse(two, 'LONG', {}, 'd07-31-02-2030-to-25-10-2030.xlsx').period.source).toBe('BILLS')
    expect(parse(two, 'LONG', {}, 'd07-25-10-2030-to-24-10-2030.xlsx').period.source).toBe('BILLS')
  })

  it.each([['2030-10-25T04:59:00', '2030-10-24'], ['2030-10-25T05:30:00', '2030-10-24'], ['2030-10-25T14:59:00', '2030-10-24'],
    ['2030-10-25T15:00:00', '2030-10-25']])('trả tiền lúc %s thuộc đêm %s', (out, night) => {
    expect(parse([bill({ out })], 'LONG', {}).bills[0]?.night).toBe(night)
  })

  it('hình thức trả', () => {
    const methods = ['Tiền mặt', 'TRANSFER', 'ATM', 'VISA', 'MASTER', 'MOMO']
    const file = parse(methods.map((method, i) => bill({ code: `M${i}`, number: String(i + 1), method })))
    expect(file.bills.map((item) => item.method)).toEqual(['CASH', 'BANK_TRANSFER', 'CARD', 'CARD', 'CARD', 'OTHER'])
    expect(file.unknownMethods).toEqual(['MOMO'])
  })

  it('bill giảm hết còn 0 đồng vẫn hợp lệ', () => {
    expect(parse([bill({ discount: 200_000, fee: 0 })]).bills[0]).toMatchObject({ grossVnd: 200_000, totalVnd: 0 })
  })

  it('quán kia có bill sai thì quán mình vẫn đọc được', () => {
    const bytes = buildD07('LONG', [{ id: '900001', name: 'A', bills: [bill()] }, { id: '900002', name: OTHER, bills: [bill({ total: 1 })] }])
    expect(parseD07(bytes, 'x.xlsx', '900001').bills).toHaveLength(1)
  })
})

describe('từ chối file D07', () => {
  const cases: [string, () => unknown, number | undefined][] = [
    ['IPOS_FILE_UNREADABLE', () => parseD07(Buffer.from('không phải excel'), 'x.xlsx', '900001'), undefined],
    ['IPOS_FILE_UNREADABLE', () => parseD07(buildD07('LONG', [{ id: '900001', name: 'A', bills: [bill()] }]).subarray(0, 400), 'x', '900001'), undefined],
    ['IPOS_STORE_MISSING', () => parseD07(buildD07('LONG', [{ id: '900002', name: OTHER, bills: [bill()] }]), 'x.xlsx', '900001'), undefined],
    ['IPOS_WRONG_REPORT', () => parseD07(buildXlsx('LONG', [{ name: '900001-A', rows: [['Mã hàng', 'Tên hàng'], ['X', 'Y']] }]), 'x', '900001'), undefined],
    ['IPOS_COLUMN_MISSING', () => parse([bill()], 'LONG', { dropColumn: 'Phí dịch vụ' }), undefined],
    ['IPOS_NO_BILLS', () => parse([]), undefined],
    ['IPOS_DUPLICATE_CODE', () => parse([bill(), bill({ number: '9' })], 'LONG', {}), 3],
    ['IPOS_BAD_VALUE', () => parse([bill({ code: '' })], 'LONG', {}), 2],
    ['IPOS_BAD_VALUE', () => parse([bill({ gross: 1.5, total: 20_001.5 })], 'LONG', {}), 2],
    ['IPOS_BAD_VALUE', () => parse([bill({ out: '2030-13-24T23:15:00' })], 'LONG', {}), 2],
    ['IPOS_BAD_VALUE', () => parse([bill({ in: '25:00' })], 'LONG', {}), 2],
    // Dòng 1 tiêu đề, 2 tên cột, 3 dòng nhóm.
    ['IPOS_BILL_MISMATCH', () => parse([bill(), bill({ code: 'MA2', number: '2', total: 5 })]), 5],
    ['IPOS_TOTAL_MISMATCH', () => parse([bill()], 'LONG', { totalOff: 1_000 }), undefined],
    ['IPOS_BILL_OUTSIDE_PERIOD', () => parse([bill({ out: '2030-10-26T23:15:00' })]), 4],
  ]
  it.each(cases)('%s (%#)', (code, work, row) => {
    const error = failure(work)
    expect(error).toMatchObject({ status: 422, code })
    expect(error.details?.row).toBe(row)
    const text = JSON.stringify([error.message, error.details])
    for (const secret of [...SECRETS, OTHER]) expect(text).not.toContain(secret)
  })

  it('báo đúng khi tải nhầm báo cáo khác', () => {
    expect(failure(cases[3]![1]).message).toBe('Đây không phải báo cáo D07 - Bảng kê chi tiết hoá đơn bán hàng.')
  })

  it('file nén phình quá 40 MB bị chặn trước khi đọc', () => {
    const bomb = zip([['xl/workbook.xml', Buffer.alloc(41 * 1024 * 1024, 32)]])
    expect(failure(() => parseD07(bomb, 'x.xlsx', '900001')).code).toBe('IPOS_FILE_TOO_LARGE')
  })

  describe('file dựng để phá bị từ chối nhanh', () => {
    const withSheet = (sheet: string, shared = '') => zip([
      ['xl/workbook.xml', '<workbook><sheets><sheet name="900001-NHÀ" sheetId="1" r:id="rId1" /></sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml" /></Relationships>'],
      ['xl/worksheets/sheet1.xml', sheet], ['xl/sharedStrings.xml', shared],
    ])
    it.each<[string, () => Buffer, string]>([
      ['dòng không đóng', () => withSheet('<row>'.repeat(60_000)), 'IPOS_FILE_UNREADABLE'],
      ['ô không đóng', () => withSheet(`<row>${'<c>'.repeat(60_000)}</row>`), 'IPOS_FILE_UNREADABLE'],
      ['giá trị không đóng', () => withSheet(`<row><c>${'<v>'.repeat(60_000)}</c></row>`), 'IPOS_FILE_UNREADABLE'],
      ['chữ chung không đóng', () => withSheet('<row></row>', '<si>'.repeat(60_000)), 'IPOS_FILE_UNREADABLE'],
      ['cột quá xa', () => withSheet('<row><c r="XFD1"/></row>'.repeat(1_000)), 'IPOS_FILE_UNREADABLE'],
      ['quá nhiều dòng', () => withSheet('<row></row>'.repeat(60_000)), 'IPOS_FILE_TOO_LARGE'],
      ['quá nhiều ô', () => withSheet('<row><c r="GR1"/></row>'.repeat(40_000)), 'IPOS_FILE_TOO_LARGE'],
    ])('%s', (_name, build, code) => {
      const bytes = build()
      const start = performance.now()
      expect(failure(() => parseD07(bytes, 'x.xlsx', '900001')).code).toBe(code)
      expect(performance.now() - start).toBeLessThan(1_500)
    })
  })

  it('kết quả không mang thông tin khách, nhân viên hay quán kia', () => {
    const text = JSON.stringify(parse([bill()]))
    for (const secret of [...SECRETS, OTHER]) expect(text).not.toContain(secret)
  })
})
