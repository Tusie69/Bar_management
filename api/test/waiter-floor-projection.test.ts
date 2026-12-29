/**
 * Module Phục vụ 1 — phép chiếu sơ đồ bàn cho WAITER không chở dữ liệu khách.
 *
 * Test này KHÔNG cần MySQL vì nó kiểm đúng chỗ quyết định: hàm thuần biến
 * projection đầy đủ của Lễ tân thành payload của Phục vụ. Phần "ai được gọi
 * endpoint nào" là chuyện của RBAC và được kiểm qua HTTP + database thật ở
 * waiter-module1.mysql.test.ts.
 */
import { describe, expect, it } from 'vitest'

import type {
  FloorClaimProjection,
  FloorProjection,
  FloorTableProjection,
} from '../src/modules/tables/floor-projection.repository.js'
import {
  WAITER_FORBIDDEN_KEYS,
  toWaiterFloorProjection,
  waiterVisitIds,
} from '../src/modules/tables/waiter-floor-projection.js'

const GUEST_NAME = 'Nguyễn Văn Khách'
const GUEST_PHONE_LAST3 = '789'

function claim(overrides: Partial<FloorClaimProjection> = {}): FloorClaimProjection {
  return {
    kind: 'VISIT',
    sessionNo: 1,
    reservationId: 4242,
    visitId: 9001,
    waitlistEntryId: null,
    holdId: null,
    guestName: GUEST_NAME,
    customerId: 7001,
    phoneLast3: GUEST_PHONE_LAST3,
    partySize: 4,
    guestMix: { local: 1, russian: 3, european: 0, asian: 0, foreignUnknown: 0 },
    turnNo: null,
    flags: ['BIRTHDAY', 'RETURNING'],
    honorific: 'MR',
    iconKeys: ['star'],
    groupId: null,
    groupDisplayCode: null,
    groupMemberTableIds: [],
    startsAt: '2026-11-20T13:05:00.000Z',
    deadlineAt: null,
    holdOverdue: false,
    paid: false,
    origin: 'RESERVATION',
    sourceCode: 'HOTLINE',
    version: 3,
    lateConfirmedAt: null,
    canCall: true,
    note: 'Gần sân khấu',
    referrers: [{ id: 1, kind: 'SHAREHOLDER', label: 'Mr Việt' }],
    ...overrides,
  }
}

function table(overrides: Partial<FloorTableProjection> = {}): FloorTableProjection {
  const tableClaim = overrides.claim === undefined ? claim() : overrides.claim
  return {
    id: 11,
    code: 'A1',
    displayName: 'A1',
    type: 'TABLE',
    capacity: 4,
    area: { code: 'A', name: 'Khu A', floor: 1 },
    position: { x: 10, y: 20 },
    state: 'IN_USE',
    isBackup: false,
    version: 2,
    staleFromPreviousDay: false,
    allocationBusinessDate: '2026-11-20',
    activeVisit: tableClaim !== null && tableClaim.kind === 'VISIT'
      ? {
          id: tableClaim.visitId!,
          version: tableClaim.version,
          tableCodes: ['A1'],
          displayName: GUEST_NAME,
          phoneLast3: GUEST_PHONE_LAST3,
          guestCount: tableClaim.partySize,
          startedAt: tableClaim.startsAt,
          origin: 'RESERVATION',
          paid: tableClaim.paid,
          note: null,
        }
      : null,
    tableId: 11,
    tableCode: 'A1',
    catalogStatus: 'ACTIVE',
    isSpare: false,
    displayState: 'IN_USE',
    arrivalPhase: null,
    arrivalTime: null,
    minutesLate: 0,
    claim: tableClaim,
    sessions: tableClaim === null
      ? []
      : [{
          sessionNo: tableClaim.sessionNo,
          kind: tableClaim.kind,
          displayState: 'IN_USE',
          arrivalPhase: null,
          guestName: tableClaim.guestName,
          partySize: tableClaim.partySize,
          guestMix: tableClaim.guestMix,
          arrivalTime: tableClaim.startsAt,
          reservationId: tableClaim.reservationId,
          visitId: tableClaim.visitId,
          holdId: tableClaim.holdId,
          version: tableClaim.version,
          minutesLate: 0,
          claim: tableClaim,
        }],
    groupId: null,
    groupDisplayCode: null,
    groupMemberTableIds: [],
    claimOwner: tableClaim === null ? null : 'TABLE',
    seatedTurnCount: 2,
    ...overrides,
  }
}

function projection(overrides: Partial<FloorProjection> = {}): FloorProjection {
  return {
    businessDate: '2026-11-20',
    serverNow: '2026-11-20T14:00:00.000Z',
    changeSeq: '5120',
    tables: [table()],
    groups: [],
    social: null,
    ...overrides,
  }
}

/** Mọi khoá xuất hiện ở bất kỳ độ sâu nào trong payload. */
function allKeys(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) allKeys(item, found)
    return found
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      found.add(key)
      allKeys(nested, found)
    }
  }
  return found
}

/** Mọi giá trị chuỗi trong payload, để so khớp chính xác thay vì substring. */
function allStrings(value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') found.push(value)
  else if (Array.isArray(value)) for (const item of value) allStrings(item, found)
  else if (value !== null && typeof value === 'object') {
    for (const nested of Object.values(value)) allStrings(nested, found)
  }
  return found
}

describe('toWaiterFloorProjection — dữ liệu khách không rời máy chủ', () => {
  it('chỉ giữ nhóm của khách đang ngồi và cụm mặt bằng', () => {
    const groups = [7, 8, 9].map((id) => ({
      id, symbolNo: id, displayCode: 'G0' + id, tableIds: [11, 12], origin: id === 9 ? 'LAYOUT' as const : 'CLAIM' as const,
    }))
    const result = toWaiterFloorProjection(projection({ groups, tables: [
      table({ claim: claim({ groupId: 7 }) }),
      table({ tableId: 12, displayState: 'BOOKED', groupId: 8, claim: claim({ groupId: 8 }) }),
    ] }))
    expect(result.groups.map((g) => g.id)).toEqual([7, 9])
    expect(result.tables[1]!.groupId).toBeNull()
  })

  it('không có khoá nào thuộc danh sách cấm, ở bất kỳ độ sâu nào', () => {
    const keys = allKeys(toWaiterFloorProjection(projection({
      tables: [table(), table({ tableId: 12, tableCode: 'A2', claim: claim({ visitId: 9002 }) })],
      groups: [{
        id: 7,
        symbolNo: 1,
        displayCode: 'G01',
        tableIds: [11, 12],
        origin: 'LAYOUT',
        version: 4,
        name: 'G01',
        zoneId: 1,
        totalSeats: 8,
        isOutOfService: false,
        displayState: 'IN_USE',
        claim: claim({ groupId: 7, groupDisplayCode: 'G01', groupMemberTableIds: [11, 12] }),
        businessDate: '2026-11-20',
        seatedTurnCount: 2,
      }],
    })))
    for (const forbidden of WAITER_FORBIDDEN_KEYS) {
      expect([...keys], `khoá bị cấm: ${forbidden}`).not.toContain(forbidden)
    }
  })

  it('29/12/2026: ghi chú của bàn đang ngồi được gửi, đã che SĐT; bàn chỉ mới đặt thì không', () => {
    const seated = toWaiterFloorProjection(projection({ tables: [table({ claim: claim({ note: 'Gọi 0900000123' }) })] }))
    expect(seated.tables[0]!.claim).toMatchObject({ note: 'Gọi •••• ••• 123' })
    const booked = toWaiterFloorProjection(projection({
      tables: [table({ displayState: 'BOOKED', claim: claim({ kind: 'RESERVATION', visitId: null }) })],
    }))
    expect(booked.tables[0]).toMatchObject({ displayState: 'EMPTY', claim: null })
    expect(JSON.stringify(booked)).not.toContain('Gần sân khấu')
    for (const key of ['guestName', 'phoneLast3', 'reservationId']) expect(WAITER_FORBIDDEN_KEYS).toContain(key)
  })

  it('nhóm Social giữ tên để Phục vụ nhận ra khách, bỏ ba số cuối và khách theo tệp', () => {
    const shared = {
      visitId: 9100, version: 2, socialNo: 1, label: 'Anh Nam', guestName: 'Anh Nam', partySize: 4,
      startedAt: '2026-11-20T16:10:00.000Z', payment: 'OPEN' as const,
    }
    const view = { tableId: 99, groupCount: 1, guestCount: 4 }
    const result = toWaiterFloorProjection(projection({
      social: {
        ...view,
        groups: [{
          ...shared, customerId: 7001, phoneLast3: GUEST_PHONE_LAST3,
          guestMix: { local: 4, russian: 0, european: 0, asian: 0, foreignUnknown: 0 },
        }],
      },
    }))
    expect(result.social).toEqual({ ...view, groups: [{ ...shared, billRequest: null }] })
    expect(toWaiterFloorProjection(projection()).social).toBeNull()
  })

  it('không có chuỗi nào chứa tên, ba số cuối, nguồn đặt hay cờ nhận dạng khách', () => {
    const result = toWaiterFloorProjection(projection())
    const serialized = JSON.stringify(result)
    expect(serialized).not.toContain(GUEST_NAME)
    expect(serialized).not.toContain('Nguyễn')
    expect(serialized).not.toContain('HOTLINE')
    expect(serialized).not.toContain('BIRTHDAY')
    expect(serialized).not.toContain('RETURNING')
    // Ba số cuối so khớp chính xác trên từng giá trị chuỗi: '789' có thể xuất
    // hiện hợp lệ bên trong một id hoặc một mốc thời gian.
    expect(allStrings(result)).not.toContain(GUEST_PHONE_LAST3)
  })

  it('giữ nguyên thông tin vận hành mà Phục vụ cần để làm việc', () => {
    const [seated] = toWaiterFloorProjection(projection()).tables
    expect(seated).toMatchObject({
      tableId: 11,
      tableCode: 'A1',
      displayState: 'IN_USE',
      catalogStatus: 'ACTIVE',
      seatedTurnCount: 2,
      claimOwner: 'TABLE',
    })
    expect(seated?.claim).toEqual({
      kind: 'VISIT',
      visitId: 9001,
      partySize: 4,
      startsAt: '2026-11-20T13:05:00.000Z',
      deadlineAt: null,
      holdOverdue: false,
      paid: false,
      note: 'Gần sân khấu',
      version: 3,
      groupId: null,
      groupDisplayCode: null,
      groupMemberTableIds: [],
      flags: [],
      origin: null,
      sourceCode: null,
      turnNo: null,
    })
  })

  it('bàn ghép: mọi ô bàn trỏ về MỘT visitId chung, không sinh Phiên riêng', () => {
    const shared = { groupId: 7, groupDisplayCode: 'G01', groupMemberTableIds: [11, 12] }
    const result = toWaiterFloorProjection(projection({
      tables: [
        table({
          claim: claim({ ...shared }),
          groupId: 7, groupDisplayCode: 'G01', groupMemberTableIds: [11, 12], claimOwner: 'GROUP',
        }),
        table({
          tableId: 12, tableCode: 'A2', claim: claim({ ...shared }),
          groupId: 7, groupDisplayCode: 'G01', groupMemberTableIds: [11, 12], claimOwner: 'GROUP',
        }),
      ],
    }))
    const visitIds = new Set(result.tables.map((entry) => entry.claim?.visitId))
    expect(visitIds).toEqual(new Set([9001]))
    for (const entry of result.tables) {
      expect(entry.claim?.groupMemberTableIds).toEqual([11, 12])
      expect(entry.claimOwner).toBe('GROUP')
    }
  })

  /**
   * v1.1: sơ đồ Phục vụ chỉ nói về khách ĐANG NGỒI.
   *
   * Một bàn đã đặt mà khách chưa tới phải ra khỏi payload hoàn toàn — không
   * `BOOKED`, không giờ hẹn, không claim đặt bàn — chứ không phải được frontend
   * lờ đi. Giữ lại trong payload nghĩa là "B2 có khách đặt lúc 22:00 cho 4
   * người" vẫn đọc được từ DevTools của bất kỳ máy Phục vụ nào, và đó đúng là
   * thứ biên bản 15/11 không cấp cho cấp thứ sáu.
   */
  it('bàn đã đặt chưa tới được chiếu thành bàn trống, dấu vết duy nhất là nextBookingAt', () => {
    const bookedAt = '2026-11-20T15:00:00.000Z'
    const result = toWaiterFloorProjection(projection({
      tables: [
        table({ tableId: 21, tableCode: 'B1', displayState: 'EMPTY', claim: null, activeVisit: null }),
        table({
          tableId: 22, tableCode: 'B2', displayState: 'BOOKED', arrivalPhase: 'SCHEDULED',
          arrivalTime: bookedAt, activeVisit: null,
          claim: claim({ kind: 'RESERVATION', visitId: null, paid: false, startsAt: bookedAt }),
        }),
      ],
    }))
    expect(result.tables[0]?.claim).toBeNull()
    expect(result.tables[1]?.claim).toBeNull()
    expect(result.tables[1]?.sessions).toEqual([])
    expect(result.tables[1]?.displayState).toBe('EMPTY')
    expect(result.tables[1]?.waiterPhase).toBeNull()
    expect(result.tables[1]?.arrivalTime).toBeNull()
    expect(result.tables[1]?.arrivalPhase).toBeNull()
    // Giờ đặt là ngoại lệ DUY NHẤT: bỏ trường này đi thì không còn dấu vết nào của booking.
    expect(result.tables[1]?.nextBookingAt).toBe(bookedAt)
    const withoutException = JSON.stringify(result, (key, value: unknown) => (key === 'nextBookingAt' ? undefined : value))
    expect(withoutException).not.toContain(bookedAt)
    expect(withoutException).not.toContain(GUEST_NAME)
    expect(JSON.stringify(result)).not.toContain(GUEST_NAME)
  })

  it('trạng thái lượt khách đi theo visitId, không theo ô bàn', () => {
    const shared = { groupId: 7, groupDisplayCode: 'G01', groupMemberTableIds: [11, 12] }
    const result = toWaiterFloorProjection(
      projection({
        tables: [
          table({ claim: claim({ ...shared }), ...shared, claimOwner: 'GROUP' }),
          table({ tableId: 12, tableCode: 'A2', claim: claim({ ...shared }), ...shared, claimOwner: 'GROUP' }),
        ],
      }),
      new Map([[9001, 'AWAITING_FOOD' as const]]),
    )
    expect(result.tables.map((entry) => entry.waiterPhase)).toEqual(['AWAITING_FOOD', 'AWAITING_FOOD'])
  })

  /**
   * Thiếu số liệu thì đoán về phía làm Phục vụ đi tới bàn, không đoán về phía
   * "bàn này ổn rồi".
   */
  it('Phiên không có trong bản đồ trạng thái được coi là vừa ngồi xuống', () => {
    const result = toWaiterFloorProjection(projection({ tables: [table({ claim: claim({}) })] }), new Map())
    expect(result.tables[0]?.waiterPhase).toBe('ARRIVED')
  })

  it('bàn ngừng phục vụ không mang trạng thái lượt khách nào', () => {
    const result = toWaiterFloorProjection(
      projection({
        tables: [table({ tableId: 31, tableCode: 'C1', displayState: 'OUT_OF_SERVICE', claim: null, activeVisit: null })],
      }),
    )
    expect(result.tables[0]?.displayState).toBe('OUT_OF_SERVICE')
    expect(result.tables[0]?.waiterPhase).toBeNull()
  })

  it('cờ đã thanh toán đi qua được, vì đó là thứ khoá gửi món mới', () => {
    const result = toWaiterFloorProjection(projection({
      tables: [table({ claim: claim({ paid: true }) })],
    }))
    expect(result.tables[0]?.claim?.paid).toBe(true)
  })

  it('không làm thay đổi projection gốc mà Lễ tân đang dùng', () => {
    const source = projection()
    const snapshot = JSON.stringify(source)
    toWaiterFloorProjection(source)
    expect(JSON.stringify(source)).toBe(snapshot)
    expect(source.tables[0]?.claim?.guestName).toBe(GUEST_NAME)
  })
})

/** Phiên của bàn, đúng hình dạng repository dựng: chỗ giữ mang giờ ở `claim.startsAt`. */
function session(sessionNo: 1 | 2 | 3, kind: FloorClaimProjection['kind'], startsAt: string) {
  const sessionClaim = claim({ kind, sessionNo, startsAt, visitId: kind === 'VISIT' ? 9000 + sessionNo : null })
  return {
    sessionNo,
    kind,
    displayState: kind === 'VISIT' ? ('IN_USE' as const) : ('BOOKED' as const),
    arrivalPhase: null,
    guestName: GUEST_NAME,
    customerId: 7001,
    partySize: 4,
    guestMix: sessionClaim.guestMix,
    arrivalTime: startsAt,
    reservationId: sessionClaim.reservationId,
    visitId: sessionClaim.visitId,
    holdId: null,
    version: 1,
    minutesLate: 0,
    claim: sessionClaim,
  }
}

function bookedTable(
  tableId: number,
  tableCode: string,
  sessions: ReturnType<typeof session>[],
  displayState: FloorTableProjection['displayState'] = 'BOOKED',
) {
  return table({ tableId, tableCode, displayState, claim: sessions[0]?.claim ?? null, activeVisit: null, sessions })
}

describe('toWaiterFloorProjection — báo tính tiền', () => {
  const request = { requestedAt: '2026-11-20T14:40:00.000Z', byName: 'Lan' }

  it('đi theo lượt khách: mọi ô của bàn ghép cùng mang, bàn khác và bàn trống là null', () => {
    const shared = claim({ visitId: 9001 })
    const view = toWaiterFloorProjection(
      projection({ tables: [
        table({ tableId: 1, tableCode: 'A1', claim: shared }),
        table({ tableId: 2, tableCode: 'A2', claim: shared }),
        table({ tableId: 3, tableCode: 'A3', claim: claim({ visitId: 9002 }) }),
        table({ tableId: 4, tableCode: 'A4', claim: null, displayState: 'EMPTY' }),
      ] }),
      new Map(),
      new Map([[9001, request]]),
    )
    expect(view.tables.map((entry) => entry.billRequest)).toEqual([request, request, null, null])
  })

  it('nhóm khách đứng mang báo của lượt mình, và cũng được hỏi số liệu', () => {
    const source = projection({
      social: {
        tableId: 99, groupCount: 1, guestCount: 4,
        groups: [{
          visitId: 9100, version: 2, socialNo: 1, label: 'Anh Nam', guestName: 'Anh Nam', customerId: null, partySize: 4, phoneLast3: null,
          startedAt: '2026-11-20T16:10:00.000Z', payment: 'OPEN',
          guestMix: { local: 4, russian: 0, european: 0, asian: 0, foreignUnknown: 0 },
        }],
      },
    })
    expect(waiterVisitIds(source)).toEqual([9001, 9100])
    const view = toWaiterFloorProjection(source, new Map(), new Map([[9100, request]]))
    expect(view.social!.groups[0]!.billRequest).toEqual(request)
    expect(view.tables[0]!.billRequest).toBeNull()
  })

  it('không truyền báo thì mọi bàn là null và payload vẫn sạch khoá cấm', () => {
    const plain = toWaiterFloorProjection(projection())
    expect(plain.tables[0]!.billRequest).toBeNull()
    const keys = allKeys(toWaiterFloorProjection(projection(), new Map(), new Map([[9001, request]])))
    for (const forbidden of WAITER_FORBIDDEN_KEYS) expect([...keys]).not.toContain(forbidden)
  })
})

describe('toWaiterFloorProjection — giờ đặt của bàn (nextBookingAt)', () => {
  const BOOKING = '2026-11-20T14:30:00.000Z'

  it('bàn đặt trước hiện như bàn trống nhưng mang đúng giờ hẹn', () => {
    const result = toWaiterFloorProjection(projection({
      tables: [bookedTable(21, 'B1', [session(1, 'RESERVATION', BOOKING)])],
    }))
    expect(result.tables[0]).toMatchObject({
      nextBookingAt: BOOKING,
      displayState: 'EMPTY',
      claim: null,
      sessions: [],
      arrivalTime: null,
    })
  })

  it('hai phiên 00:30 và 23:30 cùng ngày làm việc: lấy 23:30', () => {
    // 17:30Z = 00:30 giờ VN, 16:30Z = 23:30. Phiên muộn đứng đầu danh sách.
    const result = toWaiterFloorProjection(projection({
      tables: [bookedTable(21, 'B1', [
        session(1, 'RESERVATION', '2026-11-20T17:30:00.000Z'),
        session(2, 'RESERVATION', '2026-11-20T16:30:00.000Z'),
      ])],
    }))
    expect(result.tables[0]?.nextBookingAt).toBe('2026-11-20T16:30:00.000Z')
  })

  it('so theo thời điểm chứ không theo chữ khi hai chuỗi lệch múi giờ', () => {
    // 23:00-05:00 ngày 20 là 04:00Z ngày 21; 00:30+07:00 ngày 21 là 17:30Z ngày 20, tức sớm hơn
    // dù chuỗi của nó lớn hơn theo thứ tự chữ.
    const result = toWaiterFloorProjection(projection({
      tables: [bookedTable(21, 'B1', [
        session(1, 'RESERVATION', '2026-11-20T23:00:00-05:00'),
        session(2, 'RESERVATION', '2026-11-21T00:30:00+07:00'),
      ])],
    }))
    expect(result.tables[0]?.nextBookingAt).toBe('2026-11-21T00:30:00+07:00')
  })

  it('phiên LATE đã quá giờ hẹn mà khách chưa tới vẫn trả giờ hẹn', () => {
    const late = '2026-11-20T13:00:00.000Z'
    const result = toWaiterFloorProjection(projection({
      serverNow: '2026-11-20T14:00:00.000Z',
      tables: [bookedTable(21, 'B1', [session(1, 'RESERVATION', late)], 'LATE')],
    }))
    expect(result.tables[0]?.nextBookingAt).toBe(late)
    expect(result.tables[0]?.displayState).toBe('EMPTY')
  })

  it('bàn đang giữ cho Bàn chờ trả giờ bắt đầu của chỗ giữ', () => {
    const holdStart = '2026-11-20T14:45:00.000Z'
    const result = toWaiterFloorProjection(projection({
      tables: [bookedTable(21, 'B1', [session(1, 'WAITLIST_HOLD', holdStart)])],
    }))
    expect(result.tables[0]?.nextBookingAt).toBe(holdStart)
  })

  it('bàn có khách ngồi là null dù các phiên sau đã được đặt', () => {
    const result = toWaiterFloorProjection(projection({
      tables: [table({
        tableId: 21, tableCode: 'B1',
        sessions: [session(1, 'VISIT', '2026-11-20T13:05:00.000Z'), session(2, 'RESERVATION', BOOKING)],
      })],
    }))
    expect(result.tables[0]?.displayState).toBe('IN_USE')
    expect(result.tables[0]?.nextBookingAt).toBeNull()
  })

  it('bàn trống không lịch và bàn ngừng phục vụ là null', () => {
    const result = toWaiterFloorProjection(projection({
      tables: [
        table({ tableId: 21, tableCode: 'B1', displayState: 'EMPTY', claim: null, activeVisit: null, sessions: [] }),
        table({ tableId: 22, tableCode: 'B2', displayState: 'OUT_OF_SERVICE', claim: null, activeVisit: null, sessions: [] }),
      ],
    }))
    expect(result.tables.map((entry) => entry.nextBookingAt)).toEqual([null, null])
  })

  it('payload có đủ năm ca không chứa khoá cấm hay chuỗi nhận dạng khách', () => {
    const result = toWaiterFloorProjection(projection({
      tables: [
        bookedTable(21, 'B1', [session(1, 'RESERVATION', BOOKING)]),
        bookedTable(22, 'B2', [session(1, 'RESERVATION', '2026-11-20T17:30:00.000Z'), session(2, 'RESERVATION', '2026-11-20T16:30:00.000Z')]),
        bookedTable(23, 'B3', [session(1, 'RESERVATION', '2026-11-20T13:00:00.000Z')], 'LATE'),
        bookedTable(24, 'B4', [session(1, 'WAITLIST_HOLD', '2026-11-20T14:45:00.000Z')]),
        table({ tableId: 25, tableCode: 'B5', sessions: [session(1, 'VISIT', '2026-11-20T13:05:00.000Z'), session(2, 'RESERVATION', BOOKING)] }),
        table({ tableId: 26, tableCode: 'B6', displayState: 'EMPTY', claim: null, activeVisit: null, sessions: [] }),
      ],
    }))
    const keys = [...allKeys(result)]
    for (const forbidden of WAITER_FORBIDDEN_KEYS) expect(keys, `khoá bị cấm: ${forbidden}`).not.toContain(forbidden)
    const serialized = JSON.stringify(result)
    for (const leaked of [GUEST_NAME, 'Nguyễn', GUEST_PHONE_LAST3, 'HOTLINE', 'BIRTHDAY', 'Mr Việt']) {
      expect(serialized, `lộ: ${leaked}`).not.toContain(leaked)
    }
    // Trường mới chỉ mang giờ: chuỗi hoặc null, không bao giờ là đối tượng.
    for (const entry of result.tables) {
      expect(entry.nextBookingAt === null || typeof entry.nextBookingAt === 'string').toBe(true)
    }
  })
})
