/**
 * Việc 505 — nạp danh mục hàng ban đầu vào kho của MỘT quán. Hướng dẫn: `docs/stock-items-import.md`.
 *
 *   pnpm --filter @21gam/api stock:import --file="C:\path\mid9.xlsx" --venue=MID9
 *   pnpm --filter @21gam/api stock:import --file="C:\path\mid9.xlsx" --venue=MID9 --apply --by=<tên đăng nhập>
 *
 * Chỉ THÊM hàng chưa có mã trong quán. Hàng đã có không bao giờ bị sửa: thủ kho có thể đã chỉnh nó trên app.
 */
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import { hasPermission } from '../src/auth/auth.service.js'
import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { env } from '../src/config/env.js'
import { databasePool } from '../src/database/pool.js'
import type { StockItemInput } from '../src/modules/inventory/inventory.model.js'
import { formatVatRate } from '../src/modules/bills/bill-total.js'
import { createStockItem } from '../src/modules/inventory/inventory.repository.js'
import { unitsFromMilli } from '../src/modules/inventory/stock-balance.js'
import { findImportVenue, type MenuImportVenue } from '../src/modules/menu/menu-import.repository.js'
import { STOCK_CHOICES, STOCK_COLUMNS, STOCK_FIELDS, readStockWorkbook, type StockRow } from './stock-workbook.js'

type Scope = Pick<AuthenticatedActor, 'organizationId' | 'venueId'>
interface ExistingItem { isActive: boolean; item: StockItemInput }

export interface StockImportOutcome {
  /** Hàng chưa có mã trong quán: đã thêm, hoặc sẽ thêm khi chạy thử. */
  created: StockRow[]
  unchanged: StockRow[]
  /** Mã đã có nhưng nội dung khác file. Giữ nguyên hàng trong kho. */
  different: { row: StockRow; changes: string[] }[]
  notes: { rowNumber: number; message: string }[]
}

async function existingItems(scope: Scope, executor: Pick<PoolConnection, 'execute'>): Promise<ExistingItem[]> {
  const [rows] = await executor.execute<(RowDataPacket & {
    code: string; name: string; category: string; base_unit: StockItemInput['baseUnit']; unit_name: string; unit_content: number
    counts_tenths: number; count_cycle: StockItemInput['countCycle']; min_quantity_milli: string | null; vat_rate_basis_points: number | null; is_active: number
  })[]>(
    `SELECT code, name, category, base_unit, unit_name, unit_content, counts_tenths, count_cycle, min_quantity_milli,
            vat_rate_basis_points, is_active
       FROM stock_items WHERE organization_id = ? AND venue_id = ?`, [scope.organizationId, scope.venueId])
  return rows.map((row) => ({
    isActive: Boolean(row.is_active),
    item: {
      code: row.code, name: row.name, category: row.category, baseUnit: row.base_unit, unitName: row.unit_name,
      unitContent: Number(row.unit_content), countsTenths: Boolean(row.counts_tenths), countCycle: row.count_cycle,
      minQuantity: row.min_quantity_milli === null ? null : unitsFromMilli(Number(row.min_quantity_milli), Number(row.unit_content)),
      vatRateBasisPoints: row.vat_rate_basis_points === null ? null : Number(row.vat_rate_basis_points),
    },
  }))
}

/** Giá trị theo đúng chữ người điền thấy trong file Excel. */
function shown(field: typeof STOCK_FIELDS[number], value: StockItemInput[typeof STOCK_FIELDS[number]]): string {
  if (value === null || value === undefined) return 'trống'
  if (field === 'vatRateBasisPoints') return formatVatRate(Number(value))
  const labels = field === 'baseUnit' || field === 'countsTenths' || field === 'countCycle' ? Object.entries(STOCK_CHOICES[field]) : []
  const label = labels.find(([, stored]) => stored === value)?.[0]
  return label ?? (typeof value === 'number' ? value.toLocaleString('vi-VN', { maximumFractionDigits: 3 }) : String(value))
}

function compare(rows: readonly StockRow[], existing: readonly ExistingItem[]): StockImportOutcome {
  const outcome: StockImportOutcome = { created: [], unchanged: [], different: [], notes: [] }
  const byCode = new Map(existing.map((entry) => [entry.item.code, entry]))
  const nameKey = (name: string) => name.toLocaleLowerCase('vi')
  const known = [...existing.map((entry) => entry.item), ...rows.map((row) => row.item)]
  for (const row of rows) {
    const current = byCode.get(row.item.code)
    if (!current) {
      outcome.created.push(row)
      const twin = known.find((item) => item.code !== row.item.code && nameKey(item.name) === nameKey(row.item.name))
      if (twin) {
        outcome.notes.push({
          rowNumber: row.rowNumber,
          message: `“${row.item.name}” (${row.item.code}) cùng tên với mặt hàng mã ${twin.code}. Kiểm lại kẻo một mặt hàng thành hai.`,
        })
      }
      continue
    }
    const changes = STOCK_FIELDS.flatMap((field, index) => row.item[field] === undefined || current.item[field] === row.item[field]
      ? []
      : [`${STOCK_COLUMNS[index]}: trong kho là ${shown(field, current.item[field])}, trong file là ${shown(field, row.item[field])}`])
    if (changes.length) outcome.different.push({ row, changes })
    else outcome.unchanged.push(row)
    if (!current.isActive) {
      outcome.notes.push({ rowNumber: row.rowNumber, message: `${row.item.code} đang bị ẩn trong kho. Lệnh này không hiện lại.` })
    }
  }
  return outcome
}

export async function previewStockImport(scope: Scope, rows: readonly StockRow[]): Promise<StockImportOutcome> {
  return compare(rows, await existingItems(scope, databasePool))
}

/** Thêm mọi hàng còn thiếu trong một transaction. So lại với kho SAU khi khoá quán, nên hai lần nạp cùng lúc không tạo trùng. */
export async function importStockItems(actor: AuthenticatedActor, rows: readonly StockRow[]): Promise<StockImportOutcome> {
  const connection = await databasePool.getConnection()
  try {
    await connection.beginTransaction()
    await connection.execute('SELECT 1 FROM venues WHERE organization_id = ? AND id = ? FOR UPDATE', [actor.organizationId, actor.venueId])
    const outcome = compare(rows, await existingItems(actor, connection))
    // Cùng hàm với nút "Thêm mặt hàng" trên app: mỗi hàng tăng `change_seq` và để lại một dòng nhật ký.
    for (const { item } of outcome.created) await createStockItem(actor, item, connection)
    await connection.commit()
    return outcome
  } catch (error) {
    await connection.rollback()
    throw error
  } finally {
    connection.release()
  }
}

/** Người đứng tên lần nạp. Phải có quyền thêm hàng ở đúng quán đó, để lệnh này không thành đường vòng qua phân quyền. */
async function findImporter(venue: MenuImportVenue, username: string): Promise<AuthenticatedActor & { displayName: string; mayDeclareVat: boolean }> {
  const [rows] = await databasePool.execute<(RowDataPacket & { user_id: string; membership_id: string; display_name: string })[]>(
    `SELECT u.id AS user_id, m.id AS membership_id, u.display_name
       FROM users AS u JOIN memberships AS m ON m.user_id = u.id AND m.organization_id = ?
      WHERE u.username = ? AND u.status = 'ACTIVE'`, [venue.organizationId, username])
  if (rows[0]) {
    const actor = {
      userId: Number(rows[0].user_id), membershipId: Number(rows[0].membership_id),
      organizationId: venue.organizationId, venueId: venue.venueId,
    }
    for (const portal of ['warehouse', 'admin'] as const) {
      if (await hasPermission({ ...actor, portal }, 'stock.item.manage')) {
        return {
          ...actor, portal, displayName: rows[0].display_name,
          mayDeclareVat: await hasPermission({ ...actor, portal }, 'stock.vat.manage'),
        }
      }
    }
  }
  throw new Error(`Tài khoản “${username}” không có quyền thêm mặt hàng vào kho của ${venue.name} (${venue.code}).`)
}

function argumentsFrom(argv: string[]) {
  let values
  try {
    values = parseArgs({
      args: argv[0] === '--' ? argv.slice(1) : argv,
      options: {
        file: { type: 'string' }, venue: { type: 'string' }, by: { type: 'string' },
        apply: { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false },
      },
    }).values
  } catch (error) {
    throw new Error(`Tham số không đúng: ${(error as Error).message}`, { cause: error })
  }
  const { file, venue, by, apply } = values
  if (!file) throw new Error('Thiếu --file="<đường dẫn file xlsx>".')
  if (!venue) throw new Error('Thiếu --venue=<mã quán>, ví dụ --venue=MID9.')
  if (apply && values['dry-run']) throw new Error('Chỉ dùng một trong hai: --apply hoặc --dry-run.')
  if (apply && !by) throw new Error('--apply cần --by=<tên đăng nhập> của người chịu trách nhiệm lần nạp này.')
  return { file: path.resolve(file), venue, by, apply }
}

/** Trả mã thoát: 0 là chạy được, 1 là file có lỗi và không ghi gì. */
export async function runStockImport(argv: string[], print: (line: string) => void): Promise<0 | 1> {
  const args = argumentsFrom(argv)
  const venue = await findImportVenue({ code: args.venue })
  print(`Quán: ${venue.name} (${venue.code}) · Database: ${env.database.name}`)
  print(`File: ${args.file}`)
  const importer = args.by ? await findImporter(venue, args.by) : null
  if (importer) print(`Người nạp: ${importer.displayName} (${args.by})`)

  const { rows, errors } = await readStockWorkbook(args.file)
  if (errors.length) {
    print(`\nCó ${errors.length} lỗi, KHÔNG ghi gì:`)
    for (const error of errors) print(`  ${error.rowNumber === null ? '' : `Dòng ${error.rowNumber} – `}${error.message}`)
    return 1
  }

  if (importer && !importer.mayDeclareVat && rows.some(({ item }) => typeof item.vatRateBasisPoints === 'number')) {
    print(`\nFile có cột VAT nhưng “${args.by}” không có quyền khai mức VAT, KHÔNG ghi gì. Dùng tài khoản Admin, hoặc để trống cột VAT.`)
    return 1
  }

  const outcome = args.apply && importer ? await importStockItems(importer, rows) : await previewStockImport(venue, rows)
  if (outcome.created.length) {
    print(`\n${args.apply ? 'Hàng vừa thêm' : 'Hàng sẽ thêm'}: ${outcome.created.length}`)
    for (const { rowNumber, item } of outcome.created) {
      print(`  Dòng ${rowNumber} – ${item.code} · ${item.name} · ${item.unitName} ${shown('unitContent', item.unitContent)} ${shown('baseUnit', item.baseUnit)}`)
    }
  }
  print(`\nGiống hệt, bỏ qua: ${outcome.unchanged.length}`)
  if (outcome.different.length) {
    print(`\nĐã có trong kho nhưng khác file, GIỮ NGUYÊN trong kho: ${outcome.different.length}`)
    for (const { row, changes } of outcome.different) {
      print(`  Dòng ${row.rowNumber} – ${row.item.code} · ${row.item.name}`)
      for (const change of changes) print(`    ${change}`)
    }
    print('  Muốn đổi thì sửa mặt hàng đó trên app.')
  }
  if (outcome.notes.length) {
    print('\nCần xem lại:')
    for (const note of outcome.notes) print(`  Dòng ${note.rowNumber} – ${note.message}`)
  }
  print(args.apply
    ? `\nĐã thêm ${outcome.created.length} mặt hàng vào kho ${venue.name} (${venue.code}).`
    : '\nChạy thử, CHƯA GHI gì. Ghi thật: thêm --apply --by=<tên đăng nhập>.')
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await runStockImport(process.argv.slice(2), (line) => { console.log(line) })
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  } finally {
    await databasePool.end()
  }
}
