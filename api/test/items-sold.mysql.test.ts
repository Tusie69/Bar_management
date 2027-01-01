/** Món đã bán: mỗi đêm một nguồn, cùng luật với doanh thu. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { saveLines, type ItemLine } from '../src/modules/ipos/item-lines.js'
import { itemsSold, mergeItems, withoutReusedCodes, type SoldRow } from '../src/modules/reports/items-sold.repository.js'
import type { BillView } from '../src/modules/bills/bill.model.js'
import type { RefundPreviewView } from '../src/modules/bills/refund.repository.js'
import { issue, pay } from './support/bill-split-fixture.js'
import { enable, get, key, mysqlDescribe, ok, post, rows } from './support/cashier-fixture.js'
import { actor, clearFixture, initializeFixture, otherVenueId } from './support/integration-fixture.js'
import { configureIpos, IPOS_NIGHT, iposBill, iposRange, loadIpos, owner, setStoredAppFrom } from './support/ipos-nights.js'
import { insertMenuVariant } from './support/menu-fixture.js'
import { resetLeaderFixture, submit, TABLE_B, visitAt, type LeaderFixture } from './support/leader-fixture.js'

const sold = (over: Partial<SoldRow> = {}): SoldRow => ({
  source: 'IPOS', date: '2026-10-24', code: '', name: 'Gin Tonic', groupName: null, quantity: 1, amountVnd: 100_000, ...over,
})

describe('gộp món theo tên', () => {
  it('khác hoa thường, dấu cách, kiểu gõ dấu là một; khác chữ là hai; hiện tên mới nhất', () => {
    const items = mergeItems([[
      sold({ name: 'GIN  TONIC', date: '2026-10-23', groupName: 'Rượu' }), sold({ source: 'APP', date: '2026-10-25', name: 'Gin Tonic' }),
      sold({ name: 'Gin Tonic Ly', amountVnd: 10 }), sold({ name: 'Trà đào'.normalize('NFD'), amountVnd: 5 }), sold({ name: 'Trà đào', amountVnd: 1 }),
    ]])
    expect(items).toEqual([
      { name: 'Gin Tonic', groupName: 'Rượu', quantity: 2, amountVnd: 200_000, sources: ['APP', 'IPOS'] },
      { name: 'Gin Tonic Ly', groupName: null, quantity: 1, amountVnd: 10, sources: ['IPOS'] },
      { name: 'Trà đào', groupName: null, quantity: 2, amountVnd: 6, sources: ['IPOS'] },
    ])
  })

  it('nhiều quán bán cùng tên thì cộng lại', () => {
    expect(mergeItems([[sold()], [sold({ name: 'gin tonic', quantity: 2 })]])).toMatchObject([{ quantity: 3, amountVnd: 200_000 }])
  })

  it('mã iPOS đổi tên thì gộp về tên mới nhất, nhưng mã của quán này không kéo theo quán kia', () => {
    const renamed = [sold({ code: 'A', name: 'Tên cũ', date: '2026-10-23' }), sold({ code: 'A', name: 'Tên mới' })]
    expect(mergeItems([renamed, [sold({ code: 'A', name: 'Món khác' })]]).map(({ name, quantity }) => [name, quantity])).toEqual([
      ['Tên mới', 2], ['Món khác', 1],
    ])
  })

  it('mã iPOS bị dùng lại cho món khác thì tách theo tên, mã còn lại vẫn gộp', () => {
    const rows = [
      sold({ code: 'NUOC', name: 'Nước A', date: '2026-10-23', quantity: 3 }), sold({ code: 'NUOC', name: 'Nước B' }),
      sold({ code: 'A', name: 'Tên cũ', date: '2026-10-23', amountVnd: 1 }), sold({ code: 'A', name: 'Tên mới', amountVnd: 1 }),
    ]
    expect(mergeItems([withoutReusedCodes(rows, ['NUOC'])]).map(({ name, quantity }) => [name, quantity])).toEqual([
      ['Nước A', 3], ['Nước B', 1], ['Tên mới', 2],
    ])
  })
})

mysqlDescribe('món đã bán (MySQL)', () => {
  let f: LeaderFixture
  const line = (lineNo: number, itemName: string, amountVnd: number, quantity = 1): ItemLine => ({
    lineNo, itemCode: `M-${itemName}`, itemName, groupName: 'Rượu', unit: 'LY', quantity, unitPriceVnd: 0, amountVnd,
  })
  const save = async (code: string, gross: number, lines: ItemLine[], discountVnd = 0) => {
    const connection = await databasePool.getConnection()
    try {
      const feeVnd = gross / 10
      await saveLines(connection, actor, [{ code, feeVnd, discountVnd, totalVnd: gross + feeVnd - discountVnd, lines }])
    } finally { connection.release() }
  }
  const report = () => itemsSold([owner], iposRange, '2026-11-01')
  const brief = async () => (await report()).items.map(({ name, quantity, amountVnd, sources }) => [name, quantity, amountVnd, sources.join()])

  /** Bill app đã thu 10 bia, đưa về ngày `date`. */
  const appBeer = async (date = IPOS_NIGHT): Promise<BillView> => {
    const visitId = await visitAt()
    await ok(submit(f.owner, visitId, [{ ...f.beer, quantity: 10 }]))
    const bill = await issue(f.cashier, visitId)
    await ok(pay(f.cashier, bill.id))
    await rows('UPDATE bills SET business_date = ?', [date])
    return bill
  }
  const beerName = async () => (await rows<{ item_name: string }>("SELECT item_name FROM bill_lines WHERE item_code = 'BIA'"))[0]!.item_name

  beforeAll(initializeFixture)
  beforeEach(async () => {
    f = await resetLeaderFixture()
    await enable('voidPaid', 'cashDrawer')
    await ok(post(f.cashier, '/cash-drawer/shifts', { openingVnd: 1_000_000, idempotencyKey: key() }))
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('quán không khai iPOS: món của bill đã thu, trừ phần đã hoàn cả số lượng lẫn tiền; bill chưa thu không tính', async () => {
    const unpaid = await visitAt(TABLE_B)
    await ok(submit(f.owner, unpaid, [{ ...f.wine, quantity: 1 }]))
    await issue(f.cashier, unpaid)
    const bill = await appBeer()
    const name = await beerName()
    expect(await brief()).toEqual([[name, 10, 500_000, 'APP']])
    const orderLineId = Number((await rows<{ id: number }>("SELECT id FROM sales_order_lines WHERE item_code = 'BIA'"))[0]!.id)
    const items = [{ orderLineId, quantity: 3, returnKind: 'NOT_MADE' }]
    const { preview } = await ok<{ preview: RefundPreviewView }>(post(f.owner, `/bills/${bill.id}/refunds/preview`, { items }))
    await ok(post(f.owner, `/bills/${bill.id}/refunds`,
      { items, method: 'CASH', reason: 'Khách trả món', expectedAmountVnd: preview.amountVnd, idempotencyKey: key() }))
    expect(await brief()).toEqual([[name, 7, 350_000, 'APP']])
    await rows('UPDATE bill_refund_lines SET quantity = 10')
    expect(await brief()).toEqual([])
  })

  it('mỗi đêm một nguồn: đêm iPOS không lấy món app, từ ngày chuyển thì ngược lại', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 100_000, { out: '2026-10-23T23:00:00' }), iposBill('I2', 200_000)])
    await save('I1', 100_000, [line(1, 'Soju', 100_000)])
    await save('I2', 200_000, [line(1, 'Soju', 150_000, 2), line(2, 'Bia lạ', 50_000)])
    await appBeer()
    expect(await brief()).toEqual([['Soju', 3, 250_000, 'IPOS'], ['Bia lạ', 1, 50_000, 'IPOS']])
    await setStoredAppFrom(IPOS_NIGHT)
    expect(await brief()).toEqual([[await beerName(), 10, 500_000, 'APP'], ['Soju', 1, 100_000, 'IPOS']])
  })

  it('món chỉ khác dấu không bị gộp, ở cả món iPOS không có mã lẫn món app', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 300_000)])
    await save('I1', 300_000, [
      { ...line(1, 'Mojito dừa', 100_000), itemCode: '' }, { ...line(2, 'Mojito dứa', 200_000, 2), itemCode: '' },
    ])
    expect(await brief()).toEqual([['Mojito dứa', 2, 200_000, 'IPOS'], ['Mojito dừa', 1, 100_000, 'IPOS']])
    await setStoredAppFrom(IPOS_NIGHT)
    const visitId = await visitAt()
    await ok(submit(f.owner, visitId, [{ ...f.beer, quantity: 1 }, { ...f.wine, quantity: 1 }]))
    const bill = await issue(f.cashier, visitId)
    await ok(pay(f.cashier, bill.id))
    await rows('UPDATE bills SET business_date = ?', [IPOS_NIGHT])
    await rows("UPDATE bill_lines SET item_name = IF(item_code = 'BIA', 'Mojito dừa', 'Mojito dứa')")
    expect(await brief()).toEqual([['Mojito dứa', 1, 900_000, 'APP'], ['Mojito dừa', 1, 50_000, 'APP']])
  })

  it('bill 0 đồng vì giảm hết vẫn đếm món; bill bị gỡ hoặc đổi tổng ở lần nhập D07 sau thì hết tính và báo thiếu', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000), iposBill('FREE', 100_000, { fee: 0, discount: 100_000 })])
    expect((await report()).missingItemNights).toBe(1)
    await save('I1', 200_000, [line(1, 'Soju', 200_000)])
    const connection = await databasePool.getConnection()
    await saveLines(connection, actor, [{ code: 'FREE', feeVnd: 0, discountVnd: 100_000, totalVnd: 0, lines: [line(1, 'Soju', 100_000, 2)] }])
    connection.release()
    expect(await report()).toMatchObject({ missingItemNights: 0, items: [{ name: 'Soju', quantity: 3, amountVnd: 300_000 }] })
    await loadIpos([iposBill('FREE', 100_000, { fee: 0, discount: 100_000 })])
    expect(await report()).toMatchObject({ missingItemNights: 0, items: [{ quantity: 2, amountVnd: 100_000 }] })
    await loadIpos([iposBill('I1', 300_000), iposBill('FREE', 100_000, { fee: 0, discount: 100_000 })])
    expect(await report()).toMatchObject({ missingItemNights: 1, items: [{ quantity: 2 }] })
  })

  it('quán khai mã dùng lại thì báo cáo tách hai món, không khai thì gộp', async () => {
    const reused = (lineNo: number, name: string): ItemLine => ({ ...line(lineNo, name, 50_000), itemCode: 'NUOC' })
    await configureIpos()
    await loadIpos([iposBill('R1', 50_000, { out: '2026-10-23T23:15:00' }), iposBill('R2', 50_000)])
    await save('R1', 50_000, [reused(1, 'Nước A')])
    await save('R2', 50_000, [reused(1, 'Nước B')])
    const names = async () => (await itemsSold([actor], iposRange)).items.map(({ name, quantity }) => [name, quantity])
    expect(await names()).toEqual([['Nước B', 2]])
    await databasePool.query("UPDATE venue_settings SET `value` = JSON_SET(`value`, '$.reusedItemCodes', JSON_ARRAY('NUOC')) WHERE venue_id = ? AND `key` = 'ipos'",
      [actor.venueId])
    expect(await names()).toEqual([['Nước A', 1], ['Nước B', 1]])
  })

  it('món có nhiều cỡ thì tách theo cỡ; nhiều quán cộng theo tên', async () => {
    await appBeer()
    const name = await beerName()
    expect((await itemsSold([owner, { ...owner, venueId: otherVenueId }], iposRange, '2026-11-01')).items).toMatchObject([{ name, quantity: 10 }])
    const [dish] = await rows<{ menu_item_id: number }>('SELECT menu_item_id FROM sales_order_lines')
    await insertMenuVariant({ venueId: actor.venueId, itemId: Number(dish!.menu_item_id), code: 'LON', unit: 'BOTTLE' })
    expect((await brief())[0]![0]).toBe(`${name} (Ly)`)
  })

  it('đường dẫn: cần quyền xem báo cáo, kiểm khoảng ngày như báo cáo doanh thu', async () => {
    const from = `from=${iposRange.from}&to=${iposRange.to}`
    expect((await ok<{ items: unknown[]; range: unknown }>(get(f.owner, `/reports/items?${from}`))).items).toEqual([])
    expect((await get(f.owner, '/reports/items?from=2026-10-25&to=2026-10-23')).status).toBe(422)
    expect((await get(f.owner, `/reports/items?${from}&scope=all`)).status).toBe(403)
    expect((await get(f.cashier, `/reports/items?${from}`)).status).toBe(403)
  })
})
