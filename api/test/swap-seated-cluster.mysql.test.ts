/**
 * 19/12/2026 (Hưng): bàn đã check-in (xanh lá) kéo thả lên bàn đã đặt (xanh dương) hoặc bàn đã check-in khác thì
 * hai bên đổi chỗ. Cụm bàn đứng yên, chỉ người đổi: bàn xanh lá là cụm, bàn xanh dương là bàn đơn thì sau khi đổi
 * booking xanh dương nằm trên cụm, khách xanh lá sang bàn đơn. Sơ đồ phải nhất quán sau khi đổi.
 */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { databasePool } from '../src/database/pool.js'
import { checkInBooking, createAndAssignBooking, createWalkIn, swapSeatedTables } from '../src/modules/bookings/booking.repository.js'
import { getFloorProjection, type FloorProjection } from '../src/modules/tables/floor-projection.repository.js'
import { createLayoutGroup } from '../src/modules/tables/table-layout-group.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const b3 = 9870
const b4 = 9871
const b5 = 9872
const now = new Date(`${businessDate}T21:30:00+07:00`)
const deviceActor: AuthenticatedActor = { ...actor, authSessionId: 26_501 }

async function addTables(): Promise<void> {
  await databasePool.execute(
    `INSERT INTO dining_tables
      (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, is_spare, pos_x, pos_y)
     VALUES
      (?, ?, ?, ?, 'B3', 'B3', 'TABLE', 2, 0, 10, 20),
      (?, ?, ?, ?, 'B4', 'B4', 'TABLE', 2, 0, 20, 20),
      (?, ?, ?, ?, 'B5', 'B5', 'TABLE', 2, 0, 30, 20)`,
    [
      b3, actor.organizationId, actor.venueId, tableId,
      b4, actor.organizationId, actor.venueId, tableId,
      b5, actor.organizationId, actor.venueId, tableId,
    ],
  )
}

const version = async (table: 'visits' | 'reservations', id: number): Promise<number> =>
  Number((await databasePool.execute<RowDataPacket[]>(`SELECT version FROM ${table} WHERE id = ?`, [id]))[0][0]!.version)

function view(projection: FloorProjection, id: number) {
  const table = projection.tables.find((row) => row.tableId === id)!
  return { state: table.displayState, groupId: table.groupId, visitId: table.claim?.visitId ?? null, reservationId: table.claim?.reservationId ?? null }
}

/** Đúng điều kiện web kiểm (floor-adapter.ts): bàn mang mã nhóm thì nhóm phải có và phải chứa bàn đó. */
function inconsistent(projection: FloorProjection): number[] {
  const groups = new Map(projection.groups.map((group) => [group.id, group]))
  return projection.tables
    .filter((table) => table.groupId !== null && !groups.get(table.groupId)?.tableIds.includes(table.tableId))
    .map((table) => table.tableId)
}

async function bookingOn(tableIds: number[], name: string, time = '22:30') {
  return createAndAssignBooking(deviceActor, {
    guestName: name, partySize: 2, expectedAt: `${businessDate}T${time}:00+07:00`, businessDate,
    sourceCode: 'HOTLINE', tableIds,
  }, new Date(`${businessDate}T20:00:00+07:00`))
}

mysqlDescribe('19/12/2026: đổi chỗ bàn đã check-in với bàn đã đặt / bàn đã check-in', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await addTables()
  })
  afterAll(clearFixture)

  it('khách check-in trên cụm sơ đồ đổi với booking bàn đơn: booking thành cụm, khách thành bàn đơn', async () => {
    const cluster = await createLayoutGroup(deviceActor, { tableIds: [b3, b4], now })
    const booked = await bookingOn([b3, b4], 'Huy', '21:30')
    await checkInBooking(deviceActor, booked.id, booked.version, now)
    const visitId = Number((await databasePool.execute<RowDataPacket[]>('SELECT visit_id FROM reservations WHERE id = ?', [booked.id]))[0][0]!.visit_id)
    const other = await bookingOn([b5], 'Lan')

    const swapped = await swapSeatedTables(
      deviceActor,
      { kind: 'VISIT', id: visitId, version: await version('visits', visitId) },
      { kind: 'RESERVATION', id: other.id, version: await version('reservations', other.id) },
    )

    expect(swapped.first.tableCodes).toEqual(['B5'])
    expect(swapped.second.tableCodes).toEqual(['B3', 'B4'])
    const floor = await getFloorProjection(actor, businessDate, now)
    expect(inconsistent(floor)).toEqual([])
    const groupId = cluster.group.groupId
    expect(view(floor, b3)).toEqual({ state: 'BOOKED', groupId, visitId: null, reservationId: other.id })
    expect(view(floor, b4)).toEqual({ state: 'BOOKED', groupId, visitId: null, reservationId: other.id })
    expect(view(floor, b5)).toMatchObject({ state: 'IN_USE', groupId: null, visitId })
  })

  it('kéo ngược (booking bàn đơn lên khách trên cụm) cho cùng kết quả', async () => {
    const walkIn = await createWalkIn(deviceActor, { guestName: 'Đoàn', partySize: 4, businessDate, tableIds: [b3, b4] })
    const other = await bookingOn([b5], 'Lan')
    await swapSeatedTables(
      deviceActor,
      { kind: 'RESERVATION', id: other.id, version: await version('reservations', other.id) },
      { kind: 'VISIT', id: walkIn.visitId, version: await version('visits', walkIn.visitId) },
    )
    const floor = await getFloorProjection(actor, businessDate, now)
    expect(inconsistent(floor)).toEqual([])
    expect([b3, b4].map((id) => view(floor, id).reservationId)).toEqual([other.id, other.id])
    expect(view(floor, b5)).toMatchObject({ state: 'IN_USE', groupId: null, visitId: walkIn.visitId })
  })

  it('hai bàn đã check-in đổi chỗ: cụm sang khách bàn đơn, bàn đơn sang khách của cụm', async () => {
    const cluster = await createLayoutGroup(deviceActor, { tableIds: [b3, b4], now })
    const big = await createWalkIn(deviceActor, { guestName: 'Đông', partySize: 4, businessDate, tableIds: [b3, b4] })
    const small = await createWalkIn(deviceActor, { guestName: 'Ít', partySize: 1, businessDate, tableIds: [b5] })
    await swapSeatedTables(
      deviceActor,
      { kind: 'VISIT', id: big.visitId, version: await version('visits', big.visitId) },
      { kind: 'VISIT', id: small.visitId, version: await version('visits', small.visitId) },
    )
    const floor = await getFloorProjection(actor, businessDate, now)
    expect(inconsistent(floor)).toEqual([])
    expect(view(floor, b3)).toEqual({ state: 'IN_USE', groupId: cluster.group.groupId, visitId: small.visitId, reservationId: null })
    expect(view(floor, b4)).toEqual({ state: 'IN_USE', groupId: cluster.group.groupId, visitId: small.visitId, reservationId: null })
    expect(view(floor, b5)).toMatchObject({ state: 'IN_USE', groupId: null, visitId: big.visitId })
  })
})
