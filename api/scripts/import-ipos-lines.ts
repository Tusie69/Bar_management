/**
 * Nạp món của các bill iPOS cũ từ file JSON gốc. Mặc định chỉ kiểm; thêm --apply mới ghi.
 *   tsx scripts/import-ipos-lines.ts --venue=MID9 --file=a.json --file=b.json [--apply]
 * Cần nhập D07 của các bill đó trước. Chỉ in số đếm, không in tên món hay khách.
 */
import { readFile } from 'node:fs/promises'
import process from 'node:process'

import type { RowDataPacket } from 'mysql2/promise'

import { databasePool } from '../src/database/pool.js'
import { assertLinesMatch, saveLines } from '../src/modules/ipos/item-lines.js'
import { linesFromRawSales } from '../src/modules/ipos/raw-sales.js'

const values = (name: string) => process.argv.slice(2).filter((item) => item.startsWith(`--${name}=`)).map((item) => item.slice(name.length + 3))

async function main(): Promise<void> {
  const [venueCode] = values('venue')
  const files = values('file')
  const apply = process.argv.includes('--apply')
  if (!venueCode || !files.length) throw new Error('Cần --venue=<mã quán> và ít nhất một --file=<đường dẫn json>.')
  const bills = (await Promise.all(files.map(async (file) => linesFromRawSales(JSON.parse(await readFile(file, 'utf8')))))).flat()
  if (new Set(bills.map((bill) => bill.code)).size !== bills.length) throw new Error('Có bill nằm ở hai file.')
  assertLinesMatch(bills)
  console.log(JSON.stringify({
    venue: venueCode, apply, bills: bills.length, lines: bills.reduce((sum, bill) => sum + bill.lines.length, 0),
    totalVnd: bills.reduce((sum, bill) => sum + bill.totalVnd, 0),
  }))

  const connection = await databasePool.getConnection()
  try {
    const [[venue]] = await connection.query<(RowDataPacket & { id: string; organization_id: string })[]>(
      'SELECT id, organization_id FROM venues WHERE code = ?', [venueCode])
    if (!venue) throw new Error(`Không có quán ${venueCode}.`)
    await connection.beginTransaction()
    const saved = await saveLines(connection, { organizationId: Number(venue.organization_id), venueId: Number(venue.id) }, bills)
    if (apply) await connection.commit()
    else await connection.rollback()
    console.log(apply ? `Đã ghi ${saved.lines} dòng món của ${saved.bills} bill.` : 'Kiểm xong, chưa ghi gì. Thêm --apply để ghi.')
  } catch (error) {
    await connection.rollback().catch(() => undefined)
    throw error
  } finally {
    connection.release()
  }
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
} finally {
  await databasePool.end()
}
