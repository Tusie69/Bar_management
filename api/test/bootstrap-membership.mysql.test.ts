/**
 * Kế hoạch 3 cơ sở, Task 6: `auth:bootstrap --existing-user` gắn một tài khoản
 * đã có (chủ quán) vào tổ chức của cơ sở mới thay vì báo trùng username.
 */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { attachExistingUser } from '../src/auth/bootstrap-membership.js'
import { databasePool } from '../src/database/pool.js'
import { actor, clearFixture, initializeFixture, resetFixture } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

async function roleId(code: string): Promise<number> {
  const [rows] = await databasePool.execute<RowDataPacket[]>('SELECT id FROM roles WHERE code = ?', [code])
  return Number(rows[0]!.id)
}

async function attach(username: string, roleCode = 'OWNER', accessLevel: string | null = null) {
  const connection = await databasePool.getConnection()
  try {
    await attachExistingUser(connection, { username, organizationId: 11, venueId: 11, roleId: await roleId(roleCode), accessLevel })
  } finally {
    connection.release()
  }
}

mysqlDescribe('attachExistingUser — gắn tài khoản có sẵn vào cơ sở mới (DB _test)', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await databasePool.execute("INSERT INTO organizations (id, code, name) VALUES (11, 'MID9', 'MID9')")
    await databasePool.execute("INSERT INTO venues (id, organization_id, code, name) VALUES (11, 11, 'MID9', 'MID9')")
  })
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('chủ quán thuộc cơ sở 1 thành thành viên OWNER của MID9, gọi lại thì từ chối', async () => {
    await attach('integration_owner')
    const [memberships] = await databasePool.execute<RowDataPacket[]>(
      `SELECT m.organization_id, r.code AS role, mr.venue_id FROM memberships m
       JOIN membership_roles mr ON mr.membership_id = m.id AND mr.organization_id = m.organization_id
       JOIN roles r ON r.id = mr.role_id
       WHERE m.user_id = 9802 ORDER BY m.organization_id`,
    )
    expect(memberships.map((row) => [Number(row.organization_id), String(row.role), Number(row.venue_id)])).toEqual([
      [actor.organizationId, 'OWNER', actor.venueId],
      [11, 'OWNER', 11],
    ])
    await expect(attach('integration_owner')).rejects.toThrow('Tài khoản đã là thành viên của tổ chức này.')
  })

  it('username lạ hoặc tài khoản đã khoá thì từ chối, không ghi gì', async () => {
    await expect(attach('khong_ton_tai')).rejects.toThrow('Không tìm thấy tài khoản.')
    await databasePool.execute("UPDATE users SET status = 'DISABLED' WHERE id = 9802")
    await expect(attach('integration_owner')).rejects.toThrow('Không tìm thấy tài khoản.')
    const [rows] = await databasePool.execute<RowDataPacket[]>('SELECT COUNT(*) AS n FROM memberships WHERE organization_id = 11')
    expect(Number(rows[0]!.n)).toBe(0)
  })

  it('ADMIN mang access_level', async () => {
    await attach('integration_care', 'ADMIN', 'READ_ONLY')
    const [rows] = await databasePool.execute<RowDataPacket[]>(
      'SELECT access_level FROM membership_roles WHERE organization_id = 11',
    )
    expect(rows.map((row) => String(row.access_level))).toEqual(['READ_ONLY'])
  })
})
