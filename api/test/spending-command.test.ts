import { describe, expect, it } from 'vitest'

import { parseAmountVnd } from '../src/modules/spending/amount.js'
import { parseSpendingCommand } from '../src/modules/spending/command.js'

describe('đọc lệnh trong nhóm Telegram', () => {
  it.each([
    '/đề xuất', '/de xuat', '/dexuat', '/de_xuat', '/ĐỀ XUẤT', '/Đề_Xuất', '/đề xuất@quan_bot', '/dexuat@quan_bot',
    '  /đề  xuất', '/đề\u00a0xuất', '/đề xuất:', '/đề xuất'.normalize('NFD'),
  ])('%s là đề xuất', (command) => {
    expect(parseSpendingCommand(`${command} cọc tiền đồng phục 10 triệu`))
      .toEqual({ kind: 'PROPOSE', content: 'cọc tiền đồng phục 10 triệu' })
  })

  it('nội dung giữ nguyên dấu, chữ hoa và xuống dòng', () => {
    expect(parseSpendingCommand('/đề xuất\nMua Loa\n- 2 cái: 5tr\n')).toEqual({ kind: 'PROPOSE', content: 'Mua Loa\n- 2 cái: 5tr' })
    expect(parseSpendingCommand('/de xuat Ứng lương'.normalize('NFD'))).toEqual({ kind: 'PROPOSE', content: 'Ứng lương' })
  })

  it.each([
    ['/duyệt', null], ['/duyet', null], ['/DUYỆT', null], ['/duyệt@quan_bot', null], ['/duyệt'.normalize('NFD'), null],
    ['/duyệt 123', 123], ['/duyet #123', 123], ['/duyệt@quan_bot 7 ', 7],
  ])('%s là duyệt', (text, code) => {
    expect(parseSpendingCommand(text)).toEqual({ kind: 'APPROVE', code })
  })

  it.each([
    ['/từ chối chưa cần', 'chưa cần'], ['/tu choi', null], ['/tuchoi giá cao', 'giá cao'], ['/tu_choi@quan_bot  ', null],
    ['/TỪ CHỐI để tháng sau', 'để tháng sau'],
  ])('%s là từ chối', (text, reason) => {
    expect(parseSpendingCommand(text)).toEqual({ kind: 'REJECT', reason })
  })

  it.each(['/đề xuất', '/dexuat@quan_bot  ', '/đề xuất:', '/duyệt abc', '/duyệt 12 nhé', '/duyệt 12345678901'])('%s là lệnh chưa rõ', (text) => {
    expect(parseSpendingCommand(text)).toEqual({ kind: 'UNCLEAR' })
  })

  it.each([
    '', 'duyệt', 'em /duyệt nhé', '/start', '/duyệtxyz', '/duyệt_xyz', '/dexuatx', '/đề', '/đề nghị mua loa', '/từ', '/từ từ đã', '/ duyệt',
  ])('%j không phải lệnh', (text) => {
    expect(parseSpendingCommand(text)).toBeNull()
  })
})

describe('đọc số tiền', () => {
  it.each([
    ['cọc tiền đồng phục 10 triệu', 10_000_000], ['10tr', 10_000_000], ['10 củ', 10_000_000], ['10 TRIỆU đồng', 10_000_000],
    ['10 triệu'.normalize('NFD'), 10_000_000], ['0,5 triệu', 500_000],
    ['1tr5', 1_500_000], ['1,5 triệu', 1_500_000], ['1.5tr', 1_500_000], ['1 triệu 500', 1_500_000], ['1tr500', 1_500_000],
    ['1 triệu 500 nghìn', 1_500_000], ['1tr500k', 1_500_000], ['1 triệu rưỡi', 1_500_000], ['1 triệu 2', 1_200_000],
    ['500k', 500_000], ['500 nghìn', 500_000], ['500 ngàn', 500_000], ['1.500k', 1_500_000],
    ['1.500.000đ', 1_500_000], ['1500000 vnd', 1_500_000], ['1,500,000', 1_500_000], ['ứng 500.000 ăn khuya', 500_000],
    ['1 tỷ 200 triệu', 1_200_000_000], ['100 tỷ', 100_000_000_000],
    ['mua 2 loa 5tr', 5_000_000], ['5tr, 2 loa', 5_000_000], ['ngày 09/01 cọc 5tr', 5_000_000], ['phòng 302: 5tr', 5_000_000],
    ['5tr cho 0912345678', 5_000_000], ['cọc 10 triệu (10.000.000đ)', 10_000_000], ['5tr.', 5_000_000],
    ['cọc 5tr\n2 loa', 5_000_000],
  ])('%s → %i', (text, amount) => {
    expect(parseAmountVnd(text)).toBe(amount)
  })

  it.each([
    'mua loa', '2 loa', 'phòng 302', '09/01', '0912345678', '0912.345.678', '+84912345678', 'stk 19001234567',
    '5tr hoặc 6tr', '5-6 triệu', '5 đến 6 triệu', '5 hoặc 6tr', '5tr x 2', '2 x 5tr', '5tr/tháng', 'mỗi người 500k', '10 triệu 2 loa',
    '1 triệu 50', '1,250 triệu', '5 trăm nghìn', '0đ', '0 triệu', '2đ', '101 tỷ', '100.000.000.001đ', '99999999999999999999 triệu', '1.5đ',
    '5 trai', '2 ti vi', 'dây 10m', '1.500',
  ])('%s là chưa rõ', (text) => {
    expect(parseAmountVnd(text)).toBeNull()
  })
})
