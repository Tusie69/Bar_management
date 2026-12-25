import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { recordAuthAudit } from '../../auth/auth-audit.js'
import {
  generateTemporaryPassword, hashPassword, PASSWORD_MAX, passwordPolicyIssue, verifyPassword,
} from '../../auth/password.js'
import { notifySessionsRevoked } from '../../auth/session-lifecycle.js'
import { env } from '../../config/env.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { ensureSuperAdminEverywhere, syncAdminAcrossVenues } from './multi-venue.repository.js'

const USERNAME_MAX = 80
const DISPLAY_NAME_MAX = 120
// TU-32: WAITER (Phục vụ) là cấp 6 và thuộc nhóm nhân viên, nên ADMIN WRITE
// quản lý được tài khoản Phục vụ giống Lễ tân và Thu ngân. Thiếu nó ở đây thì
// `listAssignableRoles` không trả về WAITER và không ai tạo được tài khoản
// Phục vụ, kể cả OWNER.
const STAFF_ROLES = new Set(['RECEPTIONIST', 'CUSTOMER_CARE', 'CASHIER', 'WAITER', 'WAREHOUSE'])

export type AccountStatus = 'ACTIVE' | 'DISABLED'
export type AdminAccessLevel = 'WRITE' | 'READ_ONLY'

export interface AccountSummary {
  id: number
  username: string
  displayName: string
  status: AccountStatus
  membershipStatus: string
  roles: string[]
  accessLevel: AdminAccessLevel | null
  lastLoginAt: string | null
  version: number
  /** Chủ hệ thống (19/12/2026): người duy nhất quản lý được SuperAdmin khác. */
  systemOwner: boolean
}

export interface CreateAccountInput {
  username: string
  displayName: string
  /** Bỏ trống để server sinh mật khẩu tạm (TU-34). */
  password?: string
  roleCode: string
  accessLevel?: AdminAccessLevel
}

/**
 * TU-34: mật khẩu tạm chỉ trả về đúng một lần, ngay trong response tạo tài
 * khoản hoặc reset. Nó không được lưu ở dạng rõ và không bao giờ vào log.
 */
export interface AccountWithTemporaryPassword {
  account: AccountSummary
  temporaryPassword: string | null
}

export interface AccountStatusResult {
  account: AccountSummary
  revokedSessions: number
}

export interface AccountRow extends RowDataPacket {
  id: number
  username: string
  display_name: string
  status: AccountStatus
  membership_status: string
  last_login_at: Date | null
  version: number
  role_codes: string | null
  admin_access_level: AdminAccessLevel | null
  is_system_owner: number
}

export interface Authority {
  role: 'OWNER' | 'ADMIN'
  accessLevel: AdminAccessLevel | null
}

export function toSummary(row: AccountRow): AccountSummary {
  return {
    id: Number(row.id), username: row.username, displayName: row.display_name,
    status: row.status, membershipStatus: row.membership_status,
    roles: row.role_codes ? row.role_codes.split(',').filter(Boolean).sort() : [],
    accessLevel: row.admin_access_level,
    lastLoginAt: row.last_login_at ? new Date(row.last_login_at).toISOString() : null,
    version: Number(row.version),
    systemOwner: Number(row.is_system_owner) === 1,
  }
}

function assertNewPassword(password: string): void {
  const issue = passwordPolicyIssue(password)
  if (issue) throw new AppError(400, 'WEAK_PASSWORD', issue)
}

export async function selectAccounts(
  connection: Pick<PoolConnection, 'execute'>,
  actor: AuthenticatedActor,
  userId?: number,
  lock = false,
): Promise<AccountRow[]> {
  const [rows] = await connection.execute<AccountRow[]>(
    `SELECT u.id, u.username, u.display_name, u.status, u.last_login_at, u.version, u.is_system_owner,
       m.status AS membership_status,
       (SELECT GROUP_CONCAT(r.code ORDER BY r.code)
          FROM membership_roles AS mr JOIN roles AS r ON r.id = mr.role_id
         WHERE mr.organization_id = m.organization_id AND mr.membership_id = m.id
           AND mr.revoked_at IS NULL AND (mr.venue_id IS NULL OR mr.venue_id = ?)) AS role_codes,
       (SELECT mr.access_level
          FROM membership_roles AS mr JOIN roles AS r ON r.id = mr.role_id
         WHERE mr.organization_id = m.organization_id AND mr.membership_id = m.id
           AND mr.revoked_at IS NULL AND (mr.venue_id IS NULL OR mr.venue_id = ?)
           AND r.code = 'ADMIN' LIMIT 1) AS admin_access_level
     FROM memberships AS m JOIN users AS u ON u.id = m.user_id
     WHERE m.organization_id = ? AND m.status <> 'ENDED'
       AND u.username <> '#tai-khoan-da-xoa' -- tài khoản giữ chỗ của xoá cứng (migration 0067)
       AND EXISTS (
         SELECT 1 FROM membership_roles AS scoped_mr
         WHERE scoped_mr.organization_id = m.organization_id AND scoped_mr.membership_id = m.id
           AND scoped_mr.revoked_at IS NULL
           AND (scoped_mr.venue_id IS NULL OR scoped_mr.venue_id = ?)
       )${userId === undefined ? '' : ' AND u.id = ?'}
     ORDER BY u.username${lock ? ' FOR UPDATE' : ''}`,
    userId === undefined
      ? [actor.venueId, actor.venueId, actor.organizationId, actor.venueId]
      : [actor.venueId, actor.venueId, actor.organizationId, actor.venueId, userId],
  )
  return rows
}

export async function authority(connection: Pick<PoolConnection, 'execute'>, actor: AuthenticatedActor): Promise<Authority> {
  const [rows] = await connection.execute<(RowDataPacket & {
    code: 'OWNER' | 'ADMIN'; access_level: AdminAccessLevel | null
  })[]>(
    `SELECT r.code, mr.access_level
     FROM membership_roles AS mr JOIN roles AS r ON r.id = mr.role_id
     WHERE mr.organization_id = ? AND mr.membership_id = ?
       AND mr.revoked_at IS NULL AND (mr.venue_id IS NULL OR mr.venue_id = ?)
       AND r.code IN ('OWNER', 'ADMIN')
     ORDER BY FIELD(r.code, 'OWNER', 'ADMIN') LIMIT 1`,
    [actor.organizationId, actor.membershipId, actor.venueId],
  )
  const row = rows[0]
  if (!row) throw new AppError(403, 'ACCOUNT_MANAGEMENT_DENIED', 'Không có quyền quản lý tài khoản.')
  return { role: row.code, accessLevel: row.access_level }
}

function requireWrite(value: Authority): void {
  if (value.role === 'ADMIN' && value.accessLevel !== 'WRITE') {
    throw new AppError(403, 'READ_ONLY_ACCOUNT', 'Tài khoản chỉ có quyền xem, không thể thực hiện thay đổi.')
  }
}

export function targetKind(account: AccountSummary): 'OWNER' | 'ADMIN' | 'STAFF' | 'UNKNOWN' {
  if (account.roles.includes('OWNER')) return 'OWNER'
  if (account.roles.includes('ADMIN')) return 'ADMIN'
  if (account.roles.some((role) => STAFF_ROLES.has(role))) return 'STAFF'
  return 'UNKNOWN'
}

/**
 * 19/12/2026: tài khoản SuperAdmin chỉ chủ hệ thống (anh Luân) quản lý được; còn chính chủ hệ thống thì
 * không ai quản lý được qua giao diện. `actorSystemOwner` lấy từ `isActorSystemOwner`.
 */
function assertTargetAllowed(
  actor: AuthenticatedActor, value: Authority, account: AccountSummary, actorSystemOwner = false,
): void {
  if (account.id === actor.userId) {
    throw new AppError(409, 'CANNOT_MANAGE_SELF', 'Không thể tự thay đổi quyền hoặc trạng thái tài khoản.')
  }
  if (account.systemOwner) throw new AppError(403, 'SYSTEM_OWNER_PROTECTED', 'Không quản lý được tài khoản chủ hệ thống.')
  const kind = targetKind(account)
  if (kind === 'OWNER' && value.role === 'OWNER' && actorSystemOwner) return
  if (kind === 'OWNER') throw new AppError(403, 'OWNER_PROTECTED', 'Chỉ chủ hệ thống được quản lý tài khoản SuperAdmin.')
  if (value.role === 'ADMIN' && kind !== 'STAFF') {
    throw new AppError(403, 'ADMIN_TARGET_DENIED', 'ADMIN chỉ được quản lý tài khoản nhân viên.')
  }
  if (kind === 'UNKNOWN') throw new AppError(403, 'TARGET_ROLE_DENIED', 'Vai trò mục tiêu không thuộc phạm vi quản lý.')
}

/**
 * 19/12/2026: đặt lại mật khẩu SuperAdmin khác chỉ còn chủ hệ thống làm được (trước đây SuperAdmin nào
 * cũng được). Mật khẩu lưu dạng băm một chiều nên "xem mật khẩu" của chủ hệ thống chính là đặt lại rồi
 * thấy ngay mật khẩu mới. Vẫn không ai tự reset mình (dùng "Đổi mật khẩu của tôi").
 */
export function assertPasswordResetAllowed(
  actor: AuthenticatedActor, value: Authority, account: AccountSummary, actorSystemOwner = false,
): void {
  assertTargetAllowed(actor, value, account, actorSystemOwner)
}

export async function isActorSystemOwner(connection: Pick<PoolConnection, 'execute'>, actor: AuthenticatedActor): Promise<boolean> {
  const [rows] = await connection.execute<(RowDataPacket & { is_system_owner: number })[]>(
    'SELECT is_system_owner FROM users WHERE id = ?', [actor.userId],
  )
  return Number(rows[0]?.is_system_owner ?? 0) === 1
}

export async function recordAccountAudit(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  action: string,
  targetUserId: number,
  versionBefore: number | null,
  versionAfter: number | null,
  changes: Record<string, unknown>,
): Promise<void> {
  await connection.execute(
    `INSERT INTO operation_log
      (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
       action, entity_type, entity_id, entity_version_before, entity_version_after, changes,
       reason_code, is_undoable)
     VALUES (?, ?, 'USER', ?, ?, ?, ?, 'user', ?, ?, ?, CAST(? AS JSON), 'MANUAL', 0)`,
    [actor.organizationId, actor.venueId, actor.userId, actor.membershipId,
      actor.authSessionId ?? null, action, targetUserId, versionBefore, versionAfter,
      JSON.stringify([{ type: 'account', ...changes }])],
  )
}

/**
 * `organizationId = null`: thu hồi ở MỌI quán. Dùng cho thay đổi thuộc về chính tài khoản (khoá, mật khẩu)
 * vì từ 19/12/2026 một tài khoản có thể có phiên ở cả ba quán của Admin tổng.
 */
async function revokeSessions(
  connection: PoolConnection,
  organizationId: number | null,
  userId: number,
  reason: string,
): Promise<number[]> {
  const where = organizationId === null ? 'user_id = ?' : 'organization_id = ? AND user_id = ?'
  const params = organizationId === null ? [userId] : [organizationId, userId]
  const [rows] = await connection.execute<(RowDataPacket & { id: number })[]>(
    `SELECT id FROM auth_sessions WHERE ${where} AND revoked_at IS NULL FOR UPDATE`, params,
  )
  const ids = rows.map((row) => Number(row.id))
  if (ids.length) {
    await connection.execute(
      `UPDATE auth_sessions SET revoked_at = UTC_TIMESTAMP(3), revoke_reason = ?
       WHERE ${where} AND revoked_at IS NULL`,
      [reason, ...params],
    )
    await recordAuthAudit({
      action: 'AUTH_SESSION_REVOKED', userId, reasonCode: reason,
      metadata: { revokedSessions: ids.length },
    }, connection)
  }
  return ids
}

function notifyRevoked(ids: number[], userId: number, locked = false): void {
  if (ids.length) {
    notifySessionsRevoked({ sessionIds: ids, userId, code: locked ? 'ACCOUNT_LOCKED' : 'SESSION_REVOKED' })
  }
}

export async function listAccounts(actor: AuthenticatedActor): Promise<AccountSummary[]> {
  const connection = await databasePool.getConnection()
  try {
    await authority(connection, actor)
    return (await selectAccounts(connection, actor)).map(toSummary)
  } finally {
    connection.release()
  }
}

export async function createAccount(
  actor: AuthenticatedActor,
  input: CreateAccountInput,
): Promise<AccountWithTemporaryPassword> {
  const username = input.username.trim()
  const displayName = input.displayName.trim()
  if (!username || username.length > USERNAME_MAX) throw new AppError(400, 'INVALID_USERNAME', 'Tên đăng nhập không hợp lệ.')
  if (!displayName || displayName.length > DISPLAY_NAME_MAX) throw new AppError(400, 'INVALID_DISPLAY_NAME', 'Tên hiển thị không hợp lệ.')
  // TU-34: không truyền mật khẩu thì server sinh mật khẩu tạm, và tài khoản
  // phải đổi nó trước khi dùng được API nghiệp vụ. Khi người quản trị tự đặt
  // mật khẩu (đường cũ của màn Cài đặt), đó là mật khẩu họ chọn chứ không
  // phải mật khẩu tạm, nên không ép đổi — ép đổi ở đó sẽ khóa các luồng đang
  // chạy mà không thêm được gì về an toàn.
  const generated = input.password === undefined
  const password: string = input.password ?? generateTemporaryPassword()
  assertNewPassword(password)
  const passwordHash = await hashPassword(password)
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const acting = await authority(connection, actor)
    requireWrite(acting)
    if (input.roleCode === 'OWNER') {
      // 19/12/2026: chỉ chủ hệ thống tạo SuperAdmin; SuperAdmin mới vào được cả ba quán ngay.
      if (acting.role !== 'OWNER' || !await isActorSystemOwner(connection, actor)) {
        throw new AppError(403, 'OWNER_CREATION_DENIED', 'Chỉ chủ hệ thống được tạo SuperAdmin.')
      }
    } else if (input.roleCode === 'ADMIN') {
      if (acting.role !== 'OWNER') throw new AppError(403, 'ADMIN_CREATION_DENIED', 'Chỉ OWNER được tạo ADMIN.')
      if (!input.accessLevel || !['WRITE', 'READ_ONLY'].includes(input.accessLevel)) {
        throw new AppError(400, 'INVALID_ACCESS_LEVEL', 'Cấp truy cập ADMIN không hợp lệ.')
      }
    } else if (!STAFF_ROLES.has(input.roleCode)) {
      throw new AppError(400, 'ROLE_NOT_ASSIGNABLE', 'Vai trò không được phép tạo.')
    }

    const [roleRows] = await connection.execute<(RowDataPacket & { id: number; code: string })[]>(
      'SELECT id, code FROM roles WHERE code = ? LIMIT 1', [input.roleCode],
    )
    const role = roleRows[0]
    if (!role) throw new AppError(400, 'ROLE_NOT_FOUND', 'Vai trò không tồn tại trong hệ thống.')
    const [existing] = await connection.execute<RowDataPacket[]>('SELECT id FROM users WHERE username = ? FOR UPDATE', [username])
    if (existing.length) throw new AppError(409, 'USERNAME_TAKEN', 'Tên đăng nhập này đã được dùng.')

    const [userResult] = await connection.execute<ResultSetHeader>(
      `INSERT INTO users (username, display_name, password_hash, status, must_change_password)
       VALUES (?, ?, ?, 'ACTIVE', ?)`,
      [username, displayName, passwordHash, generated ? 1 : 0],
    )
    const [membershipResult] = await connection.execute<ResultSetHeader>(
      'INSERT INTO memberships (organization_id, user_id) VALUES (?, ?)',
      [actor.organizationId, userResult.insertId],
    )
    await connection.execute(
      `INSERT INTO membership_roles
        (organization_id, membership_id, role_id, venue_id, access_level, granted_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [actor.organizationId, membershipResult.insertId, role.id, actor.venueId,
        input.roleCode === 'ADMIN' ? (input.accessLevel ?? null) : null, actor.userId],
    )
    if (input.roleCode === 'OWNER') await ensureSuperAdminEverywhere(connection, userResult.insertId, actor.userId)
    // Không ghi mật khẩu (kể cả mật khẩu tạm) vào audit, chỉ ghi việc đã sinh.
    await recordAccountAudit(connection, actor, 'USER_ACCOUNT_CREATED', userResult.insertId, null, 1, {
      roleCode: role.code, accessLevel: input.roleCode === 'ADMIN' ? input.accessLevel : null, venueId: actor.venueId,
      temporaryPassword: generated, mustChangePassword: generated,
    })
    const rows = await selectAccounts(connection, actor, userResult.insertId)
    await connection.commit()
    return { account: toSummary(rows[0]!), temporaryPassword: generated ? password : null }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

/** Xóa mềm ở quán đang quản lý. users và lịch sử nghiệp vụ dùng chung vẫn được giữ. */
export async function removeAccount(actor: AuthenticatedActor, userId: number, expectedVersion: number): Promise<void> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const acting = await authority(connection, actor)
    requireWrite(acting)
    const row = (await selectAccounts(connection, actor, userId, true))[0]
    if (!row) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản.')
    const current = toSummary(row)
    assertTargetAllowed(actor, acting, current, await isActorSystemOwner(connection, actor))
    if (targetKind(current) === 'OWNER') {
      // 19/12/2026: SuperAdmin có mặt ở mọi quán; gỡ khỏi một quán thì lần đăng nhập sau lại được gắn lại.
      throw new AppError(409, 'OWNER_EVERYWHERE', 'SuperAdmin có mặt ở cả ba quán. Dùng Khoá hoặc Xoá cứng.')
    }
    if (current.version !== expectedVersion) {
      throw new AppError(409, 'VERSION_CONFLICT', 'Tài khoản vừa được thay đổi, hãy tải lại.')
    }

    // Vai trò không chỉ định venue áp dụng cho toàn tổ chức. Không được vô tình
    // thu hồi quyền ở cơ sở khác nếu sau này một tổ chức quản lý nhiều quán.
    const [shared] = await connection.execute<RowDataPacket[]>(
      `SELECT 1 FROM memberships m JOIN membership_roles mr ON mr.membership_id = m.id
       WHERE m.organization_id = ? AND m.user_id = ? AND mr.revoked_at IS NULL
         AND mr.venue_id IS NULL AND EXISTS (
           SELECT 1 FROM venues WHERE organization_id = m.organization_id AND id <> ?
         ) LIMIT 1 FOR UPDATE`,
      [actor.organizationId, userId, actor.venueId],
    )
    if (shared.length) throw new AppError(409, 'SHARED_ROLE', 'Tài khoản có quyền chung cho nhiều quán trong tổ chức.')

    const [removed] = await connection.execute<ResultSetHeader>(
      `UPDATE membership_roles mr JOIN memberships m ON m.id = mr.membership_id AND m.organization_id = mr.organization_id
       SET mr.revoked_at = UTC_TIMESTAMP(3), mr.revoked_by_user_id = ?
       WHERE m.organization_id = ? AND m.user_id = ? AND mr.revoked_at IS NULL
         AND (mr.venue_id = ? OR mr.venue_id IS NULL)`,
      [actor.userId, actor.organizationId, userId, actor.venueId],
    )
    if (!removed.affectedRows) throw new AppError(409, 'VERSION_CONFLICT', 'Quyền truy cập vừa thay đổi, hãy tải lại.')
    await connection.execute(
      `UPDATE memberships m SET status = 'ENDED', ended_at = UTC_TIMESTAMP(3), version = version + 1
       WHERE m.organization_id = ? AND m.user_id = ?
         AND NOT EXISTS (SELECT 1 FROM membership_roles mr WHERE mr.membership_id = m.id AND mr.revoked_at IS NULL)`,
      [actor.organizationId, userId],
    )
    await connection.execute('UPDATE users SET version = version + 1 WHERE id = ?', [userId])
    const revoked = await revokeSessions(connection, actor.organizationId, userId, 'ACCOUNT_REMOVED')
    await recordAccountAudit(connection, actor, 'USER_ACCOUNT_REMOVED', userId, expectedVersion, expectedVersion + 1,
      { roles: current.roles, revokedSessions: revoked.length })
    await connection.commit()
    notifyRevoked(revoked, userId)
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

export async function setAccountStatus(
  actor: AuthenticatedActor, userId: number, expectedVersion: number, status: AccountStatus,
): Promise<AccountStatusResult> {
  const connection = await databasePool.getConnection()
  let revokedIds: number[] = []
  try {
    await connection.beginTransaction()
    const acting = await authority(connection, actor)
    requireWrite(acting)
    const currentRow = (await selectAccounts(connection, actor, userId, true))[0]
    if (!currentRow) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản.')
    const current = toSummary(currentRow)
    assertTargetAllowed(actor, acting, current, await isActorSystemOwner(connection, actor))
    if (current.version !== expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'Tài khoản vừa được thay đổi, hãy tải lại.')
    if (current.status === status) throw new AppError(409, 'ACCOUNT_STATUS_UNCHANGED', 'Tài khoản đã ở trạng thái này.')

    await connection.execute(
      `UPDATE users SET status = ?, version = version + 1, updated_at = UTC_TIMESTAMP(3)
       WHERE id = ? AND version = ?`, [status, userId, expectedVersion],
    )
    if (status === 'DISABLED') revokedIds = await revokeSessions(connection, null, userId, 'ACCOUNT_LOCKED')
    await recordAccountAudit(
      connection, actor, status === 'DISABLED' ? 'USER_ACCOUNT_LOCKED' : 'USER_ACCOUNT_UNLOCKED',
      userId, expectedVersion, expectedVersion + 1,
      { from: current.status, to: status, revokedSessions: revokedIds.length },
    )
    const rows = await selectAccounts(connection, actor, userId)
    await connection.commit()
    notifyRevoked(revokedIds, userId, true)
    return { account: toSummary(rows[0]!), revokedSessions: revokedIds.length }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

export async function setAdminAccessLevel(
  actor: AuthenticatedActor, userId: number, expectedVersion: number, accessLevel: AdminAccessLevel,
): Promise<AccountStatusResult> {
  const connection = await databasePool.getConnection()
  let revokedIds: number[]
  try {
    await connection.beginTransaction()
    const acting = await authority(connection, actor)
    if (acting.role !== 'OWNER') throw new AppError(403, 'ADMIN_ACCESS_DENIED', 'Chỉ OWNER được đổi cấp truy cập ADMIN.')
    const currentRow = (await selectAccounts(connection, actor, userId, true))[0]
    if (!currentRow) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản.')
    const current = toSummary(currentRow)
    assertTargetAllowed(actor, acting, current)
    if (targetKind(current) !== 'ADMIN') throw new AppError(409, 'TARGET_NOT_ADMIN', 'Tài khoản mục tiêu không phải ADMIN.')
    if (current.version !== expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'Tài khoản vừa được thay đổi, hãy tải lại.')
    if (current.accessLevel === accessLevel) throw new AppError(409, 'ACCESS_LEVEL_UNCHANGED', 'Cấp truy cập không thay đổi.')

    await connection.execute(
      `UPDATE membership_roles AS mr JOIN roles AS r ON r.id = mr.role_id
       JOIN memberships AS m ON m.organization_id = mr.organization_id AND m.id = mr.membership_id
       SET mr.access_level = ?
       WHERE mr.organization_id = ? AND m.user_id = ? AND r.code = 'ADMIN'
         AND mr.revoked_at IS NULL AND (mr.venue_id IS NULL OR mr.venue_id = ?)`,
      [accessLevel, actor.organizationId, userId, actor.venueId],
    )
    await connection.execute(
      'UPDATE users SET version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ? AND version = ?',
      [userId, expectedVersion],
    )
    revokedIds = await revokeSessions(connection, actor.organizationId, userId, 'ACCESS_LEVEL_CHANGED')
    // Một bộ quyền chung cho mọi quán đã tích (19/12/2026).
    revokedIds.push(...await syncAdminAcrossVenues(connection, actor, userId, actor.userId))
    await recordAccountAudit(connection, actor, 'ADMIN_ACCESS_LEVEL_CHANGED', userId, expectedVersion, expectedVersion + 1, {
      from: current.accessLevel, to: accessLevel, revokedSessions: revokedIds.length,
    })
    const rows = await selectAccounts(connection, actor, userId)
    await connection.commit()
    notifyRevoked(revokedIds, userId)
    return { account: toSummary(rows[0]!), revokedSessions: revokedIds.length }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

export async function resetAccountPassword(
  actor: AuthenticatedActor, userId: number, expectedVersion: number, newPassword?: string,
): Promise<AccountStatusResult & { temporaryPassword: string | null }> {
  const generated = newPassword === undefined
  const password: string = newPassword ?? generateTemporaryPassword()
  assertNewPassword(password)
  const passwordHash = await hashPassword(password)
  const connection = await databasePool.getConnection()
  let revokedIds: number[]
  try {
    await connection.beginTransaction()
    const acting = await authority(connection, actor)
    requireWrite(acting)
    const currentRow = (await selectAccounts(connection, actor, userId, true))[0]
    if (!currentRow) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'Không tìm thấy tài khoản.')
    const current = toSummary(currentRow)
    assertPasswordResetAllowed(actor, acting, current, await isActorSystemOwner(connection, actor))
    if (current.version !== expectedVersion) throw new AppError(409, 'VERSION_CONFLICT', 'Tài khoản vừa được thay đổi, hãy tải lại.')
    await connection.execute(
      `UPDATE users SET password_hash = ?, must_change_password = ?,
         version = version + 1, updated_at = UTC_TIMESTAMP(3)
       WHERE id = ? AND version = ?`, [passwordHash, generated ? 1 : 0, userId, expectedVersion],
    )
    revokedIds = await revokeSessions(connection, null, userId, 'PASSWORD_RESET')
    await recordAccountAudit(connection, actor, 'USER_PASSWORD_RESET', userId, expectedVersion, expectedVersion + 1, {
      revokedSessions: revokedIds.length, temporaryPassword: generated, mustChangePassword: generated,
    })
    const rows = await selectAccounts(connection, actor, userId)
    await connection.commit()
    notifyRevoked(revokedIds, userId)
    return {
      account: toSummary(rows[0]!),
      revokedSessions: revokedIds.length,
      temporaryPassword: generated ? password : null,
    }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

export async function changeOwnPassword(
  actor: AuthenticatedActor, currentPassword: string, newPassword: string,
): Promise<{ revokedSessions: number }> {
  assertNewPassword(newPassword)
  if (currentPassword.length > PASSWORD_MAX) throw new AppError(401, 'CURRENT_PASSWORD_INVALID', 'Mật khẩu hiện tại không chính xác.')
  const connection = await databasePool.getConnection()
  let revokedIds: number[]
  try {
    await connection.beginTransaction()
    const [rows] = await connection.execute<(RowDataPacket & { password_hash: string; version: number })[]>(
      'SELECT password_hash, version FROM users WHERE id = ? FOR UPDATE', [actor.userId],
    )
    const user = rows[0]
    if (!user || !await verifyPassword(currentPassword, user.password_hash)) {
      throw new AppError(401, 'CURRENT_PASSWORD_INVALID', 'Mật khẩu hiện tại không chính xác.')
    }
    if (await verifyPassword(newPassword, user.password_hash)) {
      throw new AppError(409, 'PASSWORD_UNCHANGED', 'Mật khẩu mới phải khác mật khẩu hiện tại.')
    }
    const passwordHash = await hashPassword(newPassword)
    // Đổi mật khẩu thành công là lúc duy nhất cờ mật khẩu tạm được gỡ.
    await connection.execute(
      `UPDATE users SET password_hash = ?, must_change_password = 0,
         version = version + 1, updated_at = UTC_TIMESTAMP(3) WHERE id = ?`,
      [passwordHash, actor.userId],
    )
    revokedIds = await revokeSessions(connection, null, actor.userId, 'PASSWORD_CHANGED')
    await recordAccountAudit(connection, actor, 'USER_PASSWORD_CHANGED', actor.userId,
      Number(user.version), Number(user.version) + 1, { revokedSessions: revokedIds.length })
    await connection.commit()
    notifyRevoked(revokedIds, actor.userId)
    return { revokedSessions: revokedIds.length }
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

export async function listAssignableRoles(actor: AuthenticatedActor): Promise<{ code: string; name: string }[]> {
  const connection = await databasePool.getConnection()
  try {
    const acting = await authority(connection, actor)
    const codes = acting.role === 'OWNER'
      ? [...(await isActorSystemOwner(connection, actor) ? ['OWNER'] : []), 'ADMIN', ...STAFF_ROLES]
      : acting.accessLevel === 'WRITE' ? [...STAFF_ROLES] : []
    if (!codes.length) return []
    const [rows] = await connection.execute<(RowDataPacket & { code: string; name: string })[]>(
      `SELECT code, name FROM roles WHERE code IN (${codes.map(() => '?').join(', ')}) ORDER BY code`, codes,
    )
    return rows.map((row) => ({ code: row.code, name: row.name }))
  } finally {
    connection.release()
  }
}

export function assertConfiguredOrganization(actor: AuthenticatedActor): void {
  if (actor.organizationId !== env.organizationId) {
    throw new AppError(403, 'ORGANIZATION_MISMATCH', 'Không có quyền trên tổ chức này.')
  }
}
