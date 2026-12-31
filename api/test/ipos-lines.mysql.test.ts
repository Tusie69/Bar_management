/** Món của từng bill iPOS: chỉ nhận khi cộng lại đúng tổng bill, ghi lại không gấp đôi, không giữ chữ riêng tư. */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { assertLinesMatch, saveLines, type BillLines } from '../src/modules/ipos/item-lines.js'
import { linesFromRawSales } from '../src/modules/ipos/raw-sales.js'
import { actor, clearFixture, initializeFixture, otherVenueId, resetFixture } from './support/integration-fixture.js'
import { configureIpos, iposBill, loadIpos } from './support/ipos-nights.js'
import { SECRETS } from './support/ipos-file.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '') ? describe : describe.skip

const line = (lineNo: number, itemName: string, amountVnd: number, quantity = 1) => ({
  lineNo, itemCode: `M${lineNo}`, itemName, groupName: 'Rượu', unit: 'LY', quantity, unitPriceVnd: amountVnd / quantity, amountVnd,
})
/** Khớp với `iposBill(code, 200_000)`: tiền món 200.000, phí 20.000. */
const bill = (code: string, over: Partial<BillLines> = {}): BillLines => ({
  code, feeVnd: 20_000, discountVnd: 0, totalVnd: 220_000, lines: [line(1, 'Gin Tonic', 150_000), line(2, 'Bia', 50_000, 2)], ...over,
})

const rawLine = (over: object = {}) => ({
  item_id: 'G1', item_name: ' Gin  Tonic ', item_type_name: 'Rượu', unit_id: 'LY', quantity: 2, price: 100_000, amount: 180_000,
  note: SECRETS[2], employee_name: SECRETS[3], toppings: [], ...over,
})
const rawSale = (over: object = {}) => ({
  tran_id: 'T1', employee_name: SECRETS[3], sale_note: SECRETS[2], extra_data: { customer_name: SECRETS[0], customer_phone: SECRETS[1] },
  service_charge_amount: 18_000, discount_extra_amount: 10_000, total_amount: 188_000, sale_detail: [rawLine()], ...over,
})

describe('món từ dữ liệu gốc của iPOS', () => {
  it('món thêm thành dòng riêng ngay sau món chính; chữ riêng tư không đi theo', () => {
    const topping = rawLine({ item_id: 'C1', item_name: 'Coca', item_type_name: '', unit_id: '', quantity: 1, price: 0, amount: 0 })
    const bills = linesFromRawSales([rawSale({ sale_detail: [rawLine({ toppings: [topping] }), rawLine({ item_name: 'Bia', amount: 0, price: 0 })] })])
    expect(bills).toEqual([{
      code: 'T1', feeVnd: 18_000, discountVnd: 10_000, totalVnd: 188_000,
      lines: [
        { lineNo: 1, itemCode: 'G1', itemName: 'Gin Tonic', groupName: 'Rượu', unit: 'LY', quantity: 2, unitPriceVnd: 100_000, amountVnd: 180_000 },
        { lineNo: 2, itemCode: 'C1', itemName: 'Coca', groupName: null, unit: null, quantity: 1, unitPriceVnd: 0, amountVnd: 0 },
        { lineNo: 3, itemCode: 'G1', itemName: 'Bia', groupName: 'Rượu', unit: 'LY', quantity: 2, unitPriceVnd: 0, amountVnd: 0 },
      ],
    }])
    for (const secret of SECRETS) expect(JSON.stringify(bills)).not.toContain(secret)
  })

  it.each([['không phải danh sách', {}], ['thiếu mã bill', [{ ...rawSale(), tran_id: '' }]], ['số lượng lạ', [rawSale({ sale_detail: [rawLine({ quantity: 'x' })] })]]])(
    'file hỏng (%s) thì báo lỗi, không đoán', (_name, raw) => {
      expect(() => linesFromRawSales(raw)).toThrow()
    })

  it('lệch dưới 2 đồng là do làm tròn; từ 2 đồng thì từ chối và nói bill nào', () => {
    expect(() => assertLinesMatch([bill('I1', { totalVnd: 220_001 })])).not.toThrow()
    expect(() => assertLinesMatch([bill('I1'), bill('I2', { totalVnd: 219_998 })])).toThrow(/I2/)
    expect(() => assertLinesMatch([bill('I1', { discountVnd: 20_000, totalVnd: 200_000 })])).not.toThrow()
  })
})

mysqlDescribe('lưu món iPOS (MySQL)', () => {
  const save = async (bills: BillLines[], scope: { organizationId: number; venueId: number } = actor) => {
    const connection = await databasePool.getConnection()
    try { return await saveLines(connection, scope, bills) } finally { connection.release() }
  }
  const stored = async () => (await databasePool.query<RowDataPacket[]>(
    'SELECT bill_code, line_no, item_name, quantity, amount_vnd FROM ipos_bill_lines ORDER BY bill_code, line_no'))[0]

  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => {
    await clearFixture()
    await databasePool.end()
  })

  it('ghi lại lần hai thì thay món cũ, không gấp đôi; bill khác giữ nguyên', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000), iposBill('I2', 200_000)])
    expect(await save([bill('I1'), bill('I2')])).toEqual({ bills: 2, lines: 4 })
    await save([bill('I1', { lines: [line(1, 'Soju', 200_000)] })])
    expect((await stored()).map((row) => `${row.bill_code}:${row.item_name}`)).toEqual(['I1:Soju', 'I2:Gin Tonic', 'I2:Bia'])
  })

  it('bill quán chưa có, hoặc là của quán khác: từ chối, không ghi gì', async () => {
    await configureIpos()
    await loadIpos([iposBill('I1', 200_000)])
    await expect(save([bill('I1'), bill('KHONG-CO')])).rejects.toMatchObject({ code: 'IPOS_BILL_MISSING' })
    await expect(save([bill('I1')], { ...actor, venueId: otherVenueId })).rejects.toMatchObject({ code: 'IPOS_BILL_MISSING' })
    await expect(save([bill('I1', { totalVnd: 1 })])).rejects.toMatchObject({ code: 'IPOS_LINES_MISMATCH' })
    expect(await stored()).toEqual([])
  })
})
