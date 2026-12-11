/**
 * Đặt lại mật khẩu SuperAdmin (OWNER) từ máy chủ, cho lúc không còn
 * SuperAdmin nào đăng nhập được để reset cho nhau trên trang Tài khoản.
 *
 * Chỉ nhận tài khoản đang có vai trò OWNER: tài khoản khác đã có lối reset
 * trên web, và một lệnh root reset được mọi tài khoản là lối tắt không ai
 * kiểm soát. Mật khẩu do người chạy lệnh tự gõ nên không bật
 * `must_change_password`. Mọi phiên đang đăng nhập của tài khoản bị thu hồi,
 * và có một dòng audit SYSTEM để biết mật khẩu đã bị đặt lại ngoài web.
 */
import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import { recordAuthAudit } from './auth-audit.js'

export interface SuperAdminPasswordResetResult {
  userId: number
  revokedSessions: number
}

export async function resetSuperAdminPassword(
  connection: PoolConnection,
  input: { organizationId: number; username: string; passwordHash: string },
): Promise<SuperAdminPasswordResetResult> {
  await connection.beginTransaction()
  try {
    const [rows] = await connection.execute<(RowDataPacket & { id: number; version: number })[]>(
      `SELECT u.id, u.version
       FROM users AS u
       JOIN memberships AS m ON m.user_id = u.id AND m.organization_id = ?
       WHERE u.username = ?
         AND EXISTS (
           SELECT 1 FROM membership_roles AS mr JOIN roles AS r ON r.id = mr.role_id
           WHERE mr.organization_id = m.organization_id AND mr.membership_id = m.id
             AND mr.revoked_at IS NULL AND r.code = 'OWNER'
         )
       FOR UPDATE`,
      [input.organizationId, input.username],
    )
    const user = rows[0]
    if (!user) throw new Error('Không tìm thấy tài khoản SuperAdmin (OWNER) với username này.')
    const userId = Number(user.id)
    const version = Number(user.version)
    await connection.execute(
      `UPDATE users SET password_hash = ?, must_change_password = 0,
         version = version + 1, updated_at = UTC_TIMESTAMP(3)
       WHERE id = ?`,
      [input.passwordHash, userId],
    )
    const [sessions] = await connection.execute<(RowDataPacket & { id: number })[]>(
      `SELECT id FROM auth_sessions
       WHERE organization_id = ? AND user_id = ? AND revoked_at IS NULL FOR UPDATE`,
      [input.organizationId, userId],
    )
    if (sessions.length) {
      await connection.execute(
        `UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = 'PASSWORD_RESET'
         WHERE organization_id = ? AND user_id = ? AND revoked_at IS NULL`,
        [input.organizationId, userId],
      )
    }
    await recordAuthAudit({
      action: 'AUTH_SESSION_REVOKED',
      userId,
      reasonCode: 'PASSWORD_RESET_CLI',
      metadata: { revokedSessions: sessions.length, versionBefore: version, versionAfter: version + 1 },
    }, connection)
    await connection.commit()
    return { userId, revokedSessions: sessions.length }
  } catch (error) {
    await connection.rollback()
    throw error
  }
}
