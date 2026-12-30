/** Bối cảnh chung của test gộp và tách bill: hai món có giá lẻ để thấy phần làm tròn, công tắc đang bật. */
import type { Response } from 'supertest'

import type { BillView, SessionBillsView } from '../../src/modules/bills/bill.model.js'
import type { SplitDraftView, SplitPreviewView, SplitResultView } from '../../src/modules/bills/split.repository.js'
import { createWaiterOrder } from '../../src/modules/orders/order.repository.js'
import { enable, get, key, ok, post, resetCashierFixture, rows, type Session } from './cashier-fixture.js'
import { actor } from './integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './menu-fixture.js'

export interface Drink { variantId: number; priceId: number }
export interface Bar { cashier: Session; beer: Drink; cocktail: Drink }

/** Bia 45.500đ, cocktail 120.300đ, VAT 10%. */
export async function resetBar(): Promise<Bar> {
  const { cashier } = await resetCashierFixture()
  const categoryId = await insertMenuCategory(actor.venueId, 'TACH')
  const drink = async (code: string, amount: number): Promise<Drink> => {
    const itemId = await insertMenuItem({
      venueId: actor.venueId, categoryId, code, name: code, station: 'BAR', verifiedByUserId: actor.userId,
    })
    const variantId = await insertMenuVariant({ venueId: actor.venueId, itemId, code: 'GLASS', unit: 'GLASS' })
    return { variantId, priceId: await insertMenuPrice(actor.venueId, variantId, amount) }
  }
  const beer = await drink('BIA', 45_500)
  const cocktail = await drink('COCKTAIL', 120_300)
  await enable('splitMerge')
  return { cashier, beer, cocktail }
}

/** Gọi món, trả về mã dòng đơn theo thứ tự đã gọi. */
export async function serve(visitId: number, ...lines: [Drink, number][]): Promise<number[]> {
  const { orderId } = await createWaiterOrder(actor, {
    visitId, idempotencyKey: key(), lines: lines.map(([drink, quantity]) => ({ ...drink, priceVersion: 1, quantity })),
  })
  return (await rows<{ id: number }>('SELECT id FROM sales_order_lines WHERE order_id = ? ORDER BY line_no', [orderId]))
    .map((row) => Number(row.id))
}

/** Bỏ món thẳng trong database: test ở đây chỉ cần số còn hiệu lực giảm. */
export async function returned(lineId: number, quantity: number): Promise<void> {
  await rows('UPDATE sales_order_lines SET cancelled_quantity = cancelled_quantity + ? WHERE id = ?', [quantity, lineId])
}

export type Selection = { orderLineId: number; quantity: number }[]

export const pick = (...lines: [number, number][]): Selection => lines.map(([orderLineId, quantity]) => ({ orderLineId, quantity }))

export const draftOf = async (by: Session, visitId: number): Promise<SplitDraftView> =>
  (await ok<{ draft: SplitDraftView }>(get(by, `/bills/session/${visitId}/split`))).draft

export const previewOf = (by: Session, visitId: number, selection: Selection): Promise<Response> =>
  post(by, '/bills/split/preview', { visitId, selection })

/** Tách như màn hình làm: đọc món, xem trước, rồi xác nhận đúng số vừa thấy. */
export async function split(by: Session, visitId: number, selection: Selection, patch: object = {}): Promise<Response> {
  const { openBillIds } = await draftOf(by, visitId)
  const { preview } = (await previewOf(by, visitId, selection)).body as { preview?: SplitPreviewView }
  return post(by, '/bills/split', {
    visitId, selection, openBillIds, expectedNowTotalVnd: preview?.now.totals.totalVnd ?? 1, idempotencyKey: key(), ...patch,
  })
}
export const splitOk = (...input: Parameters<typeof split>): Promise<SplitResultView> => ok<SplitResultView>(split(...input))

export const issue = async (by: Session, visitId: number): Promise<BillView> =>
  (await ok<{ bill: BillView }>(post(by, '/bills', { visitId, idempotencyKey: key() }))).bill

export const pay = (by: Session, billId: number, patch: object = {}): Promise<Response> =>
  post(by, `/bills/${billId}/payments`, { method: 'CASH', tenderedAmountVnd: 9_000_000, idempotencyKey: key(), ...patch })

export const sessionOf = async (by: Session, visitId: number): Promise<SessionBillsView> =>
  (await ok<{ session: SessionBillsView }>(get(by, `/bills/session/${visitId}`))).session

/** Tổng số phần của một dòng đơn trên các bill chưa huỷ. */
export const billedOf = async (lineId: number): Promise<number> => Number((await rows<{ n: number | null }>(
  `SELECT SUM(s.quantity) AS n FROM bill_line_sources s JOIN bills b ON b.id = s.bill_id
    WHERE s.order_line_id = ? AND b.status <> 'VOIDED'`, [lineId]))[0]!.n ?? 0)
