/**
 * Nạp dữ liệu nền cho một cơ sở mới từ file sơ đồ (Kế hoạch 3 cơ sở, Task 5).
 *
 *   pnpm --dir api venue:provision --file database/venues/venue-11.json
 *
 * Chạy tay trên máy chủ, có xác nhận. Chạy lại an toàn: chỉ cập nhật các dòng
 * trong file, không xoá gì. Không bao giờ ghi vào cơ sở 1.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process, { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'

import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import { provisionVenue, type VenueData } from '../src/database/provision-venue.js'

function argument(name: string): string {
  const index = process.argv.indexOf(`--${name}`)
  const value = index >= 0 ? process.argv[index + 1] : undefined
  if (!value || value.startsWith('--')) throw new Error(`Thiếu tham số --${name}`)
  return value
}

const file = path.resolve(argument('file'))
const data = JSON.parse(readFileSync(file, 'utf8')) as VenueData

console.log(`Database: ${env.database.name}`)
console.log(`Cơ sở: ${data.venue.name} (tổ chức ${data.organization.id} ${data.organization.code}, venue ${data.venue.id} ${data.venue.code})`)
console.log(`Sẽ ghi ${data.zones.length} khu, ${data.tables.length} bàn, 7 nguồn đặt bàn, thứ tự khu export ${data.exportZoneOrder.join(' > ')}.`)

const prompts = createInterface({ input: stdin, output: stdout })
const confirmation = await prompts.question(`Nhập chính xác "${data.venue.code}" để ghi: `)
prompts.close()
if (confirmation !== data.venue.code) throw new Error('Xác nhận không khớp. Không có dữ liệu nào được ghi.')

const connection = await databasePool.getConnection()
try {
  const { created } = await provisionVenue(connection, data)
  console.log(`${created ? 'Đã tạo' : 'Đã cập nhật'} cơ sở ${data.venue.code}: ${data.zones.length} khu, ${data.tables.length} bàn.`)
} finally {
  connection.release()
  await databasePool.end()
}
