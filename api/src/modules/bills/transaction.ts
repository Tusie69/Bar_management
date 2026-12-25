import type { PoolConnection } from 'mysql2/promise'

import { databasePool } from '../../database/pool.js'

/** Chạy trong transaction của lớp chống bấm hai lần nếu có, không thì tự mở và tự đóng một transaction. */
export async function inTransaction<T>(
  transaction: PoolConnection | undefined, work: (connection: PoolConnection) => Promise<T>,
): Promise<T> {
  if (transaction) return work(transaction)
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    const result = await work(connection)
    await connection.commit()
    return result
  } catch (error) {
    await connection.rollback().catch(() => undefined)
    throw error
  } finally {
    connection.release()
  }
}
