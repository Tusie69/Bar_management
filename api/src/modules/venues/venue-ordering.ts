/**
 * Việc 207 — màn gọi món theo quán: nhóm mở sẵn và bộ ghi chú nhanh (`venue_settings`, khoá `ordering`).
 *
 * `null` ở mục nào thì web giữ cách mặc định của mục đó (Signature; bộ ghi chú có sẵn). Nhóm lưu theo `code` vì nhập
 * lại menu có thể đổi tên nhóm nhưng không đổi mã.
 */
import { isDeepStrictEqual } from 'node:util'

import type { RowDataPacket } from 'mysql2/promise'

import type { AuthenticatedActor } from '../../auth/authenticated-actor.js'
import { databasePool } from '../../database/pool.js'
import { AppError } from '../../errors/app-error.js'
import {
  changeVenueConfig, configBody, readConfigObject, saveConfigObject, type ConfigChange, type QueryExecutor, type VenueScope,
} from './venue-config.js'

export interface QuickNotes {
  BAR: string[]
  KITCHEN: string[]
}

export interface VenueOrdering {
  defaultCategoryCode: string | null
  quickNotes: QuickNotes | null
}

export interface OrderingCategory {
  code: string
  name: string
}

const ORDERING_KEY = 'ordering'
/** Hai giới hạn này khớp `web/src/features/admin/pages/venue-sections-model.ts`. */
const NOTES_MAX = 12
const NOTE_LENGTH_MAX = 30

export async function readVenueOrdering(scope: VenueScope, executor: QueryExecutor = databasePool): Promise<VenueOrdering> {
  const stored = await readConfigObject(scope, ORDERING_KEY, executor) as Partial<VenueOrdering>
  return { defaultCategoryCode: stored.defaultCategoryCode ?? null, quickNotes: stored.quickNotes ?? null }
}

/** Nhóm món đang bật của quán, cho ô chọn trên trang Admin. */
export async function listOrderingCategories(
  scope: VenueScope, executor: QueryExecutor = databasePool,
): Promise<OrderingCategory[]> {
  const [rows] = await executor.execute<(RowDataPacket & OrderingCategory)[]>(
    'SELECT code, name FROM menu_categories WHERE venue_id = ? AND is_active = 1 ORDER BY display_order, id',
    [scope.venueId],
  )
  return rows.map(({ code, name }) => ({ code, name }))
}

/** Thân của `PUT /settings/ordering`. */
export function parseOrderingUpdate(value: unknown): VenueOrdering {
  const fail = () => new AppError(
    400, 'INVALID_ORDERING',
    `Mỗi quầy tối đa ${NOTES_MAX} ghi chú khác nhau, mỗi ghi chú 1–${NOTE_LENGTH_MAX} ký tự và không có dấu "·".`,
  )
  const body = configBody(value, ['defaultCategoryCode', 'quickNotes'], fail)
  const { defaultCategoryCode } = body
  if (defaultCategoryCode !== null && typeof defaultCategoryCode !== 'string') throw fail()
  if (body.quickNotes === null) return { defaultCategoryCode, quickNotes: null }
  const stations = configBody(body.quickNotes, ['BAR', 'KITCHEN'], fail)
  const notes = (station: unknown): string[] => {
    if (!Array.isArray(station) || station.length > NOTES_MAX) throw fail()
    const texts = station.map((note: unknown) => {
      const text = typeof note === 'string' ? note.trim() : ''
      // "·" là dấu web dùng để nối các ghi chú trong một dòng món.
      if (!text || text.length > NOTE_LENGTH_MAX || text.includes('·')) throw fail()
      return text
    })
    if (new Set(texts.map((text) => text.toLowerCase())).size !== texts.length) throw fail()
    return texts
  }
  return { defaultCategoryCode, quickNotes: { BAR: notes(stations.BAR), KITCHEN: notes(stations.KITCHEN) } }
}

function describeNotes(notes: QuickNotes | null): string {
  if (!notes) return 'Mặc định'
  return `Bar: ${notes.BAR.join(', ') || 'không có'}; Bếp: ${notes.KITCHEN.join(', ') || 'không có'}`
}

export async function updateVenueOrdering(actor: AuthenticatedActor, input: VenueOrdering): Promise<void> {
  await changeVenueConfig(actor, async (connection) => {
    const before = await readVenueOrdering(actor, connection)
    const changes: ConfigChange[] = []
    if (before.defaultCategoryCode !== input.defaultCategoryCode) {
      // Chỉ kiểm khi đổi: nhóm đang chọn bị tắt sau đó thì vẫn sửa được ghi chú.
      const known = input.defaultCategoryCode === null
        || (await listOrderingCategories(actor, connection)).some((category) => category.code === input.defaultCategoryCode)
      if (!known) throw new AppError(400, 'MENU_CATEGORY_NOT_FOUND', 'Nhóm món này không có hoặc đang tắt ở quán.')
      changes.push({
        type: 'ordering', key: 'defaultCategoryCode', before: before.defaultCategoryCode, value: input.defaultCategoryCode,
        setting: `Nhóm mở sẵn: ${before.defaultCategoryCode ?? 'Mặc định'} → ${input.defaultCategoryCode ?? 'Mặc định'}`,
      })
    }
    if (!isDeepStrictEqual(before.quickNotes, input.quickNotes)) {
      changes.push({
        type: 'ordering', key: 'quickNotes', before: before.quickNotes, value: input.quickNotes,
        setting: `Ghi chú nhanh: ${describeNotes(before.quickNotes)} → ${describeNotes(input.quickNotes)}`,
      })
    }
    if (changes.length) await saveConfigObject(actor, ORDERING_KEY, input, connection)
    return changes
  })
}
