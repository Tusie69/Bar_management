import { readFileSync } from 'node:fs'

import { databasePool } from '../../src/database/pool.js'

/** Khu và bàn của 21GAM, lấy đúng các lệnh trong dữ liệu demo (`provisionVenue` không bao giờ đụng quán 1). */
export async function seed21Gam(): Promise<void> {
  await databasePool.execute('DELETE FROM dining_tables WHERE venue_id = 1')
  await databasePool.execute('DELETE FROM zones WHERE venue_id = 1')
  const demo = readFileSync(new URL('../../database/seeds/demo.sql', import.meta.url), 'utf8')
  for (const statement of demo.match(/^INSERT INTO (?:zones|dining_tables)\b[^;]+;/gm) ?? []) {
    // Demo còn một khu và một bàn của tổ chức khác (2), không có trong dữ liệu này.
    await databasePool.query(statement.replace(/,\s*\(\d+,2,2,[^\n]*\)(?=;|,\s*\n)/g, ''))
  }
  await databasePool.execute("UPDATE dining_tables SET status = 'RETIRED' WHERE venue_id = 1 AND code = 'A7'")
}
