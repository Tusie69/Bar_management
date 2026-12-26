import type { PoolConnection } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'

/**
 * Một dòng nhật ký cho một thao tác tiền. `changes` KHÔNG mang dòng món, chuỗi QR hay thông tin khách: nhật ký đọc được
 * qua `audit.read` và xuất ra CSV; chuỗi QR mang số tài khoản nhận tiền.
 */
export async function logPaymentAction(
  connection: PoolConnection,
  actor: AuthenticatedActor,
  entry: {
    action: string
    entityType: string
    entityId: number
    changes: Record<string, unknown>
    idempotencyKey?: string
  },
): Promise<void> {
  await connection.execute(
    `INSERT INTO operation_log
       (organization_id, venue_id, actor_kind, actor_user_id, actor_membership_id, auth_session_id,
        idempotency_key, action, entity_type, entity_id, entity_version_before, entity_version_after,
        changes, reason_code, is_undoable)
     VALUES (?, ?, 'USER', ?, ?, ?, ?, ?, ?, ?, NULL, 1, CAST(? AS JSON), 'MANUAL', 0)`,
    [
      actor.organizationId, actor.venueId, actor.userId, actor.membershipId, actor.authSessionId ?? null,
      entry.idempotencyKey ?? null, entry.action, entry.entityType, entry.entityId, JSON.stringify([entry.changes]),
    ],
  )
}
