/** Bối cảnh chung của các test leader duyệt đơn: khu A do Lan giữ, khu B do Minh giữ, công tắc đang bật. */
import type { Response } from 'supertest'

import { databasePool } from '../../src/database/pool.js'
import { weekStartOf } from '../../src/modules/service-teams/zone-rotation.js'
import { key, ok, openVisit, post, put, resetCashierFixture, today, type Session } from './cashier-fixture.js'
import { actor, seedFixtureAccount, signInAtPortal, tableId } from './integration-fixture.js'
import { insertMenuCategory, insertMenuItem, insertMenuPrice, insertMenuVariant } from './menu-fixture.js'

export const LAN = 9871
export const MINH = 9872
export const HOA = 9873
export const BARTENDER = 9874
/** Bàn A1 của fixture chung nằm ở khu A; B1 ở khu B. */
export const TABLE_A = tableId
export const TABLE_B = 9803

export interface MenuLine {
  variantId: number
  priceId: number
  priceVersion: number
  quantity: number
  note?: string
}

export interface LeaderFixture {
  owner: Session
  cashier: Session
  /** Leader khu A. */
  lan: Session
  /** Leader khu B. */
  minh: Session
  /** Phục vụ, không giữ khu nào. */
  hoa: Session
  bartender: Session
  beer: MenuLine
  wine: MenuLine
  fries: MenuLine
}

export async function resetLeaderFixture(): Promise<LeaderFixture> {
  const { cashier } = await resetCashierFixture()
  await seedFixtureAccount(LAN, 'dot4_lan', 'WAITER')
  await seedFixtureAccount(MINH, 'dot4_minh', 'WAITER')
  await seedFixtureAccount(HOA, 'dot4_hoa', 'WAITER')
  await seedFixtureAccount(BARTENDER, 'dot4_bar', 'BAR')
  await databasePool.execute(
    "INSERT INTO zones (id, organization_id, venue_id, code, name) VALUES (9812, ?, ?, 'B', 'Khu B')", [actor.organizationId, actor.venueId])
  await databasePool.execute(
    `INSERT INTO dining_tables (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
     VALUES (?, ?, ?, 9812, 'B1', 'B1', 'TABLE', 4, 90, 60)`, [TABLE_B, actor.organizationId, actor.venueId])
  const categoryId = await insertMenuCategory(actor.venueId, 'LEADER')
  const item = async (code: string, station: 'BAR' | 'KITCHEN', unit: 'GLASS' | 'BOTTLE' | 'PORTION', amount: number): Promise<MenuLine> => {
    const itemId = await insertMenuItem({
      venueId: actor.venueId, categoryId, code, name: code, station, verifiedByUserId: actor.userId,
    })
    const variantId = await insertMenuVariant({ venueId: actor.venueId, itemId, code: unit, unit })
    return { variantId, priceId: await insertMenuPrice(actor.venueId, variantId, amount), priceVersion: 1, quantity: 1 }
  }
  const beer = await item('BIA', 'BAR', 'GLASS', 50_000)
  const wine = await item('VANG', 'BAR', 'BOTTLE', 900_000)
  const fries = await item('KHOAI', 'KITCHEN', 'PORTION', 80_000)

  const owner = await signInAtPortal('integration_owner', 'admin')
  const team = (name: string, leaderMembershipId: number) => ok<{ teams: { id: number; name: string }[] }>(
    post(owner, '/service-teams', { name, leaderMembershipId, memberIds: [], sortOrder: 0, isActive: true }))
  await team('Nhóm 1', LAN)
  const { teams } = await team('Nhóm 2', MINH)
  const idOf = (name: string) => teams.find((entry) => entry.name === name)!.id
  await ok(put(owner, `/service-teams/weeks/${weekStartOf(today())}`, { teams: { A: idOf('Nhóm 1'), B: idOf('Nhóm 2') } }))
  await ok(put(owner, '/settings/leader-orders', { enabled: true }))
  return {
    owner, cashier, beer, wine, fries,
    lan: await signInAtPortal('dot4_lan', 'waiter'),
    minh: await signInAtPortal('dot4_minh', 'waiter'),
    hoa: await signInAtPortal('dot4_hoa', 'waiter'),
    bartender: await signInAtPortal('dot4_bar', 'waiter'),
  }
}

export interface PendingView {
  id: number
  version: number
  status: string
  visitId: number
  tableCodes: string[]
  zoneCodes: string[]
  orderedByDisplayName: string
  itemCount: number
  totalAmountVnd: number
  canDecide: boolean
  canWithdraw: boolean
  lines: { lineNo: number; variantId: number; itemName: string; quantity: number; approvedQuantity: number | null; dropReason: string | null; note: string | null }[]
  warnings: { variants: { variantId: number; reason: string }[]; changes: { variantId: number; currentPriceId: number; currentPriceVersion: number; currentAmountVnd: number }[] }
}

export const submit = (by: Session, visitId: number, lines: MenuLine[], extra: object = { acceptsPending: true }): Promise<Response> =>
  post(by, '/waiter/orders', { visitId, lines, idempotencyKey: key(), ...extra })

/** Gửi một đơn phải chờ, trả về đơn chờ. */
export async function pend(by: Session, visitId: number, lines: MenuLine[]): Promise<PendingView> {
  const response = await submit(by, visitId, lines)
  if (response.status !== 202) throw new Error(`Đơn không chờ: ${response.status} ${JSON.stringify(response.body)}`)
  return (response.body as { pendingOrder: PendingView }).pendingOrder
}

/** Thân của lần duyệt nguyên đơn; `change` đổi số lượng từng dòng. */
export const approval = (order: PendingView, change: Record<number, { quantity: number; reason?: string }> = {}) => ({
  expectedVersion: order.version,
  lines: order.lines.map((line) => ({ lineNo: line.lineNo, quantity: line.quantity, ...change[line.lineNo] })),
  idempotencyKey: key(),
})

export const approve = (by: Session, order: PendingView, body: object = approval(order)): Promise<Response> =>
  post(by, `/waiter/pending-orders/${order.id}/approve`, body)

export const visitAt = (table = TABLE_A) => openVisit(table)
