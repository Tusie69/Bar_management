/** Mã 406 — tải file chi tiết để có món của từng bill iPOS. Phải nhập D07 của các bill đó trước. */
import { createHash } from 'node:crypto'

import type { PoolConnection, RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import { applicationNow } from '../../time/application-clock.js'
import { logPaymentAction } from '../bills/payment-log.js'
import type { VenueScope } from '../venues/venue-config.js'
import { nightOf } from './d07.js'
import { parseDetail, type DetailBill } from './detail-file.js'
import { exclusively, requireIposConfig } from './ipos-import.repository.js'
import { billMissing, saveLines, type BillLines } from './item-lines.js'

export interface DetailPreview {
  sha256: string
  period: { from: string; to: string }
  bills: number
  lines: number
  totalVnd: number
  /** Đêm chưa kết thúc nên bị bỏ khỏi lần nhập. */
  skippedNight: string | null
}

type Executor = PoolConnection | typeof databasePool

const SHORT_LENGTH = 5
const keyOf = (shortCode: string, night: string, totalVnd: number) => `${shortCode}|${night}|${totalVnd}`

/** Tìm mã đầy đủ bằng 5 ký tự cuối, đêm và tổng tiền. Không chắc chắn một bill nào thì từ chối cả file. */
export async function resolveCodes(scope: VenueScope, bills: readonly DetailBill[], executor: Executor = databasePool): Promise<BillLines[]> {
  const nights = [...new Set(bills.map((bill) => nightOf(bill.closedAt)))]
  const [rows] = await executor.query<(RowDataPacket & { code: string; night: Date; total_vnd: string })[]>(
    'SELECT code, night, total_vnd FROM ipos_bills WHERE organization_id = ? AND venue_id = ? AND night IN (?) AND removed_at IS NULL',
    [scope.organizationId, scope.venueId, nights])
  const known = new Map<string, string[]>()
  for (const row of rows) {
    const key = keyOf(row.code.slice(-SHORT_LENGTH), row.night.toISOString().slice(0, 10), Number(row.total_vnd))
    known.set(key, [...(known.get(key) ?? []), row.code])
  }
  const used = new Set<string>()
  return bills.map(({ shortCode, closedAt, ...bill }) => {
    const [code, other] = known.get(keyOf(shortCode, nightOf(closedAt), bill.totalVnd)) ?? []
    if (code === undefined) throw billMissing(`#${shortCode}`)
    if (other !== undefined || used.has(code)) {
      throw new AppError(422, 'IPOS_BILL_AMBIGUOUS', `Có hai bill #${shortCode} cùng đêm, cùng tổng tiền nên không biết món thuộc bill nào.`)
    }
    used.add(code)
    return { code, ...bill }
  })
}

async function read(actor: AuthenticatedActor, bytes: Buffer, executor: Executor): Promise<{ preview: DetailPreview; bills: BillLines[] }> {
  const { storeId } = await requireIposConfig(actor, executor)
  const all = parseDetail(bytes, storeId)
  const currentNight = nightOf(applicationNow())
  const ended = all.filter((bill) => nightOf(bill.closedAt) < currentNight)
  if (!ended.length) throw new AppError(422, 'IPOS_NIGHT_NOT_ENDED', 'Đêm trong file chưa kết thúc. Hãy xuất lại sau 15:00 ngày hôm sau.')
  const bills = await resolveCodes(actor, ended, executor)
  const nights = ended.map((bill) => nightOf(bill.closedAt)).sort()
  return {
    bills,
    preview: {
      sha256: createHash('sha256').update(bytes).digest('hex'), period: { from: nights[0]!, to: nights.at(-1)! },
      bills: bills.length, lines: bills.reduce((sum, bill) => sum + bill.lines.length, 0),
      totalVnd: bills.reduce((sum, bill) => sum + bill.totalVnd, 0), skippedNight: ended.length < all.length ? currentNight : null,
    },
  }
}

export async function previewDetail(actor: AuthenticatedActor, bytes: Buffer): Promise<DetailPreview> {
  return (await read(actor, bytes, databasePool)).preview
}

export async function importDetail(actor: AuthenticatedActor, bytes: Buffer, expectedSha256: string): Promise<{ preview: DetailPreview }> {
  return exclusively(actor, async (connection) => {
    const { preview, bills } = await read(actor, bytes, connection)
    if (preview.sha256 !== expectedSha256) throw new AppError(409, 'IPOS_FILE_CHANGED', 'File đã khác với lúc xem trước. Hãy chọn lại file.')
    await saveLines(connection, actor, bills)
    await logPaymentAction(connection, actor, {
      action: 'IPOS_LINES_IMPORTED', entityType: 'venue', entityId: actor.venueId,
      changes: { ...preview.period, bills: preview.bills, lines: preview.lines },
    })
    return { preview }
  })
}
