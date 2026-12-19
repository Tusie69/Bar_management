/**
 * Hotfix 10/12/2026: Lễ tân mở Walk-in bàn A6 thì bị báo "Có bàn không tồn tại hoặc đã ngừng phục
 * vụ" (TABLE_NOT_FOUND). A6 còn nằm trong cụm ghép LAYOUT A6 + A7, A7 đã RETIRED (migration 0056).
 * resolveLayoutExpansion kéo A7 vào danh sách bàn rồi bước khoá bàn từ chối A7. Sơ đồ (hotfix
 * LT-0912a) đã coi bàn RETIRED không còn trong cụm; việc mở rộng cụm phải theo đúng quy tắc đó.
 */
import type { PoolConnection } from 'mysql2/promise'
import { describe, expect, it, vi } from 'vitest'

import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { resolveLayoutExpansion } from '../src/modules/tables/table-layout-group.repository.js'

// Sau khi khoá bàn, hàm đọc lại bản đã commit qua `committedReadPool`: ở đây trả cùng dữ liệu giả.
const committed = vi.hoisted(() => ({ execute: vi.fn() }))
vi.mock('../src/database/pool.js', () => ({ databasePool: {}, committedReadPool: committed }))

const actor = { organizationId: 1, venueId: 1, userId: 1 } as AuthenticatedActor

interface Member { groupId: number; tableId: number; status: 'ACTIVE' | 'OUT_OF_SERVICE' | 'RETIRED' }

function fakeConnection(members: Member[]): PoolConnection {
  const connection = {
    execute: (sql: string, params: unknown[]) => {
      // Tìm cụm: organization, venue, ngày kinh doanh (hai lần, xem layoutGroupOnDate), rồi id bàn.
      // Đọc thành viên: organization, venue, rồi id cụm.
      const isGroupLookup = /SELECT DISTINCT m.group_id/.test(sql)
      const ids = (params as number[]).slice(isGroupLookup ? 4 : 2)
      if (isGroupLookup) {
        const groupIds = [...new Set(members.filter((m) => ids.includes(m.tableId)).map((m) => m.groupId))]
        return Promise.resolve([groupIds.map((group_id) => ({ group_id })), []])
      }
      const rows = members
        .filter((m) => ids.includes(m.groupId))
        .map((m) => ({ group_id: m.groupId, table_id: m.tableId, status: m.status }))
      return Promise.resolve([rows, []])
    },
  }
  committed.execute.mockImplementation(connection.execute)
  return connection as unknown as PoolConnection
}

const A5 = 5
const A6 = 6
const A7 = 7

describe('resolveLayoutExpansion khi cụm có bàn RETIRED', () => {
  it('cụm A6 + A7, A7 RETIRED: chọn A6 chỉ ra A6, không còn là cụm', async () => {
    const connection = fakeConnection([
      { groupId: 50, tableId: A6, status: 'ACTIVE' },
      { groupId: 50, tableId: A7, status: 'RETIRED' },
    ])
    await expect(resolveLayoutExpansion(connection, actor, [A6], '2030-10-24'))
      .resolves.toEqual({ tableIds: [A6], layoutGroupId: null })
  })

  it('cụm A5 + A6 + A7, A7 RETIRED: vẫn là cụm A5 + A6', async () => {
    const connection = fakeConnection([
      { groupId: 50, tableId: A5, status: 'ACTIVE' },
      { groupId: 50, tableId: A6, status: 'ACTIVE' },
      { groupId: 50, tableId: A7, status: 'RETIRED' },
    ])
    await expect(resolveLayoutExpansion(connection, actor, [A6], '2030-10-24'))
      .resolves.toEqual({ tableIds: [A5, A6], layoutGroupId: 50 })
  })

  it('cụm không có bàn RETIRED: vẫn mở rộng đủ cụm như trước', async () => {
    const connection = fakeConnection([
      { groupId: 50, tableId: A6, status: 'ACTIVE' },
      { groupId: 50, tableId: A7, status: 'ACTIVE' },
    ])
    await expect(resolveLayoutExpansion(connection, actor, [A6], '2030-10-24'))
      .resolves.toEqual({ tableIds: [A6, A7], layoutGroupId: 50 })
  })
})
