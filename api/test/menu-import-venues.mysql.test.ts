/**
 * Mã 204: nạp thực đơn cho một quán không được chạm món của hai quán kia. Dữ liệu giả, MySQL thật.
 */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { databasePool } from '../src/database/pool.js'
import { buildMenuImportPlan, type MenuWorkbookRow } from '../src/modules/menu/import-mapping.js'
import { applyMenuImportPlan, findImportVenue } from '../src/modules/menu/menu-import.repository.js'
import { actor, clearFixture, initializeFixture, otherOrganizationId, otherVenueId, resetFixture } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

const effectiveFrom = new Date('2030-01-01T00:00:00.000Z')
// Ba quán của fixture: HOME đóng vai 21GAM, OTHER vai Blank, FOREIGN (tổ chức khác) vai MID9.
const scopes = {
  gam: { organizationId: actor.organizationId, venueId: actor.venueId },
  blank: { organizationId: actor.organizationId, venueId: otherVenueId },
  mid9: { organizationId: otherOrganizationId, venueId: otherOrganizationId },
}

function row(overrides: Partial<MenuWorkbookRow> = {}): MenuWorkbookRow {
  return {
    rowNumber: 6, sequence: 1, group: 'Cocktail', category: 'Classic', name: 'GIN TONIC', description: null,
    glassShotPriceThousands: 150, bottlePriceThousands: null, sellingUnit: 'ly', note: null,
    preparationPlace: 'Bartender', ...overrides,
  }
}

/** Mọi cột của danh mục một quán, kể cả version và updated_at. */
async function catalogOf(venueId: number) {
  const tables = ['menu_categories', 'menu_items', 'menu_item_variants', 'menu_variant_prices']
  const rows = await Promise.all(tables.map(async (table) =>
    (await databasePool.query<RowDataPacket[]>(`SELECT * FROM ${table} WHERE venue_id = ? ORDER BY id`, [venueId]))[0]))
  return { rows, seq: (await databasePool.query<RowDataPacket[]>('SELECT change_seq FROM venues WHERE id = ?', [venueId]))[0] }
}

mysqlDescribe('Nạp thực đơn theo quán', () => {
  beforeAll(initializeFixture)
  beforeEach(resetFixture)
  afterAll(async () => { await clearFixture(); await databasePool.end() })

  it('nạp MID9 không đổi món nào của 21GAM và Blank, kể cả món trùng tên', async () => {
    for (const scope of [scopes.gam, scopes.blank]) {
      await applyMenuImportPlan(scope, buildMenuImportPlan([row()]), { effectiveFrom })
    }
    const before = [await catalogOf(scopes.gam.venueId), await catalogOf(scopes.blank.venueId)]

    const mid9Rows = [
      row({ glassShotPriceThousands: 170, preparationPlace: 'Đầu bếp' }),
      row({ rowNumber: 7, sequence: 2, group: 'Đồ ăn', category: 'Snack', name: 'HẠT ĐIỀU', sellingUnit: 'phần' }),
    ]
    const outcome = await applyMenuImportPlan(scopes.mid9, buildMenuImportPlan(mid9Rows), { effectiveFrom })

    expect(outcome.tally.itemsCreated).toBe(2)
    expect([await catalogOf(scopes.gam.venueId), await catalogOf(scopes.blank.venueId)]).toEqual(before)
    const [stations] = await databasePool.execute<RowDataPacket[]>(
      'SELECT name, preparation_station FROM menu_items WHERE venue_id = ? ORDER BY display_order', [scopes.mid9.venueId])
    expect(stations).toEqual([
      { name: 'GIN TONIC', preparation_station: 'KITCHEN' }, { name: 'HẠT ĐIỀU', preparation_station: 'BAR' },
    ])
  })

  it('nạp lại lần hai không tạo trùng và không ghi gì', async () => {
    const plan = buildMenuImportPlan([row(), row({ rowNumber: 7, sequence: 2, name: 'SÚP', preparationPlace: 'Đầu bếp' })])
    await applyMenuImportPlan(scopes.mid9, plan, { effectiveFrom })
    const before = await catalogOf(scopes.mid9.venueId)
    const again = await applyMenuImportPlan(scopes.mid9, plan, { effectiveFrom: new Date('2030-02-01T00:00:00.000Z') })
    expect(again.tally).toMatchObject({ changed: false, itemsCreated: 0, itemsUnchanged: 2 })
    expect(await catalogOf(scopes.mid9.venueId)).toEqual(before)
  })

  it('đổi nơi làm món trong file thì món chuyển trạm, vẫn là một món', async () => {
    await applyMenuImportPlan(scopes.mid9, buildMenuImportPlan([row()]), { effectiveFrom })
    await applyMenuImportPlan(scopes.mid9, buildMenuImportPlan([row({ preparationPlace: 'Đầu bếp' })]), { effectiveFrom })
    const [items] = await databasePool.execute<RowDataPacket[]>(
      'SELECT preparation_station FROM menu_items WHERE venue_id = ?', [scopes.mid9.venueId])
    expect(items).toEqual([{ preparation_station: 'KITCHEN' }])
  })

  it('file còn dòng lỗi thì không ghi món nào', async () => {
    const plan = buildMenuImportPlan([row(), row({ rowNumber: 7, name: 'B', preparationPlace: null })])
    await expect(applyMenuImportPlan(scopes.mid9, plan, { effectiveFrom })).rejects.toThrow('không ghi dữ liệu')
    expect((await catalogOf(scopes.mid9.venueId)).rows[1]).toEqual([])
  })

  it('tìm quán đích theo mã, mã lạ thì liệt kê mã đang có', async () => {
    expect(await findImportVenue({ code: 'other' })).toEqual({ ...scopes.blank, code: 'OTHER', name: 'Other' })
    expect(await findImportVenue(scopes.mid9)).toMatchObject({ code: 'FOREIGN' })
    await expect(findImportVenue({ code: 'MID8' })).rejects.toThrow('HOME')
  })
})
