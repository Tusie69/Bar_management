import { describe, expect, it } from 'vitest'

import { matchNight, nightStatus, type Side } from '../src/modules/ipos/match.js'

const at = (time: string) => new Date(`2030-10-24T${time}:00Z`)
const side = (id: string, time: string, goodsVnd = 100_000, over: Partial<Side> = {}): Side =>
  ({ id, tables: ['A1'], closedAt: at(time), goodsVnd, totalVnd: goodsVnd, method: 'CASH', ...over })
/** Gọn để so: `i1+a1 MATCHED`. */
const pairsOf = (ipos: Side[], app: Side[]) => matchNight(ipos, app).pairs.map((pair) => `${pair.ipos.id}+${pair.app.id} ${pair.kind}`).sort()
const ids = (sides: Side[]) => sides.map((item) => item.id).sort()

describe('ghép bill trong một đêm', () => {
  it('cùng bàn, cùng tiền món', () => {
    expect(pairsOf([side('i1', '16:00')], [side('a1', '16:05')])).toEqual(['i1+a1 MATCHED'])
  })

  it('cùng tiền món, khác bàn hoặc bàn không đổi được', () => {
    expect(pairsOf([side('i1', '16:00')], [side('a1', '16:05', 100_000, { tables: ['B2'] })])).toEqual(['i1+a1 MATCHED_OTHER_TABLE'])
    expect(pairsOf([side('i1', '16:00', 100_000, { tables: [] })], [side('a1', '16:05')])).toEqual(['i1+a1 MATCHED_OTHER_TABLE'])
    expect(pairsOf([side('i1', '16:00', 100_000, { tables: [] })], [side('a1', '16:05', 100_000, { tables: [] })])).toEqual(['i1+a1 MATCHED_OTHER_TABLE'])
  })

  it('cùng bàn, khác tiền món; bill app nhiều bàn chỉ cần trùng một', () => {
    expect(pairsOf([side('i1', '16:00')], [side('a1', '16:05', 90_000, { tables: ['B2', 'A1'] })])).toEqual(['i1+a1 AMOUNT_DIFF'])
  })

  it('khác cả bàn lẫn tiền thì không ghép', () => {
    const result = matchNight([side('i1', '16:00')], [side('a1', '16:00', 90_000, { tables: ['B2'] })])
    expect(result).toMatchObject({ pairs: [], ambiguousIds: [] })
    expect([ids(result.iposOnly), ids(result.appOnly)]).toEqual([['i1'], ['a1']])
  })

  it('cách 30 phút còn ghép, 31 phút thì không', () => {
    expect(pairsOf([side('i1', '16:00')], [side('a1', '16:30')])).toHaveLength(1)
    expect(pairsOf([side('i1', '16:00')], [side('a1', '15:30')])).toHaveLength(1)
    expect(pairsOf([side('i1', '16:00')], [side('a1', '16:31')])).toEqual([])
  })

  it('chọn bill gần giờ hơn, và cùng bàn được xét trước khác bàn', () => {
    expect(pairsOf([side('i1', '16:00'), side('i2', '16:20')], [side('a1', '16:19'), side('a2', '16:02')])).toEqual(['i1+a2 MATCHED', 'i2+a1 MATCHED'])
    expect(pairsOf([side('i1', '16:00')], [side('a1', '16:00', 100_000, { tables: ['B2'] }), side('a2', '16:25')])).toEqual(['i1+a2 MATCHED'])
  })

  it('hai bill giống hệt ở cả hai bên thành hai cặp', () => {
    const result = matchNight([side('i1', '16:00'), side('i2', '16:00')], [side('a1', '16:00'), side('a2', '16:00')])
    expect(result.pairs).toHaveLength(2)
    expect(result.ambiguousIds).toEqual([])
  })

  it('hai bill iPOS giống hệt mà app chỉ có một: không đoán, để cả ba lại', () => {
    const result = matchNight([side('i1', '16:00'), side('i2', '16:00')], [side('a1', '16:05')])
    expect(result.pairs).toEqual([])
    expect([...result.ambiguousIds].sort()).toEqual(['a1', 'i1', 'i2'])
    expect([ids(result.iposOnly), ids(result.appOnly)]).toEqual([['i1', 'i2'], ['a1']])
    expect(nightStatus(result, true)).toBe('DIFFERENT')
  })

  it('bill giống hệt ở cả hai bên vẫn ghép đủ khi giờ app có giây hoặc lệch nhau vài phút', () => {
    const exact = (id: string, time: string) => side(id, '16:00', 100_000, { closedAt: new Date(`2030-10-24T${time}Z`) })
    const twins = [side('i1', '16:15'), side('i2', '16:15')]
    for (const app of [
      [exact('a1', '16:15:12.345'), exact('a2', '16:15:48.900')],
      [exact('a1', '16:15:12'), exact('a2', '16:16:30')],
      [exact('a1', '16:14:12'), exact('a2', '16:22:30')],
    ]) {
      const result = matchNight(twins, app)
      expect(result.pairs).toHaveLength(2)
      expect(result.ambiguousIds).toEqual([])
      expect(nightStatus(result, true)).toBe('MATCHED')
    }
    // Khu Social: không bên nào đổi được bàn.
    const social = matchNight(twins.map((bill) => ({ ...bill, tables: [] })), [exact('a1', '16:15:12'), exact('a2', '16:19:00')].map((bill) => ({ ...bill, tables: [] })))
    expect(social.pairs.map((pair) => pair.kind)).toEqual(['MATCHED_OTHER_TABLE', 'MATCHED_OTHER_TABLE'])
  })

  it('bill giống hệt mà bên kia thừa một: ghép các bill gần giờ nhất, bill xa nhất còn lại', () => {
    const result = matchNight([side('i1', '16:15'), side('i2', '16:15')], [side('a1', '16:15'), side('a2', '16:17'), side('a3', '16:40')])
    expect(result.pairs).toHaveLength(2)
    expect(ids(result.appOnly)).toEqual(['a3'])
    expect(result.ambiguousIds).toEqual([])
    const mirrored = matchNight([side('i1', '16:15'), side('i2', '16:17'), side('i3', '16:40')], [side('a1', '16:15'), side('a2', '16:15')])
    expect([ids(mirrored.iposOnly), mirrored.ambiguousIds]).toEqual([['i3'], []])
  })

  it('không giành bill gần với bill khác hơn', () => {
    const result = matchNight([side('i1', '16:15'), side('i2', '16:15'), side('i3', '16:18')], [side('a1', '16:15'), side('a2', '16:18')])
    expect(result.pairs.map((pair) => [pair.ipos.id, pair.app.id])).toEqual([['i3', 'a2']])
    expect([...result.ambiguousIds].sort()).toEqual(['a1', 'i1', 'i2'])
  })

  it('lệch tiền: hai bill cùng bàn, cùng giờ mà bên kia khác tiền nhau thì không đoán', () => {
    const result = matchNight([side('i1', '16:15'), side('i2', '16:15')], [side('a1', '16:15', 90_000), side('a2', '16:16', 80_000)])
    expect(result.pairs).toEqual([])
    expect([...result.ambiguousIds].sort()).toEqual(['a1', 'i1', 'i2'])
  })

  it('bill 0 đồng đứng riêng', () => {
    const result = matchNight(
      [side('i1', '16:00'), side('i0', '16:00', 100_000, { totalVnd: 0 })], [side('a1', '16:00'), side('a0', '16:00', 0, { totalVnd: 0 })])
    expect(result.pairs).toHaveLength(1)
    expect([ids(result.zero.ipos), ids(result.zero.app)]).toEqual([['i0'], ['a0']])
    expect(nightStatus(result, true)).toBe('MATCHED')
  })

  it('khác hình thức trả vẫn khớp, chỉ đánh dấu', () => {
    const result = matchNight([side('i1', '16:00')], [side('a1', '16:00', 100_000, { method: 'CARD' })])
    expect(result.pairs[0]).toMatchObject({ kind: 'MATCHED', methodDiffers: true })
    expect(nightStatus(result, true)).toBe('MATCHED')
  })

  it('đảo thứ tự đầu vào cho cùng kết quả', () => {
    const ipos = [side('i1', '16:00'), side('i2', '16:00'), side('i3', '16:10', 50_000), side('i4', '16:12', 70_000, { tables: ['B2'] })]
    const app = [side('a1', '16:00'), side('a2', '16:00'), side('a3', '16:11', 55_000), side('a4', '16:20', 70_000)]
    const forward = pairsOf(ipos, app)
    expect(forward).toHaveLength(4)
    expect(pairsOf([...ipos].reverse(), [...app].reverse())).toEqual(forward)
  })
})

describe('trạng thái đêm', () => {
  const status = (ipos: Side[], app: Side[], covered = true) => nightStatus(matchNight(ipos, app), covered)

  it('bốn trạng thái', () => {
    expect(status([side('i1', '16:00')], [side('a1', '16:00')])).toBe('MATCHED')
    expect(status([side('i1', '16:00')], [])).toBe('NO_APP_BILLS')
    expect(status([], [side('a1', '16:00')], false)).toBe('NO_IPOS_FILE')
    expect(status([], [side('a1', '16:00')])).toBe('DIFFERENT')
    expect(status([side('i1', '16:00')], [side('a1', '16:00', 90_000)])).toBe('DIFFERENT')
  })

  it('tổng hai bên bằng nhau nhưng từng bill lệch thì vẫn là lệch', () => {
    expect(status([side('i1', '16:00', 100_000), side('i2', '20:00', 50_000)], [side('a1', '16:00', 90_000), side('a2', '20:00', 60_000)])).toBe('DIFFERENT')
  })
})
