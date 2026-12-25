/** Đợt 3, Việc 1 — ảnh chuyển khoản của bill. Ảnh chỉ thêm, không sửa và không xoá được từ màn hình. */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import { createHash } from 'node:crypto'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { logPaymentAction } from './payment-log.js'
import { assertPayable, lockBill } from './payment.repository.js'
import type { ProofImage } from './proof-image.js'

const MAX_PROOFS_PER_BILL = 5

export interface TransferProofView {
  id: number
  billId: number
  contentType: string
  byteSize: number
  uploadedBy: string
  uploadedAt: string
}

interface ProofRow extends RowDataPacket {
  id: number | string
  bill_id: number | string
  content_type: string
  byte_size: number | string
  display_name: string
  uploaded_at: Date | string
}

const toView = (row: ProofRow): TransferProofView => ({
  id: Number(row.id),
  billId: Number(row.bill_id),
  contentType: row.content_type,
  byteSize: Number(row.byte_size),
  uploadedBy: row.display_name,
  uploadedAt: (row.uploaded_at instanceof Date ? row.uploaded_at : new Date(`${row.uploaded_at}Z`)).toISOString(),
})

export async function listTransferProofs(actor: AuthenticatedActor, billId: number): Promise<TransferProofView[]> {
  const [bills] = await databasePool.execute<RowDataPacket[]>(
    'SELECT 1 FROM bills WHERE organization_id = ? AND venue_id = ? AND id = ?',
    [actor.organizationId, actor.venueId, billId],
  )
  if (!bills.length) throw new AppError(404, 'BILL_NOT_FOUND', 'Không tìm thấy bill trong địa điểm này.')
  const [rows] = await databasePool.execute<ProofRow[]>(
    `SELECT p.id, p.bill_id, p.content_type, p.byte_size, u.display_name, p.uploaded_at
       FROM bill_transfer_proofs p JOIN users u ON u.id = p.uploaded_by_user_id
      WHERE p.organization_id = ? AND p.venue_id = ? AND p.bill_id = ? ORDER BY p.id`,
    [actor.organizationId, actor.venueId, billId],
  )
  return rows.map(toView)
}

export async function readTransferProof(
  actor: AuthenticatedActor, billId: number, proofId: number,
): Promise<{ contentType: string; bytes: Buffer }> {
  const [rows] = await databasePool.execute<(RowDataPacket & { content_type: string; image: Buffer })[]>(
    `SELECT content_type, image FROM bill_transfer_proofs
      WHERE organization_id = ? AND venue_id = ? AND bill_id = ? AND id = ?`,
    [actor.organizationId, actor.venueId, billId, proofId],
  )
  if (!rows[0]) throw new AppError(404, 'TRANSFER_PROOF_NOT_FOUND', 'Không tìm thấy ảnh chuyển khoản.')
  return { contentType: rows[0].content_type, bytes: rows[0].image }
}

/** Gửi lại đúng ảnh cũ thì trả về danh sách đang có, không lưu thêm. */
export async function addTransferProof(
  actor: AuthenticatedActor, billId: number, image: ProofImage,
): Promise<TransferProofView[]> {
  const sha256 = createHash('sha256').update(image.bytes).digest('hex')
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const bill = await lockBill(connection, actor, billId)
    const [stored] = await connection.execute<(RowDataPacket & { sha256: string })[]>(
      'SELECT sha256 FROM bill_transfer_proofs WHERE venue_id = ? AND bill_id = ?', [actor.venueId, billId],
    )
    if (!stored.some((row) => row.sha256 === sha256)) {
      await assertPayable(connection, actor, bill)
      if (stored.length >= MAX_PROOFS_PER_BILL) {
        throw new AppError(409, 'TRANSFER_PROOF_LIMIT', `Mỗi bill lưu tối đa ${MAX_PROOFS_PER_BILL} ảnh.`)
      }
      const [result] = await connection.execute<ResultSetHeader>(
        `INSERT INTO bill_transfer_proofs
           (organization_id, venue_id, bill_id, content_type, byte_size, sha256, image, uploaded_by_user_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [actor.organizationId, actor.venueId, billId, image.contentType, image.bytes.length, sha256, image.bytes, actor.userId],
      )
      await logPaymentAction(connection, actor, {
        action: 'BILL_TRANSFER_PROOF_ADDED', entityType: 'bill', entityId: billId,
        changes: {
          type: 'bill_transfer_proof_added', billId, billCode: bill.bill_code,
          proofId: Number(result.insertId), byteSize: image.bytes.length,
        },
      })
    }
    await connection.commit()
  } catch (error) {
    await connection.rollback().catch(() => undefined)
    throw error
  } finally {
    connection.release()
  }
  return listTransferProofs(actor, billId)
}
