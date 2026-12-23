/** Migration 0086 (đầu việc 113): sức chứa mới của MID9 và Blank, giữ số quán đã tự chỉnh. */
import { readFileSync } from 'node:fs'
import mysql, { type RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { provisionVenue, type VenueData } from '../src/database/provision-venue.js'
import { actor, clearFixture, initializeFixture, resetFixture } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const migration = readFileSync(
  new URL('../database/migrations/0086_mid9_blank_table_capacity.sql', import.meta.url), 'utf8',
)

function venueData(id: 11 | 12): VenueData {
  return JSON.parse(readFileSync(new URL(`../database/venues/venue-${id}.json`, import.meta.url), 'utf8')) as VenueData
}

/** Chạy đúng cách `migrate.ts` chạy: cả file trong một lệnh gọi. */
async function migrate(): Promise<void> {
  const connection = await mysql.createConnection({
    host: env.database.host, port: env.database.port, user: env.database.user,
    password: env.database.password, database: env.database.name, multipleStatements: true,
  })
  try {
    await connection.query(migration)
  } finally {
    await connection.end()
  }
}

async function tables(venueId: number): Promise<RowDataPacket[]> {
  const [rows] = await databasePool.execute<RowDataPacket[]>(
    'SELECT * FROM dining_tables WHERE venue_id = ? ORDER BY code', [venueId],
  )
  return rows
}

async function capacities(venueId: number): Promise<Record<string, number>> {
  return Object.fromEntries((await tables(venueId)).map((row) => [String(row.code), Number(row.capacity)]))
}

async function changeSequence(venueId: number): Promise<number> {
  const [rows] = await databasePool.execute<RowDataPacket[]>('SELECT change_seq FROM venues WHERE id = ?', [venueId])
  return Number(rows[0]!.change_seq)
}

/** Hai quán như đang chạy ở `b8399a6`: sơ đồ hiện tại, sức chứa cũ. */
async function provisionWithOldCapacities(): Promise<void> {
  for (const id of [11, 12] as const) {
    const connection = await databasePool.getConnection()
    try {
      await provisionVenue(connection, venueData(id))
    } finally {
      connection.release()
    }
  }
  await databasePool.execute(
    "UPDATE dining_tables SET capacity = 4 WHERE venue_id = 11 AND kind = 'TABLE' AND (code LIKE 'V%' OR code LIKE 'D%')",
  )
  await databasePool.execute("UPDATE dining_tables SET capacity = 2 WHERE venue_id = 12 AND code LIKE 'S_'")
  await databasePool.execute("UPDATE dining_tables SET capacity = 4 WHERE venue_id = 12 AND (code LIKE 'B_' OR code LIKE 'N_')")
}

mysqlDescribe('migration 0086 — sức chứa MID9 và Blank (DB _test)', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('đổi đúng sang số trong file sơ đồ, chỉ đụng sức chứa, và báo máy khách một lần', async () => {
    await provisionWithOldCapacities()
    for (const id of [11, 12] as const) {
      const wanted = Object.fromEntries(venueData(id).tables.map((table) => [table.code, table.capacity]))
      expect(await capacities(id)).not.toEqual(wanted)
    }
    const before = { 11: await tables(11), 12: await tables(12) }
    const sequences = [await changeSequence(11), await changeSequence(12)]
    await migrate()

    for (const id of [11, 12] as const) {
      const wanted = Object.fromEntries(venueData(id).tables.map((table) => [table.code, table.capacity]))
      expect(await capacities(id)).toEqual(wanted)
      const after = await tables(id)
      const changed = after.filter((row, index) => Number(row.capacity) !== Number(before[id][index]!.capacity))
      expect(changed).toHaveLength(id === 11 ? 13 : 12)
      for (const [index, row] of after.entries()) {
        const old = before[id][index]!
        const isChanged = changed.includes(row)
        expect(row, String(row.code)).toEqual({
          ...old,
          capacity: Number(row.capacity),
          version: Number(old.version) + (isChanged ? 1 : 0),
          updated_at: (isChanged ? row : old).updated_at as unknown,
        })
      }
    }
    expect([await changeSequence(11), await changeSequence(12)]).toEqual(sequences.map((value) => value + 1))

    // Chạy lại không đổi gì thêm.
    const settled = [await tables(11), await tables(12)]
    await migrate()
    expect([await tables(11), await tables(12)]).toEqual(settled)
    expect([await changeSequence(11), await changeSequence(12)]).toEqual(sequences.map((value) => value + 1))
  })

  it('giữ số quán đã tự chỉnh và bàn RETIRED', async () => {
    await provisionWithOldCapacities()
    await databasePool.execute("UPDATE dining_tables SET capacity = 3 WHERE venue_id = 11 AND code = 'V1'")
    await databasePool.execute("UPDATE dining_tables SET capacity = 8 WHERE venue_id = 12 AND code = 'B1'")
    // Khu S cũ là 2: bàn S đang để 4 cũng là số quán tự chỉnh.
    await databasePool.execute("UPDATE dining_tables SET capacity = 4 WHERE venue_id = 12 AND code = 'S1'")
    await databasePool.execute("UPDATE dining_tables SET status = 'RETIRED' WHERE venue_id = 12 AND code = 'N1'")
    await migrate()
    expect(await capacities(11)).toMatchObject({ V1: 3, V2: 5, D1: 5 })
    expect(await capacities(12)).toMatchObject({ B1: 8, B2: 6, S1: 4, S2: 6, N1: 4, N2: 6 })
  })

  it('không đụng 21GAM dù trùng mã bàn, và DB không có hai quán vẫn chạy xong', async () => {
    await databasePool.execute(
      `INSERT INTO dining_tables (organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
       VALUES ${['B1', 'B2', 'D1', 'S1'].map((code) => `(?, ?, 9801, '${code}', '${code}', 'TABLE', ${code === 'S1' ? 2 : 4}, 1, 1)`).join(', ')}`,
      Array.from({ length: 4 }, () => [actor.organizationId, actor.venueId]).flat(),
    )
    const before = await tables(actor.venueId)
    const sequence = await changeSequence(actor.venueId)
    const [venues] = await databasePool.execute<RowDataPacket[]>("SELECT id FROM venues WHERE code IN ('MID9', 'BLANK')")
    expect(venues).toHaveLength(0)
    await migrate()
    expect(await tables(actor.venueId)).toEqual(before)

    await provisionWithOldCapacities()
    await migrate()
    expect(await tables(actor.venueId)).toEqual(before)
    expect(await changeSequence(actor.venueId)).toBe(sequence)
  })
})
