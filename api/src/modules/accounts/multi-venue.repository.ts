/**
 * Luật tài khoản cho Admin tổng chung của 3 quán (Hưng chốt 19/12/2026).
 *
 *  - SuperAdmin (OWNER) vào được cả 3 quán: là OWNER ở một quán thì được tự gắn OWNER ở mọi quán còn
 *    lại mỗi lần đăng nhập Admin tổng (`ensureSuperAdminEverywhere`).
 *  - Chủ hệ thống (`users.is_system_owner`, đúng một người — anh Luân): người duy nhất được tạo, đặt lại
 *    mật khẩu, khoá và xoá cứng tài khoản SuperAdmin khác.
 *  - Admin Edit / Read-Only: SuperAdmin tích 21GAM / MID9 / BLANK. Tích thêm quán nào thì tài khoản có
 *    ĐÚNG vai, cấp và bộ quyền tick như quán đang có; từ đó là MỘT bộ quyền chung — sửa ở quán nào cũng
 *    áp cho mọi quán đã tích (`syncAdminAcrossVenues`). Nhân viên vẫn thuộc một quán.
 *  - Xoá cứng: xoá tên, tên đăng nhập, mật khẩu, phiên, quyền; dữ liệu vận hành tài khoản đó từng tạo
 *    chuyển sang tài khoản giữ chỗ "Tài khoản đã xoá" (migration 0067), nên báo cáo không đổi.
 */
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import { adminScopes, type VenueScope } from '../../auth/admin-hub.js'
import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { recordAuthAudit } from '../../auth/auth-audit.js'
import { notifySessionsRevoked } from '../../auth/session-lifecycle.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import {
  authority, recordAccountAudit, selectAccounts, targetKind, toSummary, type AccountSummary, type AdminAccessLevel,
} from './account.repository.js'

export const DELETED_ACCOUNT_USERNAME = '#tai-khoan-da-xoa'

type Executor = Pick<PoolConnection, 'execute'>

const scopeFilter = '(mr.venue_id IS NULL OR mr.venue_id = ?)'

export async function isSystemOwner(connection: Executor, userId: number): Promise<boolean> {
  const [rows] = await connection.execute<(RowDataPacket & { is_system_owner: number })[]>(
    'SELECT is_system_owner FROM users WHERE id = ?', [userId],
  )
  return Number(rows[0]?.is_system_owner ?? 0) === 1
}

async function hasRoleAt(connection: Executor, userId: number, scope: VenueScope, role: 'OWNER' | 'ADMIN'): Promise<boolean> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    `SELECT 1 FROM memberships m
     JOIN membership_roles mr ON mr.organization_id = m.organization_id AND mr.membership_id = m.id
     JOIN roles r ON r.id = mr.role_id
     WHERE m.organization_id = ? AND m.user_id = ? AND m.status = 'ACTIVE'
       AND mr.revoked_at IS NULL AND ${scopeFilter} AND r.code = ? LIMIT 1`,
    [scope.organizationId, userId, scope.venueId, role],
  )
  return rows.length > 0
}

export async function isSuperAdminAnywhere(connection: Executor, userId: number): Promise<boolean> {
  for (const scope of adminScopes) if (await hasRoleAt(connection, userId, scope, 'OWNER')) return true
  return false
}

/** Mở membership ACTIVE ở quán, tạo mới nếu chưa có. Membership bị tạm ngưng (SUSPENDED) thì không đụng. */
async function activeMembership(connection: Executor, userId: number, scope: VenueScope): Promise<number | null> {
  const [rows] = await connection.execute<(RowDataPacket & { id: number; status: string })[]>(
    'SELECT id, status FROM memberships WHERE organization_id = ? AND user_id = ? FOR UPDATE',
    [scope.organizationId, userId],
  )
  const row = rows[0]
  if (!row) {
    const [inserted] = await connection.execute<ResultSetHeader>(
      'INSERT INTO memberships (organization_id, user_id) VALUES (?, ?)', [scope.organizationId, userId],
    )
    return inserted.insertId
  }
  if (row.status === 'SUSPENDED') return null
  if (row.status === 'ENDED') {
    await connection.execute(
      `UPDATE memberships SET status = 'ACTIVE', ended_at = NULL, version = version + 1
       WHERE organization_id = ? AND id = ?`, [scope.organizationId, row.id],
    )
  }
  return Number(row.id)
}

async function insertRole(
  connection: Executor, scope: VenueScope, membershipId: number, role: 'OWNER' | 'ADMIN',
  accessLevel: AdminAccessLevel | null, grantedBy: number | null,
): Promise<void> {
  await connection.execute(
    `INSERT INTO membership_roles (organization_id, membership_id, role_id, venue_id, access_level, granted_by_user_id)
     SELECT ?, ?, id, ?, ?, ? FROM roles WHERE code = ?`,
    [scope.organizationId, membershipId, scope.venueId, role === 'ADMIN' ? accessLevel : null, grantedBy, role],
  )
}

/** SuperAdmin ở bất kỳ quán nào thì có OWNER ở mọi quán của Admin tổng. Gọi trong giao dịch đăng nhập. */
export async function ensureSuperAdminEverywhere(connection: Executor, userId: number, grantedBy: number | null = null): Promise<void> {
  if (!await isSuperAdminAnywhere(connection, userId)) return
  for (const scope of adminScopes) {
    if (await hasRoleAt(connection, userId, scope, 'OWNER')) continue
    const membershipId = await activeMembership(connection, userId, scope)
    if (membershipId !== null) await insertRole(connection, scope, membershipId, 'OWNER', null, grantedBy)
  }
}

async function adminLevelAt(connection: Executor, userId: number, scope: VenueScope): Promise<AdminAccessLevel | null> {
  const [rows] = await connection.execute<(RowDataPacket & { access_level: AdminAccessLevel | null })[]>(
    `SELECT mr.access_level FROM memberships m
     JOIN membership_roles mr ON mr.organization_id = m.organization_id AND mr.membership_id = m.id
     JOIN roles r ON r.id = mr.role_id
     WHERE m.organization_id = ? AND m.user_id = ? AND m.status = 'ACTIVE'
       AND mr.revoked_at IS NULL AND ${scopeFilter} AND r.code = 'ADMIN'
       AND mr.access_level IN ('WRITE', 'READ_ONLY') LIMIT 1`,
    [scope.organizationId, userId, scope.venueId],
  )
  return rows[0]?.access_level ?? null
}

async function revokeVenueSessions(connection: Executor, scope: VenueScope, userId: number, reason: string): Promise<number[]> {
  const [rows] = await connection.execute<(RowDataPacket & { id: number })[]>(
    'SELECT id FROM auth_sessions WHERE organization_id = ? AND user_id = ? AND revoked_at IS NULL FOR UPDATE',
    [scope.organizationId, userId],
  )
  const ids = rows.map((row) => Number(row.id))
  if (ids.length) {
    await connection.execute(
      `UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = ?
       WHERE organization_id = ? AND user_id = ? AND revoked_at IS NULL`,
      [reason, scope.organizationId, userId],
    )
    await recordAuthAudit({ scope, action: 'AUTH_SESSION_REVOKED', userId, reasonCode: reason,
      metadata: { revokedSessions: ids.length } }, connection)
  }
  return ids
}

/** Thay bộ quyền tick của quán đích bằng đúng bản của quán nguồn. */
async function copyOverrides(connection: Executor, from: VenueScope, to: VenueScope, userId: number, actorUserId: number): Promise<void> {
  await connection.execute('DELETE FROM user_permission_overrides WHERE organization_id = ? AND user_id = ?',
    [to.organizationId, userId])
  await connection.execute(
    `INSERT INTO user_permission_overrides (organization_id, user_id, permission_id, is_enabled, updated_by_user_id)
     SELECT ?, user_id, permission_id, is_enabled, ? FROM user_permission_overrides
     WHERE organization_id = ? AND user_id = ?`,
    [to.organizationId, actorUserId, from.organizationId, userId],
  )
}

function scopeOfActor(actor: AuthenticatedActor): VenueScope {
  return { organizationId: actor.organizationId, venueId: actor.venueId }
}

/**
 * Một bộ quyền chung: sau khi đổi cấp hoặc quyền tick của một Admin ở quán `source`, chép sang mọi quán
 * khác mà Admin đó đang được tích. Đổi cấp thì đăng xuất ở các quán đó như ở quán nguồn.
 * Trả về các phiên đã thu hồi để báo sau commit.
 */
export async function syncAdminAcrossVenues(
  connection: Executor, source: VenueScope, userId: number, actorUserId: number,
): Promise<number[]> {
  const level = await adminLevelAt(connection, userId, source)
  if (!level) return []
  const revoked: number[] = []
  for (const scope of adminScopes) {
    if (scope.organizationId === source.organizationId) continue
    const current = await adminLevelAt(connection, userId, scope)
    if (!current) continue
    if (current !== level) {
      await connection.execute(
        `UPDATE membership_roles mr JOIN roles r ON r.id = mr.role_id
         JOIN memberships m ON m.organization_id = mr.organization_id AND m.id = mr.membership_id
         SET mr.access_level = ?
         WHERE mr.organization_id = ? AND m.user_id = ? AND r.code = 'ADMIN' AND mr.revoked_at IS NULL AND ${scopeFilter}`,
        [level, scope.organizationId, userId, scope.venueId],
      )
      revoked.push(...await revokeVenueSessions(connection, scope, userId, 'ACCESS_LEVEL_CHANGED'))
    }
    await copyOverrides(connection, source, scope, userId, actorUserId)
  }
  return revoked
}

export interface AdminVenuesView {
  account: AccountSummary
  /** venueId của các quán đang được tích, theo thứ tự 21GAM, MID9, BLANK. */
  venueIds: number[]
}

async function requireSuperAdmin(connection: Executor, actor: AuthenticatedActor): Promise<void> {
  if ((await authority(connection, actor)).role !== 'OWNER') {
    throw new AppError(403, 'VENUE_ACCESS_DENIED', 'Chỉ SuperAdmin được cấu hình quán cho tài khoản.')
  }
}

async function adminTarget(connection: Executor, actor: AuthenticatedActor, userId: number, lock: boolean): Promise<AccountSummary> {
  const row = (await selectAccounts(connection, actor, userId, lock))[0]
  if (!row) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản.')
  const account = toSummary(row)
  if (targetKind(account) !== 'ADMIN') {
    throw new AppError(409, 'TARGET_NOT_ADMIN', 'Chỉ tài khoản Admin Edit và Read-Only được tích nhiều quán.')
  }
  return account
}

async function grantedVenues(connection: Executor, userId: number): Promise<number[]> {
  const ids: number[] = []
  for (const scope of adminScopes) if (await adminLevelAt(connection, userId, scope)) ids.push(scope.venueId)
  return ids
}

export async function getAdminVenues(actor: AuthenticatedActor, userId: number): Promise<AdminVenuesView> {
  const connection = await databasePool.getConnection()
  try {
    await requireSuperAdmin(connection, actor)
    const account = await adminTarget(connection, actor, userId, false)
    return { account, venueIds: await grantedVenues(connection, userId) }
  } finally {
    connection.release()
  }
}

export async function setAdminVenues(
  actor: AuthenticatedActor, userId: number, expectedVersion: number, requested: readonly number[],
): Promise<AdminVenuesView> {
  const wanted = new Set(requested)
  if (!wanted.size) throw new AppError(400, 'NO_VENUE', 'Phải tích ít nhất một quán. Muốn bỏ hẳn tài khoản thì dùng Xoá.')
  for (const id of wanted) {
    if (!adminScopes.some((scope) => scope.venueId === id)) throw new AppError(400, 'INVALID_VENUE_ID', 'Mã quán không hợp lệ.')
  }
  const connection = await databasePool.getConnection()
  const revoked: number[] = []
  try {
    await connection.beginTransaction()
    await requireSuperAdmin(connection, actor)
    const account = await adminTarget(connection, actor, userId, true)
    if (account.version !== expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'Tài khoản vừa được thay đổi, hãy tải lại.')
    const source = scopeOfActor(actor)
    const level = account.accessLevel!
    const before = await grantedVenues(connection, userId)
    if (before.length === wanted.size && before.every((id) => wanted.has(id))) {
      throw new AppError(409, 'VENUES_UNCHANGED', 'Danh sách quán không thay đổi.')
    }
    for (const scope of adminScopes) {
      const has = before.includes(scope.venueId)
      const want = wanted.has(scope.venueId)
      if (has === want) continue
      if (!await hasRoleAt(connection, actor.userId, scope, 'OWNER')) {
        throw new AppError(403, 'VENUE_ACCESS_DENIED', 'Bạn không phải SuperAdmin của quán này.')
      }
      if (want) {
        const membershipId = await activeMembership(connection, userId, scope)
        if (membershipId === null) throw new AppError(409, 'MEMBERSHIP_SUSPENDED', 'Tài khoản đang bị tạm ngưng ở quán này.')
        await insertRole(connection, scope, membershipId, 'ADMIN', level, actor.userId)
        await copyOverrides(connection, source, scope, userId, actor.userId)
      } else {
        await connection.execute(
          `UPDATE membership_roles mr JOIN roles r ON r.id = mr.role_id
           JOIN memberships m ON m.organization_id = mr.organization_id AND m.id = mr.membership_id
           SET mr.revoked_at = UTC_TIMESTAMP(3), mr.revoked_by_user_id = ?
           WHERE mr.organization_id = ? AND m.user_id = ? AND r.code = 'ADMIN' AND mr.revoked_at IS NULL AND ${scopeFilter}`,
          [actor.userId, scope.organizationId, userId, scope.venueId],
        )
        await connection.execute(
          `UPDATE memberships m SET status = 'ENDED', ended_at = UTC_TIMESTAMP(3), version = version + 1
           WHERE m.organization_id = ? AND m.user_id = ?
             AND NOT EXISTS (SELECT 1 FROM membership_roles mr WHERE mr.membership_id = m.id AND mr.revoked_at IS NULL)`,
          [scope.organizationId, userId],
        )
        await connection.execute('DELETE FROM user_permission_overrides WHERE organization_id = ? AND user_id = ?',
          [scope.organizationId, userId])
        revoked.push(...await revokeVenueSessions(connection, scope, userId, 'VENUE_ACCESS_CHANGED'))
      }
    }
    await connection.execute('UPDATE users SET version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?', [userId])
    const after = adminScopes.map((scope) => scope.venueId).filter((id) => wanted.has(id))
    await recordAccountAudit(connection, actor, 'USER_VENUES_CHANGED', userId, expectedVersion,
      expectedVersion + 1, { from: before, to: after, revokedSessions: revoked.length })
    // Bỏ tích chính quán đang xem thì tài khoản biến khỏi danh sách quán này: trả về bản tóm tắt cũ.
    const row = (await selectAccounts(connection, actor, userId))[0]
    await connection.commit()
    if (revoked.length) notifySessionsRevoked({ sessionIds: revoked, userId, code: 'SESSION_REVOKED' })
    return { account: row ? toSummary(row) : { ...account, version: expectedVersion + 1 }, venueIds: after }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

// ── Xoá cứng ──────────────────────────────────────────────────────────────────────────────────────

/** Bảng/cột sở hữu theo người: xoá luôn thay vì chuyển cho "Tài khoản đã xoá". */
const OWNED_USER_COLUMNS = new Set(['auth_sessions.user_id', 'idempotency_keys.user_id',
  'user_permission_overrides.user_id', 'memberships.user_id'])
const OWNED_MEMBERSHIP_TABLES = new Set(['auth_sessions', 'membership_roles'])
/** Cột cố ý không có khoá ngoại nhưng vẫn trỏ tới người dùng. */
const EXTRA_USER_COLUMNS = [['incident_log', 'user_id']] as const
const EXTRA_MEMBERSHIP_COLUMNS = [['operation_log', 'actor_membership_id']] as const

const IDENTIFIER = /^[a-z0-9_]+$/

async function referencing(connection: Executor, table: 'users' | 'memberships'): Promise<[string, string][]> {
  const [rows] = await connection.execute<(RowDataPacket & { t: string; c: string })[]>(
    `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE() AND REFERENCED_TABLE_NAME = ? AND REFERENCED_COLUMN_NAME = 'id'
     ORDER BY TABLE_NAME, COLUMN_NAME`, [table],
  )
  const pairs = rows.map((row) => [row.t, row.c] as [string, string])
  for (const [t, c] of pairs) if (!IDENTIFIER.test(t) || !IDENTIFIER.test(c)) throw new Error(`Tên cột lạ: ${t}.${c}`)
  return pairs
}

async function tableExists(connection: Executor, table: string): Promise<boolean> {
  const [rows] = await connection.execute<RowDataPacket[]>(
    'SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [table],
  )
  return rows.length > 0
}

/** Tài khoản giữ chỗ (migration 0067). Tạo lại nếu thiếu, vd. DB test vừa dọn bảng users. */
export async function deletedAccountId(connection: Executor): Promise<number> {
  const [rows] = await connection.execute<(RowDataPacket & { id: number })[]>(
    'SELECT id FROM users WHERE username = ? FOR UPDATE', [DELETED_ACCOUNT_USERNAME],
  )
  if (rows[0]) return Number(rows[0].id)
  const [inserted] = await connection.execute<ResultSetHeader>(
    `INSERT INTO users (username, display_name, password_hash, status)
     VALUES (?, 'Tài khoản đã xoá', '!deleted', 'DISABLED')`, [DELETED_ACCOUNT_USERNAME],
  )
  return inserted.insertId
}

async function placeholderMembership(connection: Executor, organizationId: number, placeholder: number): Promise<number> {
  const [rows] = await connection.execute<(RowDataPacket & { id: number })[]>(
    'SELECT id FROM memberships WHERE organization_id = ? AND user_id = ? FOR UPDATE', [organizationId, placeholder],
  )
  if (rows[0]) return Number(rows[0].id)
  const [inserted] = await connection.execute<ResultSetHeader>(
    `INSERT INTO memberships (organization_id, user_id, status, ended_at)
     VALUES (?, ?, 'ENDED', UTC_TIMESTAMP(3))`, [organizationId, placeholder],
  )
  return inserted.insertId
}

export async function purgeAccount(
  actor: AuthenticatedActor, userId: number, expectedVersion: number, confirmUsername: string,
): Promise<{ revokedSessions: number }> {
  const connection = await databasePool.getConnection()
  let sessionIds: number[]
  try {
    await connection.beginTransaction()
    await requireSuperAdmin(connection, actor)
    const [users] = await connection.execute<(RowDataPacket & {
      username: string; version: number; is_system_owner: number
    })[]>('SELECT username, version, is_system_owner FROM users WHERE id = ? FOR UPDATE', [userId])
    const user = users[0]
    if (!user || user.username === DELETED_ACCOUNT_USERNAME) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản.')
    if (userId === actor.userId) throw new AppError(409, 'CANNOT_MANAGE_SELF', 'Không thể tự xoá tài khoản của mình.')
    if (Number(user.is_system_owner) === 1) throw new AppError(403, 'SYSTEM_OWNER_PROTECTED', 'Không xoá được tài khoản chủ hệ thống.')
    const superAdmin = await isSuperAdminAnywhere(connection, userId)
    if (superAdmin && !await isSystemOwner(connection, actor.userId)) {
      throw new AppError(403, 'OWNER_PROTECTED', 'Chỉ chủ hệ thống được xoá tài khoản SuperAdmin.')
    }
    if (Number(user.version) !== expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'Tài khoản vừa được thay đổi, hãy tải lại.')
    if (confirmUsername !== user.username) {
      throw new AppError(400, 'CONFIRMATION_MISMATCH', 'Tên đăng nhập xác nhận không khớp.')
    }

    const [roleRows] = await connection.execute<(RowDataPacket & { code: string; organization_id: number })[]>(
      `SELECT DISTINCT r.code, m.organization_id FROM memberships m
       JOIN membership_roles mr ON mr.organization_id = m.organization_id AND mr.membership_id = m.id
       JOIN roles r ON r.id = mr.role_id WHERE m.user_id = ? AND mr.revoked_at IS NULL`, [userId],
    )
    const placeholder = await deletedAccountId(connection)

    const [sessions] = await connection.execute<(RowDataPacket & { id: number })[]>(
      'SELECT id FROM auth_sessions WHERE user_id = ? AND revoked_at IS NULL', [userId],
    )
    sessionIds = sessions.map((row) => Number(row.id))
    await connection.execute('DELETE FROM auth_sessions WHERE user_id = ?', [userId])
    await connection.execute('DELETE FROM idempotency_keys WHERE user_id = ?', [userId])
    await connection.execute('DELETE FROM user_permission_overrides WHERE user_id = ?', [userId])

    const membershipColumns = (await referencing(connection, 'memberships'))
      .filter(([table, column]) => !OWNED_MEMBERSHIP_TABLES.has(table) && column !== 'organization_id')
    if (await tableExists(connection, EXTRA_MEMBERSHIP_COLUMNS[0][0])) membershipColumns.push(...EXTRA_MEMBERSHIP_COLUMNS.map((pair) => [...pair] as [string, string]))
    const [memberships] = await connection.execute<(RowDataPacket & { id: number; organization_id: number })[]>(
      'SELECT id, organization_id FROM memberships WHERE user_id = ? FOR UPDATE', [userId],
    )
    for (const membership of memberships) {
      const from = Number(membership.id)
      const to = await placeholderMembership(connection, Number(membership.organization_id), placeholder)
      await connection.execute('DELETE FROM membership_roles WHERE membership_id = ?', [from])
      // Khoá duy nhất (sự kiện, nhóm nhận, người xác nhận): bỏ bản trùng trước khi chuyển.
      await connection.execute(
        `DELETE a FROM preparation_ready_acknowledgements a
         JOIN preparation_ready_acknowledgements b
           ON b.event_id = a.event_id AND b.audience = a.audience AND b.acknowledged_by_membership_id = ?
         WHERE a.acknowledged_by_membership_id = ?`, [to, from],
      )
      for (const [table, column] of membershipColumns) {
        await connection.execute(`UPDATE \`${table}\` SET \`${column}\` = ? WHERE \`${column}\` = ?`, [to, from])
      }
      await connection.execute('DELETE FROM memberships WHERE id = ?', [from])
    }

    const userColumns = (await referencing(connection, 'users'))
      .filter(([table, column]) => !OWNED_USER_COLUMNS.has(`${table}.${column}`))
    for (const [table, column] of EXTRA_USER_COLUMNS) if (await tableExists(connection, table)) userColumns.push([table, column])
    for (const [table, column] of userColumns) {
      await connection.execute(`UPDATE \`${table}\` SET \`${column}\` = ? WHERE \`${column}\` = ?`, [placeholder, userId])
    }
    await connection.execute('DELETE FROM users WHERE id = ?', [userId])

    // Không ghi tên hay tên đăng nhập: yêu cầu là xoá toàn bộ thông tin. Chỉ giữ mã số và vai để truy vết.
    await recordAccountAudit(connection, actor, 'USER_ACCOUNT_PURGED', userId, expectedVersion, null, {
      roles: [...new Set(roleRows.map((row) => row.code))].sort(),
      venueIds: [...new Set(roleRows.map((row) => Number(row.organization_id)))].sort((a, b) => a - b),
      superAdmin, revokedSessions: sessionIds.length,
    })
    await connection.commit()
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
  if (sessionIds.length) notifySessionsRevoked({ sessionIds, userId, code: 'ACCOUNT_LOCKED' })
  return { revokedSessions: sessionIds.length }
}
