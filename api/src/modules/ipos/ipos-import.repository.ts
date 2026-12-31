/**
 * Mã 406 — xem trước, nhập và gỡ file D07 của iPOS cho quán của phiên đăng nhập.
 *
 * Nhập là tất cả hoặc không gì cả. Bill nhận diện bằng `Mã hoá đơn` nên tải lại hay tải file chồng ngày không làm số tăng gấp đôi.
 * Trước khi đổi một bill, dạng cũ của nó được cất vào `ipos_bill_changes` để gỡ được lần nhập gần nhất.
 */
import { createHash } from 'node:crypto'

import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { applicationNow } from '../../time/application-clock.js'
import { logPaymentAction } from '../bills/payment-log.js'
import type { QueryExecutor, VenueScope } from '../venues/venue-config.js'
import { nightOf, parseD07, type D07File, type IposBill } from './d07.js'
import { readIposConfig, tableKey, type IposConfig } from './ipos-config.js'

export interface Period { from: string; to: string }
export interface ImportPreview {
  /** Khoảng ngày của file, chưa trừ đêm đang bán, để gửi lại nguyên khi bấm Nhập. */
  period: D07File['period']
  sha256: string
  bills: number
  totalVnd: number
  added: number
  changed: number
  unchanged: number
  removed: number
  /** Đêm chưa kết thúc nên bị bỏ khỏi lần nhập. */
  skippedNight: string | null
  unknownMethods: string[]
  /** Bàn trên iPOS không có trong sơ đồ của app. Có thể là tên người: chỉ hiện ở đây, không lưu. */
  unknownTables: string[]
}
export interface ImportEntry {
  importId: number
  from: string
  to: string
  bills: number
  added: number
  changed: number
  removed: number
  importedAt: string
  importedBy: string
  undoneAt: string | null
  canUndo: boolean
}

/** iPOS cho xuất tối đa ba tháng một lần. */
const MAX_PERIOD_DAYS = 92
const WRITE_CHUNK = 500
export const OTHER_TABLE = 'Bàn khác'

/** Một dòng `ipos_bills`, giờ ở dạng ISO để so sánh và để cất vào JSON. */
interface StoredBill {
  code: string; night: string; openedAt: string | null; closedAt: string; table: string; method: string
  grossVnd: number; discountVnd: number; serviceFeeVnd: number; taxVnd: number; totalVnd: number; removedAt: string | null
}
interface BillRow extends RowDataPacket {
  code: string; night: Date; opened_at: Date | null; closed_at: Date; table_name: string; method: string
  gross_vnd: string; discount_vnd: string; service_fee_vnd: string; tax_vnd: string; total_vnd: string; removed_at: Date | null
}
interface Change { code: string; before: StoredBill | null; after: StoredBill }
interface Plan { preview: ImportPreview; stored: Period; changes: Change[]; bills: number }

const BILL_COLUMNS = `code, night, opened_at, closed_at, table_name, method, gross_vnd, discount_vnd, service_fee_vnd, tax_vnd, total_vnd, removed_at`

const fromRow = (row: BillRow): StoredBill => ({
  code: row.code, night: row.night.toISOString().slice(0, 10), openedAt: row.opened_at?.toISOString() ?? null, closedAt: row.closed_at.toISOString(),
  table: row.table_name, method: row.method, grossVnd: Number(row.gross_vnd), discountVnd: Number(row.discount_vnd),
  serviceFeeVnd: Number(row.service_fee_vnd), taxVnd: Number(row.tax_vnd), totalVnd: Number(row.total_vnd),
  removedAt: row.removed_at?.toISOString() ?? null,
})
const fromFile = (bill: IposBill, table: string): StoredBill => ({
  ...bill, openedAt: bill.openedAt?.toISOString() ?? null, closedAt: bill.closedAt.toISOString(), table, removedAt: null,
})
const FIELDS = ['night', 'openedAt', 'closedAt', 'table', 'method', 'grossVnd', 'discountVnd', 'serviceFeeVnd', 'taxVnd', 'totalVnd',
  'removedAt'] as const satisfies readonly (keyof StoredBill)[]
const same = (left: StoredBill, right: StoredBill) => FIELDS.every((field) => left[field] === right[field])

const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
const chunks = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / WRITE_CHUNK) }, (_, i) => items.slice(i * WRITE_CHUNK, (i + 1) * WRITE_CHUNK))

export async function requireIposConfig(scope: VenueScope, executor?: QueryExecutor): Promise<IposConfig> {
  const config = await readIposConfig(scope, executor)
  if (!config) throw new AppError(404, 'IPOS_NOT_CONFIGURED', 'Quán này chưa khai báo cửa hàng iPOS.')
  return config
}

function choosePeriod(file: D07File, asked: Period | undefined): D07File['period'] {
  if (!asked || (asked.from === file.period.from && asked.to === file.period.to)) return file.period
  if (file.period.source === 'TITLE') {
    throw new AppError(422, 'IPOS_PERIOD_MISMATCH', 'Khoảng ngày khác với khoảng ngày ghi trong file.')
  }
  if (asked.from > asked.to || (Date.parse(asked.to) - Date.parse(asked.from)) / 86_400_000 >= MAX_PERIOD_DAYS) {
    throw new AppError(422, 'IPOS_PERIOD_INVALID', `Khoảng ngày phải đúng thứ tự và tối đa ${MAX_PERIOD_DAYS} ngày.`)
  }
  if (file.bills.some((bill) => bill.night < asked.from || bill.night > asked.to)) {
    throw new AppError(422, 'IPOS_BILL_OUTSIDE_PERIOD', 'Khoảng ngày bạn chọn không phủ hết hoá đơn trong file.')
  }
  return { ...asked, source: file.period.source }
}

/** Đọc file, so với bill đang lưu. Không ghi gì. */
async function plan(executor: PoolConnection | typeof databasePool, scope: VenueScope, bytes: Buffer, fileName: string, asked?: Period): Promise<Plan> {
  const config = await requireIposConfig(scope, executor)
  const file = parseD07(bytes, fileName, config.storeId)
  const period = choosePeriod(file, asked)

  const currentNight = nightOf(applicationNow())
  const skippedNight = period.to >= currentNight ? currentNight : null
  const stored: Period = { from: period.from, to: skippedNight ? dayBefore(currentNight) : period.to }
  if (stored.from > stored.to) {
    throw new AppError(422, 'IPOS_NIGHT_NOT_ENDED', 'Đêm trong file chưa kết thúc. Hãy xuất lại sau 15:00 ngày hôm sau.')
  }
  const fresh = file.bills.filter((bill) => bill.night <= stored.to)

  const [tables] = await executor.query<(RowDataPacket & { code: string })[]>(
    'SELECT code FROM dining_tables WHERE organization_id = ? AND venue_id = ?', [scope.organizationId, scope.venueId])
  const known = new Set(tables.map((row) => tableKey(row.code, config)).filter((key) => key !== null))
  const isKnown = (name: string) => { const key = tableKey(name, config); return key !== null && known.has(key) }
  // Một chữ kèm số (`Social 01`) là mã bàn; mọi tên khác có thể là tên người nên không lưu. Phần sau ` - ` cũng là chữ tự do.
  const savedTable = (name: string) => {
    const code = name.split(' - ')[0]!.trim()
    return isKnown(code) || (tableKey(code, config) !== null && /^\S+?\s?\d+$/.test(code)) ? code.slice(0, 60) : OTHER_TABLE
  }

  const existing = new Map<string, StoredBill>()
  const remember = (rows: BillRow[]) => { for (const row of rows) existing.set(row.code, fromRow(row)) }
  remember((await executor.query<BillRow[]>(
    `SELECT ${BILL_COLUMNS} FROM ipos_bills WHERE organization_id = ? AND venue_id = ? AND night BETWEEN ? AND ?`,
    [scope.organizationId, scope.venueId, stored.from, stored.to]))[0])
  for (const codes of chunks(fresh.map((bill) => bill.code).filter((code) => !existing.has(code)))) {
    remember((await executor.query<BillRow[]>(
      `SELECT ${BILL_COLUMNS} FROM ipos_bills WHERE organization_id = ? AND venue_id = ? AND code IN (?)`,
      [scope.organizationId, scope.venueId, codes]))[0])
  }

  const changes: Change[] = []
  let added = 0
  let changed = 0
  for (const bill of fresh) {
    const after = fromFile(bill, savedTable(bill.table))
    const before = existing.get(bill.code) ?? null
    if (before && same(before, after)) continue
    if (before) changed += 1
    else added += 1
    changes.push({ code: bill.code, before, after })
  }
  const present = new Set(fresh.map((bill) => bill.code))
  const now = applicationNow().toISOString()
  const gone = [...existing.values()].filter((bill) => !present.has(bill.code) && bill.removedAt === null)
  for (const before of gone) changes.push({ code: before.code, before, after: { ...before, removedAt: now } })

  return {
    stored, changes, bills: fresh.length,
    preview: {
      period, sha256: createHash('sha256').update(bytes).digest('hex'), bills: fresh.length,
      totalVnd: fresh.reduce((total, bill) => total + bill.totalVnd, 0),
      added, changed, unchanged: fresh.length - added - changed, removed: gone.length, skippedNight,
      unknownMethods: file.unknownMethods,
      unknownTables: [...new Set(fresh.map((bill) => bill.table).filter((name) => !isKnown(name)))].sort((a, b) => a.localeCompare(b, 'vi')),
    },
  }
}

export async function previewImport(actor: AuthenticatedActor, bytes: Buffer, fileName: string, period?: Period): Promise<ImportPreview> {
  return (await plan(databasePool, actor, bytes, fileName, period)).preview
}

/**
 * Một quán một lần nhập hoặc gỡ tại một thời điểm. Dùng khoá có tên chứ không tự khoá dòng `venues`. Khoá ngoại vẫn giữ dòng đó ở mức
 * chia sẻ từ lệnh ghi đầu tiên tới khi xong, nên việc đọc file và so bill phải làm hết trước khi ghi.
 */
export async function exclusively<T>(scope: VenueScope, work: (connection: PoolConnection) => Promise<T>): Promise<T> {
  const connection = await databasePool.getConnection()
  const lock = `ipos-import:${scope.venueId}`
  try {
    const [rows] = await connection.query<(RowDataPacket & { locked: number | string | null })[]>('SELECT GET_LOCK(?, 10) AS locked', [lock])
    if (Number(rows[0]?.locked) !== 1) throw new AppError(409, 'IPOS_IMPORT_BUSY', 'Có người đang nhập file iPOS của quán. Hãy thử lại sau ít phút.')
    try {
      await connection.beginTransaction()
      const result = await work(connection)
      await connection.commit()
      return result
    } catch (error) {
      await connection.rollback().catch(() => undefined)
      throw error
    } finally {
      await connection.query('DO RELEASE_LOCK(?)', [lock]).catch(() => connection.destroy())
    }
  } finally {
    connection.release()
  }
}

async function saveBills(connection: PoolConnection, scope: VenueScope, bills: readonly StoredBill[]): Promise<void> {
  const instant = (value: string | null) => (value === null ? null : new Date(value))
  for (const part of chunks(bills)) {
    await connection.query(
      `INSERT INTO ipos_bills (organization_id, venue_id, ${BILL_COLUMNS}) VALUES ?
       ON DUPLICATE KEY UPDATE night = VALUES(night), opened_at = VALUES(opened_at), closed_at = VALUES(closed_at), table_name = VALUES(table_name),
         method = VALUES(method), gross_vnd = VALUES(gross_vnd), discount_vnd = VALUES(discount_vnd), service_fee_vnd = VALUES(service_fee_vnd),
         tax_vnd = VALUES(tax_vnd), total_vnd = VALUES(total_vnd), removed_at = VALUES(removed_at)`,
      [part.map((bill) => [scope.organizationId, scope.venueId, bill.code, bill.night, instant(bill.openedAt), instant(bill.closedAt), bill.table,
        bill.method, bill.grossVnd, bill.discountVnd, bill.serviceFeeVnd, bill.taxVnd, bill.totalVnd, instant(bill.removedAt)])])
  }
}

export async function importD07(
  actor: AuthenticatedActor, bytes: Buffer, fileName: string, period: Period, expectedSha256: string,
): Promise<{ importId: number | null; preview: ImportPreview }> {
  return exclusively(actor, async (connection) => {
    const { preview, stored, changes, bills } = await plan(connection, actor, bytes, fileName, period)
    if (preview.sha256 !== expectedSha256) throw new AppError(409, 'IPOS_FILE_CHANGED', 'File đã khác với lúc xem trước. Hãy chọn lại file.')
    if (!changes.length) {
      const [covering] = await connection.query<RowDataPacket[]>(
        `SELECT id FROM ipos_imports WHERE organization_id = ? AND venue_id = ? AND undone_at IS NULL AND period_from <= ? AND period_to >= ? LIMIT 1`,
        [actor.organizationId, actor.venueId, stored.from, stored.to])
      if (covering.length) return { importId: null, preview }
    }
    const [created] = await connection.query<ResultSetHeader>(
      `INSERT INTO ipos_imports (organization_id, venue_id, period_from, period_to, file_sha256, bill_count, added_count, changed_count,
         removed_count, imported_by_user_id) VALUES (?, ?, ?, ?, UNHEX(?), ?, ?, ?, ?, ?)`,
      [actor.organizationId, actor.venueId, stored.from, stored.to, preview.sha256, bills, preview.added, preview.changed, preview.removed, actor.userId])
    await saveBills(connection, actor, changes.map((change) => change.after))
    for (const part of chunks(changes)) {
      await connection.query('INSERT INTO ipos_bill_changes (venue_id, import_id, code, before_row) VALUES ?',
        [part.map((change) => [actor.venueId, created.insertId, change.code, change.before && JSON.stringify(change.before)])])
    }
    await logPaymentAction(connection, actor, {
      action: 'IPOS_IMPORTED', entityType: 'ipos_import', entityId: created.insertId,
      changes: { ...stored, bills, added: preview.added, changed: preview.changed, removed: preview.removed },
    })
    return { importId: created.insertId, preview }
  })
}

const LATEST = 'SELECT id, period_from, period_to FROM ipos_imports WHERE organization_id = ? AND venue_id = ? AND undone_at IS NULL ORDER BY id DESC LIMIT 1'
const dateOnly = (value: Date) => value.toISOString().slice(0, 10)

/** Chỉ gỡ được lần gần nhất: gỡ lần ở giữa thì không biết bill nên trở về dạng nào. */
export async function undoLatestImport(actor: AuthenticatedActor, importId: number): Promise<void> {
  await exclusively(actor, async (connection) => {
    const [[latest]] = await connection.query<(RowDataPacket & { id: string; period_from: Date; period_to: Date })[]>(
      LATEST, [actor.organizationId, actor.venueId])
    if (Number(latest?.id) !== importId) throw new AppError(409, 'IPOS_NOT_LATEST', 'Chỉ gỡ được lần nhập gần nhất. Hãy tải lại trang.')
    const [rows] = await connection.query<(RowDataPacket & { code: string; before_row: StoredBill | string | null })[]>(
      'SELECT code, before_row FROM ipos_bill_changes WHERE venue_id = ? AND import_id = ?', [actor.venueId, importId])
    const created = rows.filter((row) => row.before_row === null).map((row) => row.code)
    for (const codes of chunks(created)) {
      await connection.query('DELETE FROM ipos_bills WHERE venue_id = ? AND code IN (?)', [actor.venueId, codes])
    }
    await saveBills(connection, actor, rows.flatMap((row) =>
      row.before_row === null ? [] : [typeof row.before_row === 'string' ? JSON.parse(row.before_row) as StoredBill : row.before_row]))
    await connection.query('UPDATE ipos_imports SET undone_at = UTC_TIMESTAMP(3), undone_by_user_id = ? WHERE venue_id = ? AND id = ?',
      [actor.userId, actor.venueId, importId])
    await logPaymentAction(connection, actor, {
      action: 'IPOS_IMPORT_UNDONE', entityType: 'ipos_import', entityId: importId,
      changes: { from: dateOnly(latest!.period_from), to: dateOnly(latest!.period_to), bills: rows.length },
    })
  })
}

export async function listImports(scope: VenueScope): Promise<ImportEntry[]> {
  const [rows] = await databasePool.query<(RowDataPacket & {
    id: string; period_from: Date; period_to: Date; bill_count: number; added_count: number; changed_count: number; removed_count: number
    imported_at: Date; imported_by: string; undone_at: Date | null
  })[]>(
    `SELECT i.id, i.period_from, i.period_to, i.bill_count, i.added_count, i.changed_count, i.removed_count, i.imported_at,
            u.display_name AS imported_by, i.undone_at
       FROM ipos_imports AS i JOIN users AS u ON u.id = i.imported_by_user_id
      WHERE i.organization_id = ? AND i.venue_id = ? ORDER BY i.id DESC LIMIT 20`, [scope.organizationId, scope.venueId])
  const [[latest]] = await databasePool.query<(RowDataPacket & { id: string })[]>(LATEST, [scope.organizationId, scope.venueId])
  return rows.map((row) => ({
    importId: Number(row.id), from: dateOnly(row.period_from), to: dateOnly(row.period_to), bills: row.bill_count, added: row.added_count,
    changed: row.changed_count, removed: row.removed_count, importedAt: row.imported_at.toISOString(), importedBy: row.imported_by,
    undoneAt: row.undone_at?.toISOString() ?? null, canUndo: latest !== undefined && Number(latest.id) === Number(row.id),
  }))
}
