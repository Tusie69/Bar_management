/**
 * Kế hoạch 3 cơ sở, Task 6: gắn một tài khoản đã có vào tổ chức của cơ sở mới.
 *
 * `users.username` là duy nhất toàn hệ thống, còn mỗi cơ sở là một tổ chức;
 * chủ quán dùng một tài khoản cho cả 3 cơ sở thì cần một membership ở mỗi tổ
 * chức. Không đụng mật khẩu, không đụng membership ở tổ chức khác.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

export interface AttachExistingUserInput {
  username: string
  organizationId: number
  venueId: number
  roleId: number
  accessLevel: string | null
}

export async function attachExistingUser(connection: PoolConnection, input: AttachExistingUserInput): Promise<void> {
  await connection.beginTransaction()
  try {
    const [users] = await connection.execute<RowDataPacket[]>(
      "SELECT id FROM users WHERE username = ? AND status = 'ACTIVE' FOR UPDATE",
      [input.username],
    )
    const user = users[0] as { id: number } | undefined
    if (!user) throw new Error('Không tìm thấy tài khoản.')

    const [existing] = await connection.execute<RowDataPacket[]>(
      'SELECT 1 FROM memberships WHERE organization_id = ? AND user_id = ? FOR UPDATE',
      [input.organizationId, user.id],
    )
    if (existing[0]) throw new Error('Tài khoản đã là thành viên của tổ chức này.')

    const [membership] = await connection.execute<ResultSetHeader>(
      'INSERT INTO memberships (organization_id, user_id) VALUES (?, ?)',
      [input.organizationId, user.id],
    )
    await connection.execute(
      `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id, access_level)
       VALUES (?, ?, ?, ?, ?)`,
      [input.organizationId, membership.insertId, input.roleId, input.venueId, input.accessLevel],
    )
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  }
}
