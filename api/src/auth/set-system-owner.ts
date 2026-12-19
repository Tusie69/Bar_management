/**
 * 19/12/2026 — chỉ định CHỦ HỆ THỐNG (anh Luân). Chạy trên server, không có nút trên giao diện:
 *
 *   pnpm auth:bootstrap --username luannguyen --display-name "Luân Nguyễn" \
 *     --organization-id 1 --venue-id 1 --role-code OWNER
 *   pnpm auth:system-owner --username luannguyen
 *
 * Tài khoản phải là SuperAdmin (OWNER) ở ít nhất một quán; lệnh gắn thêm OWNER ở mọi quán của Admin tổng.
 * Đã có chủ hệ thống khác thì phải thêm `--replace` để chuyển (cột UNIQUE chặn hai người cùng lúc).
 */
import { createInterface } from 'node:readline/promises'
import { stdin, stdout } from 'node:process'
import type { RowDataPacket } from 'mysql2/promise'

import { databasePool } from '../database/pool.js'
import { ensureSuperAdminEverywhere, isSuperAdminAnywhere } from '../modules/accounts/multi-venue.repository.js'

const index = process.argv.indexOf('--username')
const username = (index >= 0 ? process.argv[index + 1] : '')?.trim() ?? ''
if (!username || username.startsWith('--')) throw new Error('Thiếu tham số --username')
const replace = process.argv.includes('--replace')

const connection = await databasePool.getConnection()
try {
  const [users] = await connection.execute<(RowDataPacket & { id: number; status: string })[]>(
    'SELECT id, status FROM users WHERE username = ?', [username],
  )
  const user = users[0]
  if (!user || user.status !== 'ACTIVE') throw new Error('Không có tài khoản ACTIVE với tên đăng nhập này.')
  if (!await isSuperAdminAnywhere(connection, Number(user.id))) {
    throw new Error('Tài khoản phải là SuperAdmin (OWNER) ở ít nhất một quán.')
  }
  const [current] = await connection.execute<(RowDataPacket & { username: string })[]>(
    'SELECT username FROM users WHERE is_system_owner = 1',
  )
  const previous = current[0]?.username
  if (previous === username) {
    stdout.write(`${username} đã là chủ hệ thống.\n`)
  } else {
    if (previous && !replace) throw new Error(`Đang có chủ hệ thống ${previous}. Thêm --replace để chuyển.`)
    const prompts = createInterface({ input: stdin, output: stdout })
    const answer = await prompts.question(`Nhập chính xác "${username}:CHU_HE_THONG" để xác nhận: `)
    prompts.close()
    if (answer !== `${username}:CHU_HE_THONG`) throw new Error('Xác nhận không khớp. Không có dữ liệu nào được ghi.')
  }
  await connection.beginTransaction()
  await connection.execute('UPDATE users SET is_system_owner = 0 WHERE is_system_owner = 1 AND id <> ?', [user.id])
  await connection.execute('UPDATE users SET is_system_owner = 1, version = version + 1 WHERE id = ?', [user.id])
  // Áp luật mới cho mọi SuperAdmin đang có, không đợi từng người đăng nhập lại.
  const [owners] = await connection.execute<(RowDataPacket & { user_id: number })[]>(
    `SELECT DISTINCT m.user_id FROM memberships m
     JOIN membership_roles mr ON mr.organization_id = m.organization_id AND mr.membership_id = m.id
     JOIN roles r ON r.id = mr.role_id
     WHERE r.code = 'OWNER' AND mr.revoked_at IS NULL AND m.status = 'ACTIVE'`,
  )
  for (const owner of owners) await ensureSuperAdminEverywhere(connection, Number(owner.user_id))
  await connection.commit()
  stdout.write(`Đã đặt ${username} làm chủ hệ thống. ${owners.length} SuperAdmin đã có mặt ở mọi quán của Admin tổng.\n`)
} catch (error) {
  await connection.rollback().catch(() => undefined)
  throw error
} finally {
  connection.release()
  await databasePool.end()
}
