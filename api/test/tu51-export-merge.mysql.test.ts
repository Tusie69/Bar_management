/**
 * TU-51 §4.3 — dấu `+` trong text phải là trạng thái ghép bàn ĐANG hiệu lực, đọc từ database
 * thật chứ không suy diễn.
 *
 * Trước sửa, câu SQL của export không hề chọn `group_id`: nó nối mọi bàn của cùng một booking
 * bằng `+`. Hai bàn chỉ vì cùng một booking đã thành "A5+A6", và một cụm đã Tách bàn vẫn hiện
 * như đang ghép, vì không có gì phân biệt trạng thái hiện tại với lịch sử.
 *
 * `table_group_members` là bảng append-only (migration 0017): tách bàn chỉ đặt `left_at`, không
 * xoá dòng. Vì vậy file này kiểm đúng điểm khó nhất — sau khi tách, dòng lịch sử vẫn còn trong
 * database nhưng text không còn dấu `+`.
 *
 * Nguồn sự thật là cụm LAYOUT của migration 0017 — theo quyết định C1 (anh Luân, họp
 * 08/11/2026) một cụm bàn ghép là thực thể LAYOUT, và đó cũng là cụm mà nút "Ghép bàn" tạo ra
 * và sơ đồ bàn của Lễ tân vẽ.
 *
 * Fix 13/12/2026 (Bar 15+16): cụm CLAIM đang mở CŨNG sinh dấu `+`. Kéo bàn trống thả lên bàn có
 * khách (`mergeBookingTables` / `combineTables`) tạo cụm CLAIM, và sơ đồ vẽ nó thành khung ghép
 * có mã cụm — luật cũ "CLAIM không sinh +" làm sơ đồ thấy 15+16 còn text in hai dòng rời. Theo
 * feedback 04/12/2026 "text phải ra đúng như sơ đồ", text giờ ghép theo mọi cụm sơ đồ đang vẽ.
 */
import type { RowDataPacket } from 'mysql2/promise'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import type { AuthenticatedActor } from '../src/auth/authenticated-actor.js'
import { databasePool } from '../src/database/pool.js'
import {
  checkInBooking,
  closeBooking,
  createAndAssignBooking,
  createWalkIn,
  mergeBookingTables,
} from '../src/modules/bookings/booking.repository.js'
import { formatDailyBookingText, getDailyBookingTextInput } from '../src/modules/bookings/booking-export.js'
import { createLayoutGroup, dissolveLayoutGroup } from '../src/modules/tables/table-layout-group.repository.js'
import { splitTableGroup } from '../src/modules/tables/table-split.repository.js'
import { actor, businessDate, clearFixture, initializeFixture, resetFixture, tableId } from './support/integration-fixture.js'

const mysqlDescribe = process.env.RUN_MYSQL_INTEGRATION === '1' && /_test$/.test(process.env.DB_NAME ?? '')
  ? describe
  : describe.skip

/** A1 comes from the fixture; B3/B4/B5 are added here, in the same zone as A1. */
const b3 = 9850
const b4 = 9851
const b5 = 9852
const now = new Date(`${businessDate}T19:00:00+07:00`)
const deviceActor: AuthenticatedActor = { ...actor, authSessionId: 25_101 }

async function addTables(): Promise<void> {
  await databasePool.execute(
    `INSERT INTO dining_tables
      (id, organization_id, venue_id, zone_id, code, display_name, kind, capacity, pos_x, pos_y)
     VALUES (?, ?, ?, ?, 'B3', 'B3', 'TABLE', 4, 10, 20),
            (?, ?, ?, ?, 'B4', 'B4', 'TABLE', 4, 20, 20),
            (?, ?, ?, ?, 'B5', 'B5', 'TABLE', 4, 30, 20)`,
    [
      b3, actor.organizationId, actor.venueId, tableId,
      b4, actor.organizationId, actor.venueId, tableId,
      b5, actor.organizationId, actor.venueId, tableId,
    ],
  )
}

async function exportText(): Promise<string> {
  return formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))
}

/** Nhãn bàn của những dòng có dữ liệu booking, theo đúng thứ tự trong text. */
function tableLabels(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => /^-\S.*: \S/.test(line))
    .map((line) => line.slice(1, line.indexOf(':')).replace(' (sofa)', ''))
}

async function bookingOn(tableIds: number[], guestName: string, partySize = 4) {
  return createAndAssignBooking(
    deviceActor,
    {
      guestName,
      partySize,
      expectedAt: `${businessDate}T21:00:00+07:00`,
      businessDate,
      sourceCode: 'HOTLINE',
      tableIds,
    },
    now,
  )
}

/** Dòng thành viên cụm, kể cả dòng đã hết hiệu lực — để chứng minh lịch sử vẫn còn. */
async function memberRows(groupId: number): Promise<Array<{ tableId: number; left: boolean }>> {
  const [rows] = await databasePool.execute<(RowDataPacket & { table_id: number; left_at: Date | null })[]>(
    'SELECT table_id, left_at FROM table_group_members WHERE group_id = ? ORDER BY table_id',
    [groupId],
  )
  return rows.map((row) => ({ tableId: Number(row.table_id), left: row.left_at !== null }))
}

mysqlDescribe('TU-51 trạng thái ghép bàn trong text xuất', () => {
  beforeAll(initializeFixture)
  beforeEach(async () => {
    await resetFixture()
    await addTables()
  })
  afterAll(clearFixture)

  it('hai bàn cùng một booking: sơ đồ vẽ khung cụm CLAIM, text in một dòng B3+B4', async () => {
    await bookingOn([b3, b4], 'Khach hai ban')

    expect(tableLabels(await exportText())).toEqual(['B3+B4'])
  })

  it('cụm LAYOUT đang hoạt động: một dòng B3+B4', async () => {
    await createLayoutGroup(deviceActor, { tableIds: [b3, b4], businessDate })
    await bookingOn([b3, b4], 'Khach cum layout')

    expect(tableLabels(await exportText())).toEqual(['B3+B4'])
  })

  it('cụm LAYOUT đã tách: hai dòng riêng, dù lịch sử thành viên vẫn còn trong database', async () => {
    const created = await createLayoutGroup(deviceActor, { tableIds: [b3, b4], businessDate })
    const held = await bookingOn([b3, b4], 'Khach tren cum')
    expect(tableLabels(await exportText())).toEqual(['B3+B4'])

    // Tách bàn chỉ được khi cụm không còn giữ cho ai: đúng luật nghiệp vụ hiện tại.
    await closeBooking(deviceActor, held.id, held.version, 'CANCELLED')
    await dissolveLayoutGroup(deviceActor, {
      groupId: created.group.groupId, version: created.group.version, businessDate,
    })
    await bookingOn([b3], 'Khach sau khi tach')

    // Lịch sử còn nguyên: hai dòng thành viên vẫn ở đó, chỉ là đã hết hiệu lực.
    expect(await memberRows(created.group.groupId))
      .toEqual([{ tableId: b3, left: true }, { tableId: b4, left: true }])
    const text = await exportText()
    expect(tableLabels(text)).toEqual(['B3'])
    expect(text).not.toContain('B3+B4')
  })

  it('nhiều cụm LAYOUT độc lập không bị trộn vào nhau', async () => {
    await createLayoutGroup(deviceActor, { tableIds: [b3, b4], businessDate })
    await bookingOn([b3, b4], 'Khach cum mot')
    await bookingOn([tableId], 'Khach ban don')

    expect(tableLabels(await exportText())).toEqual(['A1', 'B3+B4'])
  })

  it('cụm LAYOUT ba bàn in thành một dòng duy nhất', async () => {
    await createLayoutGroup(deviceActor, { tableIds: [b3, b4, b5], businessDate })
    await bookingOn([b3, b4, b5], 'Khach cum ba ban', 10)

    const text = await exportText()
    expect(tableLabels(text)).toEqual(['B3+B4+B5'])
    // a Hưng 08/12/2026: bàn đặt theo tốp — cụm ba bàn của một booking vẫn là một bàn Đã đặt.
    expect(text).toContain('Tổng bàn Đã đặt: 1')
  })

  /**
   * Feedback 04/12/2026 (a Hưng), triệu chứng 1: "nhóm bàn ở khu B và khu C sau khi đặt bàn
   * và chuyển sang đang sử dụng thì không hiển thị trên form".
   *
   * Dòng bàn giờ sinh từ sơ đồ nên trạng thái booking không thể làm mất dòng nữa — nhưng đây
   * đúng là chỗ đã hỏng một lần, nên khoá lại trên database thật.
   */
  it('cụm ghép vẫn in nguyên khi khách đã check-in và bàn chuyển sang đang sử dụng', async () => {
    await createLayoutGroup(deviceActor, { tableIds: [b3, b4], businessDate })
    const held = await bookingOn([b3, b4], 'Khach vao ban')

    expect(tableLabels(await exportText())).toEqual(['B3+B4'])

    const checkedIn = await checkInBooking(deviceActor, held.id, held.version, now)
    expect(checkedIn.status).toBe('CHECKED_IN')

    const text = await exportText()
    expect(tableLabels(text)).toEqual(['B3+B4'])
    expect(text).toContain('Khach vao ban')
    expect(text).toContain('✅')
  })

  /**
   * Feedback 04/12/2026: "ngày chưa có booking nào thì form vẫn phải thể hiện quan hệ ghép bàn".
   */
  it('ngày chưa có booking nào vẫn in quan hệ ghép của sơ đồ', async () => {
    await createLayoutGroup(deviceActor, { tableIds: [b3, b4], businessDate })

    const text = await exportText()
    expect(text).toContain('-B3+B4:')
    expect(text).not.toContain('-B3:')
    expect(text).not.toContain('-B4:')
    // Không có khách thì không có dòng nào mang dữ liệu, nhưng sơ đồ vẫn hiện nguyên.
    expect(tableLabels(text)).toEqual([])
  })

  /** Feedback 04/12/2026: khách walk-in đang ngồi mà không có booking vẫn phải có dòng. */
  it('khách walk-in không có booking vẫn có dòng, và được tính vào Tổng bàn/ Tổng khách', async () => {
    await createLayoutGroup(deviceActor, { tableIds: [b3, b4], businessDate })
    await createWalkIn(deviceActor, {
      guestName: 'Khach vang lai',
      partySize: 5,
      businessDate,
      tableIds: [b3],
    })

    const text = await exportText()
    expect(tableLabels(text)).toEqual(['B3+B4'])
    expect(text).toContain('Khach vang lai 5p')
    expect(text).toContain('(walk-in)')
    // Yêu cầu 17/12/2026: Tổng bàn/ Tổng khách gộp booking và Walk-in toàn ca — một tốp Walk-in 5 khách.
    expect(text).toContain('Tổng bàn/ Tổng khách: 1/5')
  })

  it('kéo bàn trống thả lên khách (cụm CLAIM) in một dòng như sơ đồ; tách ra thì về dòng riêng', async () => {
    // Đúng thao tác làm lỗi Bar 15+16 ngày 13/12/2026: `POST /bookings/:id/merge` tạo cụm CLAIM.
    const created = await bookingOn([b3], 'Khach ghep booking')
    const merged = await mergeBookingTables(deviceActor, created.id, created.version, [b3, b4])

    expect(tableLabels(await exportText())).toEqual(['B3+B4'])

    await splitTableGroup(deviceActor, { groupId: merged.group.id, keepTableIds: [b3] })

    expect(tableLabels(await exportText())).toEqual(['B3'])
  })

  it('ghép bàn trên sơ đồ rồi gán booking: text khớp đúng cụm mà sơ đồ đang vẽ', async () => {
    const cluster = await createLayoutGroup(deviceActor, { tableIds: [b3, b4], businessDate })
    await bookingOn([b3, b4], 'Khach khop so do')

    const [rows] = await databasePool.execute<(RowDataPacket & { total: number })[]>(
      `SELECT COUNT(*) AS total FROM table_group_members
       WHERE group_id = ? AND left_at IS NULL`,
      [cluster.group.groupId],
    )
    expect(Number(rows[0]!.total)).toBe(2)
    expect(tableLabels(await exportText())).toEqual(['B3+B4'])
  })

  it('13/12/2026: người có quyền xem số gốc thấy đủ SĐT sau giờ tới, có ghi nhật ký', async () => {
    const created = await createAndAssignBooking(deviceActor, {
      guestName: 'Khach co so', partySize: 2, phoneNumber: '0901234567',
      expectedAt: `${businessDate}T21:00:00+07:00`, businessDate, sourceCode: 'HOTLINE', tableIds: [b5],
    }, now)

    const masked = formatDailyBookingText(await getDailyBookingTextInput(actor, businessDate))
    expect(masked).not.toContain('0901234567')

    const full = formatDailyBookingText(await getDailyBookingTextInput(deviceActor, businessDate, { includePhone: true }))
    expect(full).toContain('-B5: Khach co so 2p 21h00 0901234567 (hotline)')
    const [audit] = await databasePool.execute<RowDataPacket[]>(
      `SELECT entity_id, CAST(changes AS CHAR) AS changes FROM operation_log
       WHERE action = 'CUSTOMER_PHONE_EXPORT' AND entity_type = 'reservation'`,
    )
    expect(audit.map((row) => Number(row.entity_id))).toEqual([created.id])
    expect(String(audit[0]!.changes)).not.toContain('090123')
  })
})
