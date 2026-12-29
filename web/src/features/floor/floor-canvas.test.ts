import { visibleFloorGroups } from "./visible-floor-groups"
import { resolveReceptionCellLayout } from "./reception-cell-layout"
import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { FloorTableState, TableView, ZoneView } from "@/domain/models"
import { BAR_SEATS, FIXTURES, FLOOR_H, FLOOR_W, TABLES, WALL_BOUNDS, ZONES } from "@/domain/venue-layout"
import { STATE_META } from "@/components/status-meta"
import { BarGuestList } from "./bar-guest-list"
import { FloorCanvas, ReadOnlyFloorMap, TABLE_DRAG_HOLD_MS } from "./floor-canvas"
import {
  AVAIL_SUB_FONT_SIZE,
  AVAIL_TIME_FONT_SIZE,
  BAR_CIRCLE_INNER_PADDING,
  BAR_CODE_WITH_SUB_FONT_SIZE,
  BAR_SUB_BOOKED_FONT_SIZE,
  BAR_SUB_SEATED_FONT_SIZE,
  barCircleChordWidth,
  calculateStatusCounts,
  CELL_INNER_PADDING,
  CELL_PRIMARY_FONT_SIZE,
  CELL_SUB_FONT_SIZE,
  computeClusterDecorations,
  computeTableHitBox,
  computeZoneBounds,
  contrastRatio,
  countVisibleRealNameChars,
  estimateSvgTextWidth,
  findGroupRepresentativeId,
  findNearestTableInHitArea,
  fitSvgTextToWidth,
  formatCellGuestName,
  formatGroupCode,
  meetsWcagAA,
  MIN_TEXT_SQUEEZE_RATIO,
  oneOutlinePerCluster,
  formatCellPhoneLast3,
  formatTableCellLabel,
  getTableCornerGeometry,
  getTableCornerObstacleBoxes,
  groupCode,
  groupDisplayName,
  pickAccessibleTextColor,
  resolveBadgeTextColor,
  resolveBarSeatLabelLayout,
  resolveCellCornerIcons,
  resolveRegularCellLabelLayout,
  resolveTableCellTextColor,
  STATUS_BADGE_PALETTE,
  STATUS_CELL_PALETTE,
  supportedFlags,
  tableCanActivate,
  GUEST_ICON_PRIORITY,
  TABLE_ICON_RADIUS,
  TURN_BADGE_RADIUS,
  fixturePathPoints,
} from "./floor-visual-rules"

const createTable = (
  id: number,
  x: number,
  y: number,
  w = 40,
  h = 30,
  zoneCode: "A" | "B" | "C" | "BAR" = "A",
  isSpare = false,
) =>
  ({
    id,
    version: 1,
    code: `T${id}`,
    displayName: `Bàn T${id}`,
    zoneId: 1,
    zoneCode,
    kind: "TABLE",
    capacity: 4,
    seqNo: null,
    isSpare,
    status: "ACTIVE",
    x,
    y,
    w,
    h,
    seating: "pairs-tb",
  }) as TableView

const realTables: TableView[] = [
  ...TABLES.map(
    (t, i) =>
      ({
        id: i + 1,
        version: 1,
        code: t.code,
        displayName: `Bàn ${t.code}`,
        zoneId: 1,
        zoneCode: t.zone,
        kind: "TABLE",
        capacity: t.capacity,
        seqNo: null,
        isSpare: t.isSpare,
        status: "ACTIVE",
        x: t.x,
        y: t.y,
        w: t.w,
        h: t.h,
        seating: t.seating,
      }) as TableView,
  ),
  ...BAR_SEATS.map(
    (s, i) =>
      ({
        id: TABLES.length + i + 1,
        version: 1,
        code: `BAR${String(s.no).padStart(2, "0")}`,
        displayName: `Ghế ${s.no}`,
        zoneId: 2,
        zoneCode: "BAR",
        kind: "BAR_SEAT",
        capacity: 1,
        seqNo: s.no,
        isSpare: false,
        status: "ACTIVE",
        x: s.x,
        y: s.y,
        w: 21,
        h: 21,
        seating: "pairs-tb",
      }) as TableView,
  ),
]

const dummyZones: ZoneView[] = ZONES.map((z, i) => ({
  id: i + 1,
  version: 1,
  code: z.code,
  name: z.name,
  isBookable: true,
  isWaitingArea: false,
  displayOrder: i + 1,
}))

function renderCanvas(props: {
  tables: TableView[]
  mode: "live" | "availability"
  groups?: any[]
  selectedIds: number[]
  states?: Map<number, FloorTableState>
}) {
  return renderToString(
    createElement(FloorCanvas, {
      zones: dummyZones,
      now: new Date("2026-11-09T19:30:00Z"),
      onTableClick: () => {},
      ...props,
    }),
  )
}

describe("floor camera fit bounds (Item 2 & 8)", () => {
  const sampleTables: TableView[] = [
    createTable(1, 100, 200, 40, 30, "A"),
    createTable(2, 120, 260, 40, 30, "A"),
    createTable(3, 300, 400, 50, 40, "B"),
    createTable(4, 320, 450, 50, 40, "B"),
  ]

  it("calculates ALL bounds containing the floor frame, every fixture and the doors", () => {
    const allBounds = computeZoneBounds(realTables, "ALL", 0)
    expect(allBounds).not.toBeNull()

    // 1. Contains the venue wall the canvas draws
    const frame = { x: WALL_BOUNDS.x, y: WALL_BOUNDS.y, w: WALL_BOUNDS.w, h: WALL_BOUNDS.h }
    expect(allBounds!.x).toBeLessThanOrEqual(frame.x)
    expect(allBounds!.y).toBeLessThanOrEqual(frame.y)
    expect(allBounds!.x + allBounds!.w).toBeGreaterThanOrEqual(frame.x + frame.w)
    expect(allBounds!.y + allBounds!.h).toBeGreaterThanOrEqual(frame.y + frame.h)

    // 2. Contains every fixture, checked against its own path rather than
    //    numbers copied from one particular floor layout.
    for (const f of FIXTURES) {
      for (const [px, py] of fixturePathPoints(f.d)) {
        expect(allBounds!.x).toBeLessThanOrEqual(px)
        expect(allBounds!.x + allBounds!.w).toBeGreaterThanOrEqual(px)
        expect(allBounds!.y).toBeLessThanOrEqual(py)
        expect(allBounds!.y + allBounds!.h).toBeGreaterThanOrEqual(py)
      }
    }

    // 3. Contains all tables and seats
    for (const t of realTables) {
      const hw = (t.w || 22) / 2
      const hh = (t.h || 22) / 2
      expect(allBounds!.x).toBeLessThanOrEqual(t.x - hw)
      expect(allBounds!.x + allBounds!.w).toBeGreaterThanOrEqual(t.x + hw)
      expect(allBounds!.y).toBeLessThanOrEqual(t.y - hh)
      expect(allBounds!.y + allBounds!.h).toBeGreaterThanOrEqual(t.y + hh)
    }
  })

  it("ensures zone Bar bounds contains every bar seat", () => {
    const barBounds = computeZoneBounds(realTables, "BAR", 12)
    expect(barBounds).not.toBeNull()

    const barSeats = realTables.filter((t) => t.zoneCode === "BAR")
    expect(barSeats.length).toBe(21)
    for (const s of barSeats) {
      expect(barBounds!.x).toBeLessThanOrEqual(s.x - s.w / 2)
      expect(barBounds!.x + barBounds!.w).toBeGreaterThanOrEqual(s.x + s.w / 2)
      expect(barBounds!.y).toBeLessThanOrEqual(s.y - s.h / 2)
      expect(barBounds!.y + barBounds!.h).toBeGreaterThanOrEqual(s.y + s.h / 2)
    }
  })

  it("ensures transformed floor frame stays inside viewports at 360, 390, 768, and 1280 widths", () => {
    const allBounds = computeZoneBounds(realTables, "ALL", 0)!
    const frame = { x: WALL_BOUNDS.x, y: WALL_BOUNDS.y, w: WALL_BOUNDS.w, h: WALL_BOUNDS.h }

    const viewports = [
      { w: 360, h: 800, isPhone: true },
      { w: 390, h: 844, isPhone: true },
      { w: 768, h: 1024, isPhone: false },
      { w: 1280, h: 800, isPhone: false },
    ]

    for (const vp of viewports) {
      let k: number
      let x: number
      let y: number

      if (vp.isPhone) {
        const padH = 8
        const scaleX = (vp.w - padH * 2) / allBounds.w
        const scaleY = (vp.h - 16) / allBounds.h
        const isWidthLimited = scaleX <= scaleY
        expect(isWidthLimited).toBe(true)

        k = scaleX
        x = padH - allBounds.x * k
        y = -allBounds.y * k
      } else {
        const pad = 18
        k = Math.min((vp.w - pad * 2) / allBounds.w, (vp.h - pad * 2) / allBounds.h)
        x = (vp.w - allBounds.w * k) / 2 - allBounds.x * k
        y = (vp.h - allBounds.h * k) / 2 - allBounds.y * k
      }

      // Check transformed frame edges on screen
      const frameLeft = x + frame.x * k
      const frameRight = x + (frame.x + frame.w) * k
      const frameTop = y + frame.y * k
      const frameBottom = y + (frame.y + frame.h) * k

      // Must stay strictly within viewport
      expect(frameLeft).toBeGreaterThanOrEqual(0)
      expect(frameRight).toBeLessThanOrEqual(vp.w)
      expect(frameTop).toBeGreaterThanOrEqual(0)
      expect(frameBottom).toBeLessThanOrEqual(vp.h)

      // On phones, horizontal padding is exactly 8px (P4: map enlarged)
      if (vp.isPhone) {
        // 8px of padding around the 374 x 732 plan container, then the wall
        // sits WALL_BOUNDS.x further in - the margin the mockup leaves.
        expect(Math.round(frameLeft)).toBe(Math.round(8 + WALL_BOUNDS.x * k))
        expect(Math.round(vp.w - frameRight)).toBe(Math.round(8 + (FLOOR_W - WALL_BOUNDS.x - WALL_BOUNDS.w) * k))
        expect(Math.round(frameTop)).toBe(Math.round(WALL_BOUNDS.y * k))
      }
    }
  })

  it("returns null for an empty zone to allow fallback handling", () => {
    const bounds = computeZoneBounds(sampleTables, "C", 24)
    expect(bounds).toBeNull()
  })

  it("returns full default floor bounds for ALL when table list is empty", () => {
    const bounds = computeZoneBounds([], "ALL", 0)
    expect(bounds).toEqual({
      x: 0,
      y: 0,
      w: FLOOR_W,
      h: FLOOR_H,
    })
  })
})

describe("merge-group G-code numbering (Item 6 & 8)", () => {
  it("formats numeric group symbols as G01, G02, etc.", () => {
    expect(groupCode(1)).toBe("G01")
    expect(groupCode(2)).toBe("G02")
    expect(groupCode(10)).toBe("G10")
    expect(groupCode(26)).toBe("G26")
  })

  it("returns null for non-positive or missing numbers", () => {
    expect(groupCode(0)).toBeNull()
    expect(groupCode(null)).toBeNull()
    expect(groupCode(undefined)).toBeNull()
    expect(groupCode(-5)).toBeNull()
  })

  it("converts legacy ◆A / ◆B snapshots to G-code and leaves names alone", () => {
    expect(formatGroupCode("◆A")).toBe("G01")
    expect(formatGroupCode("◆B")).toBe("G02")
    expect(formatGroupCode("◆Z")).toBe("G26")
    expect(formatGroupCode("G01")).toBe("G01")
    expect(formatGroupCode(1)).toBe("G01")
    expect(formatGroupCode(null)).toBeNull()
    // "C1" là mã bàn Khu C, "Bàn sếp" là tên người dùng đặt: cả hai phải đi
    // qua nguyên vẹn, nếu không sổ lượt sẽ đổi tên dữ liệu của người dùng.
    expect(formatGroupCode("C1")).toBe("C1")
    expect(formatGroupCode("Bàn sếp")).toBe("Bàn sếp")
  })
})

describe("guest-type icon priority (Item 5)", () => {
  it("defines full approved priority order: ⭐ VIP > 📌 Chỉ định > 🎂 Sinh nhật > Ⓞ Đã từng đặt bàn > Ⓝ Chưa từng đặt bàn", () => {
    expect(GUEST_ICON_PRIORITY).toEqual(["VIP", "DESIGNATED", "BIRTHDAY", "RETURNING", "NEW"])
  })
})

describe("StatusLegend counts and deduplication (Item 8)", () => {
  it("counts a merged group once per status", () => {
    const tables: TableView[] = [
      createTable(6, 100, 100, 34, 30, "B"),
      createTable(8, 140, 100, 34, 30, "B"),
      createTable(7, 100, 140, 34, 30, "B"),
    ]

    const states = new Map<number, FloorTableState>([
      [
        6,
        {
          tableId: 6,
          state: "seated",
          staleFromPreviousDay: false,
          claim: {
            kind: "visit",
            visitId: 10,
            reservationId: null,
            waitlistEntryId: null,
            holdId: null,
            displayName: "Anh Luân",
            phoneLast3: "123",
            partySize: 7,
            startsAt: new Date(),
            deadlineAt: null,
            paid: false,
            origin: null,
            tableIds: [6, 8],
            groupId: 101,
            symbolNo: 1,
            groupDisplayCode: "G01",
            warning: null,
            minutesLate: 0,
            sourceCode: null,
            note: null,
            version: 1,
          },
        },
      ],
      [
        8,
        {
          tableId: 8,
          state: "seated",
          staleFromPreviousDay: false,
          claim: {
            kind: "visit",
            visitId: 10,
            reservationId: null,
            waitlistEntryId: null,
            holdId: null,
            displayName: "Anh Luân",
            phoneLast3: "123",
            partySize: 7,
            startsAt: new Date(),
            deadlineAt: null,
            paid: false,
            origin: null,
            tableIds: [6, 8],
            groupId: 101,
            symbolNo: 1,
            groupDisplayCode: "G01",
            warning: null,
            minutesLate: 0,
            sourceCode: null,
            note: null,
            version: 1,
          },
        },
      ],
      [
        7,
        {
          tableId: 7,
          state: "free",
          staleFromPreviousDay: false,
          claim: null,
        },
      ],
    ])

    const counts = calculateStatusCounts(tables, states)
    // B6 and B8 belong to the same group 101 in 'seated' status -> counts.seated should be 1, NOT 2!
    expect(counts.seated).toBe(1)
    expect(counts.free).toBe(1)
  })

  it("the three states (late, late_confirmed, noshow) give the same label and color", () => {
    // Label, short label, and color tokens must be identical
    expect(STATE_META.late.label).toBe("Tới muộn")
    expect(STATE_META.late_confirmed.label).toBe("Tới muộn")
    expect(STATE_META.noshow.label).toBe("Tới muộn")

    expect(STATE_META.late.short).toBe("Tới muộn")
    expect(STATE_META.late_confirmed.short).toBe("Tới muộn")
    expect(STATE_META.noshow.short).toBe("Tới muộn")

    expect(STATE_META.late.color).toBe("var(--st-noshow)")
    expect(STATE_META.late_confirmed.color).toBe("var(--st-noshow)")
    expect(STATE_META.noshow.color).toBe("var(--st-noshow)")

    expect(STATE_META.late.ink).toBe("var(--st-noshow-ink)")
    expect(STATE_META.late_confirmed.ink).toBe("var(--st-noshow-ink)")
    expect(STATE_META.noshow.ink).toBe("var(--st-noshow-ink)")

    expect(STATE_META.late.tint).toBe("var(--st-noshow-tint)")
    expect(STATE_META.late_confirmed.tint).toBe("var(--st-noshow-tint)")
    expect(STATE_META.noshow.tint).toBe("var(--st-noshow-tint)")

    // hold_overdue (Quá hạn) is a different business state and keeps its own label
    expect(STATE_META.hold_overdue.label).toBe("Quá hạn giữ, chờ xử lý")
    expect(STATE_META.hold_overdue.short).toBe("Quá hạn")
  })

  it("maps late, late_confirmed, and noshow into the combined Tới muộn (noshow) chip", () => {
    const tables: TableView[] = [
      createTable(1, 100, 100, 40, 30, "A"),
      createTable(2, 100, 150, 40, 30, "A"),
      createTable(3, 100, 200, 40, 30, "A"),
    ]

    const states = new Map<number, FloorTableState>([
      [
        1,
        {
          tableId: 1,
          state: "late",
          staleFromPreviousDay: false,
          claim: {
            kind: "reservation",
            visitId: null,
            reservationId: 1,
            waitlistEntryId: null,
            holdId: null,
            displayName: "Khách 1",
            phoneLast3: "456",
            partySize: 2,
            startsAt: new Date(),
            deadlineAt: null,
            paid: false,
            origin: null,
            tableIds: [1],
            groupId: null,
            symbolNo: null,
            warning: "late",
            minutesLate: 15,
            sourceCode: null,
            note: null,
            version: 1,
          },
        },
      ],
      [
        2,
        {
          tableId: 2,
          state: "late_confirmed",
          staleFromPreviousDay: false,
          claim: {
            kind: "reservation",
            visitId: null,
            reservationId: 2,
            waitlistEntryId: null,
            holdId: null,
            displayName: "Khách 2",
            phoneLast3: "789",
            partySize: 4,
            startsAt: new Date(),
            deadlineAt: null,
            paid: false,
            origin: null,
            tableIds: [2],
            groupId: null,
            symbolNo: null,
            warning: "late",
            minutesLate: 20,
            sourceCode: null,
            note: null,
            version: 1,
            lateConfirmedAt: new Date(),
          },
        },
      ],
      [
        3,
        {
          tableId: 3,
          state: "noshow",
          staleFromPreviousDay: false,
          claim: {
            kind: "reservation",
            visitId: null,
            reservationId: 3,
            waitlistEntryId: null,
            holdId: null,
            displayName: "Khách 3",
            phoneLast3: "111",
            partySize: 2,
            startsAt: new Date(),
            deadlineAt: null,
            paid: false,
            origin: null,
            tableIds: [3],
            groupId: null,
            symbolNo: null,
            warning: "noshow",
            minutesLate: 35,
            sourceCode: null,
            note: null,
            version: 1,
          },
        },
      ],
    ])

    const counts = calculateStatusCounts(tables, states)
    // All three states (late, late_confirmed, noshow) sum into the combined noshow chip
    expect(counts.noshow).toBe(3)
  })

  it("legend count equals their sum with a group counted once", () => {
    const tables: TableView[] = [
      createTable(1, 100, 100, 40, 30, "A"),
      createTable(2, 100, 150, 40, 30, "A"),
      createTable(3, 100, 200, 40, 30, "A"),
    ]

    const states = new Map<number, FloorTableState>([
      [
        1,
        {
          tableId: 1,
          state: "late",
          staleFromPreviousDay: false,
          claim: {
            kind: "reservation",
            visitId: null,
            reservationId: 1,
            waitlistEntryId: null,
            holdId: null,
            displayName: "Nhóm VIP",
            phoneLast3: "456",
            partySize: 6,
            startsAt: new Date(),
            deadlineAt: null,
            paid: false,
            origin: null,
            tableIds: [1, 2],
            groupId: 99,
            symbolNo: 99,
            warning: "late",
            minutesLate: 15,
            sourceCode: null,
            note: null,
            version: 1,
          },
        },
      ],
      [
        2,
        {
          tableId: 2,
          state: "late_confirmed",
          staleFromPreviousDay: false,
          claim: {
            kind: "reservation",
            visitId: null,
            reservationId: 1,
            waitlistEntryId: null,
            holdId: null,
            displayName: "Nhóm VIP",
            phoneLast3: "456",
            partySize: 6,
            startsAt: new Date(),
            deadlineAt: null,
            paid: false,
            origin: null,
            tableIds: [1, 2],
            groupId: 99,
            symbolNo: 99,
            warning: "late",
            minutesLate: 15,
            sourceCode: null,
            note: null,
            version: 1,
            lateConfirmedAt: new Date(),
          },
        },
      ],
      [
        3,
        {
          tableId: 3,
          state: "noshow",
          staleFromPreviousDay: false,
          claim: {
            kind: "reservation",
            visitId: null,
            reservationId: 3,
            waitlistEntryId: null,
            holdId: null,
            displayName: "Khách lẻ",
            phoneLast3: "789",
            partySize: 2,
            startsAt: new Date(),
            deadlineAt: null,
            paid: false,
            origin: null,
            tableIds: [3],
            groupId: null,
            symbolNo: null,
            warning: "noshow",
            minutesLate: 35,
            sourceCode: null,
            note: null,
            version: 1,
          },
        },
      ],
    ])

    const counts = calculateStatusCounts(tables, states)
    // Tables 1 & 2 share group grp-99 -> counts as 1. Table 3 is standalone -> counts as 1.
    // Total noshow count = 2 (sum with group dedup applied)
    expect(counts.noshow).toBe(2)
  })

  it("counts hold_overdue under the combined Không tới (noshow) chip while preserving its business state", () => {
    const tables: TableView[] = [createTable(1, 100, 100, 40, 30, "A")]
    const states = new Map<number, FloorTableState>([
      [
        1,
        {
          tableId: 1,
          state: "hold_overdue",
          staleFromPreviousDay: false,
          claim: {
            kind: "waitlist_hold",
            visitId: null,
            reservationId: null,
            waitlistEntryId: 10,
            holdId: 1,
            displayName: "Khách chờ",
            phoneLast3: "333",
            partySize: 2,
            startsAt: new Date(),
            deadlineAt: new Date(Date.now() - 300_000),
            paid: false,
            origin: null,
            tableIds: [1],
            groupId: null,
            symbolNo: null,
            warning: null,
            minutesLate: 5,
            sourceCode: null,
            note: null,
            version: 1,
          },
        },
      ],
    ])

    const counts = calculateStatusCounts(tables, states)
    expect(counts.noshow).toBe(1)
  })

  it("counts spare tables as Sơ cua", () => {
    const tables: TableView[] = [
      createTable(10, 231, 685, 38, 38, "A", true), // A10 spare
      createTable(11, 284, 80, 34, 34, "C", true), // C4 spare
    ]

    const states = new Map<number, FloorTableState>([
      [10, { tableId: 10, state: "free", staleFromPreviousDay: false, claim: null }],
      [11, { tableId: 11, state: "spare", staleFromPreviousDay: false, claim: null }],
    ])

    const counts = calculateStatusCounts(tables, states)
    expect(counts.spare).toBe(2)
  })
})

describe("adaptive floor visual rules legacy compatibility", () => {
  it("renders only verified, supported customer flags", () => {
    expect(supportedFlags(["RETURNING", "NEW", "RETURNING"])).toEqual(["RETURNING", "NEW"])
  })

  it("resolves representative anchor table for mixed and Bar groups (K1 Section 7)", () => {
    const a = createTable(1, 0, 0)
    const b = createTable(2, 100, 0)
    expect(findGroupRepresentativeId([a, b])).toBe(1)
  })

  it("allows a remotely unavailable selected table to be activated for deselection", () => {
    const pickable = new Set([8])
    expect(tableCanActivate(7, pickable, new Set([7]))).toBe(true)
    expect(tableCanActivate(9, pickable, new Set([7]))).toBe(false)
  })
})

describe("waitlist marker display per zone mode (Section MARKER)", () => {
  const sampleTables: TableView[] = [
    createTable(1, 100, 200, 40, 30, "A"),
    createTable(2, 120, 260, 40, 30, "A"),
    createTable(3, 300, 400, 50, 40, "B"),
    createTable(4, 320, 450, 50, 40, "B"),
  ]

  const countMarkers = (html: string) => (html.match(/aria-label="Bàn chờ/g) || []).length

  it("renders SVG camera marker when zoneFocus is ALL, and no HTML overlay", () => {
    const html = renderToString(
      createElement(FloorCanvas, {
        tables: sampleTables,
        zones: dummyZones,
        mode: "live",
        selectedIds: [],
        zoneFocus: "ALL",
        now: new Date("2026-11-04T14:30:00Z"),
        onTableClick: () => {},
        waitingCount: 5,
        onOpenWaitlist: () => {},
      }),
    )

    // Exactly one marker in output
    expect(countMarkers(html)).toBe(1)
    // Rendered inside SVG foreignObject camera group
    expect(html).toContain("<foreignObject")
    // 29/12/2026: cạnh C3 chỉ còn chỗ cho chữ ngắn; trình đọc màn hình vẫn đọc đủ.
    expect(html).toContain("Chờ +5")
    expect(html).toContain('aria-label="Bàn chờ, 5 khách đang chờ"')
    // No floating HTML overlay
    expect(html).not.toContain("pointer-events-auto absolute bottom-3 right-3 z-10")
  })

  it("renders floating HTML overlay when zoneFocus is a specific zone, and no SVG foreignObject", () => {
    const zonesToTest = ["A", "B", "C", "BAR"] as const
    for (const zone of zonesToTest) {
      const html = renderToString(
        createElement(FloorCanvas, {
          tables: sampleTables,
          zones: dummyZones,
          mode: "live",
          selectedIds: [],
          zoneFocus: zone,
          now: new Date("2026-11-04T14:30:00Z"),
          onTableClick: () => {},
          waitingCount: 3,
          onOpenWaitlist: () => {},
        }),
      )

      // Exactly one marker rendered at any moment (never both)
      expect(countMarkers(html)).toBe(1)
      // Floating HTML overlay used outside camera transform
      const overlayClass = html.match(
        /<div class="([^"]*pointer-events-auto[^"]*)"><button[^>]*aria-label="Bàn chờ/,
      )?.[1]
      expect(overlayClass?.split(" ")).toEqual(
        expect.arrayContaining(["pointer-events-auto", "absolute", "bottom-3", "right-3", "z-10"]),
      )
      expect(html).toContain("Bàn chờ +3")
      expect(html).toContain('aria-label="Bàn chờ, 3 khách đang chờ"')
      // No SVG foreignObject waitlist marker
      expect(html).not.toMatch(/<foreignObject[^>]*>\s*<button[^>]*aria-label="Bàn chờ/)
    }
  })

  it("renders no marker if onOpenWaitlist is not provided", () => {
    const htmlAll = renderToString(
      createElement(FloorCanvas, {
        tables: sampleTables,
        zones: dummyZones,
        mode: "live",
        selectedIds: [],
        zoneFocus: "ALL",
        now: new Date("2026-11-04T14:30:00Z"),
        onTableClick: () => {},
        waitingCount: 5,
      }),
    )
    expect(countMarkers(htmlAll)).toBe(0)

    const htmlZone = renderToString(
      createElement(FloorCanvas, {
        tables: sampleTables,
        zones: dummyZones,
        mode: "live",
        selectedIds: [],
        zoneFocus: "A",
        now: new Date("2026-11-04T14:30:00Z"),
        onTableClick: () => {},
        waitingCount: 5,
      }),
    )
    expect(countMarkers(htmlZone)).toBe(0)
  })

  it("preserves accessible name and count when waitingCount is 0 or undefined", () => {
    const htmlZero = renderToString(
      createElement(FloorCanvas, {
        tables: sampleTables,
        zones: dummyZones,
        mode: "live",
        selectedIds: [],
        zoneFocus: "B",
        now: new Date("2026-11-04T14:30:00Z"),
        onTableClick: () => {},
        waitingCount: 0,
        onOpenWaitlist: () => {},
      }),
    )
    expect(htmlZero).toContain('aria-label="Bàn chờ, 0 khách đang chờ"')
    expect(htmlZero).toContain("Bàn chờ</span>")

    const htmlUndefined = renderToString(
      createElement(FloorCanvas, {
        tables: sampleTables,
        zones: dummyZones,
        mode: "live",
        selectedIds: [],
        zoneFocus: "BAR",
        now: new Date("2026-11-04T14:30:00Z"),
        onTableClick: () => {},
        onOpenWaitlist: () => {},
      }),
    )
    expect(htmlUndefined).toContain('aria-label="Bàn chờ"')
    expect(htmlUndefined).toContain("Bàn chờ</span>")
  })
})

const table = (id: number, x: number, y: number, w = 40, h = 30) => ({ id, x, y, w, h, kind: "TABLE" }) as TableView

describe("adaptive floor visual rules", () => {
  it("keeps group display codes deterministic beyond Z", () => {
    expect(groupCode(1)).toBe("G01")
    expect(groupCode(26)).toBe("G26")
    expect(groupCode(27)).toBe("G27")
    expect(groupCode(null)).toBeNull()
  })

  it("renders only verified, supported customer flags", () => {
    expect(supportedFlags(["RETURNING", "NEW", "RETURNING"])).toEqual(["RETURNING", "NEW"])
  })

  it("resolves representative anchor table for mixed and Bar groups (K1 Section 7)", () => {
    const a = table(1, 0, 0)
    const b = table(2, 100, 0)
    expect(findGroupRepresentativeId([a, b])).toBe(1)
  })

  it("allows a remotely unavailable selected table to be activated for deselection", () => {
    const pickable = new Set([8])
    expect(tableCanActivate(7, pickable, new Set([7]))).toBe(true)
    expect(tableCanActivate(9, pickable, new Set([7]))).toBe(false)
  })
})
describe("Group border redesign - status-colored thick borders and neutral selection ring", () => {
  it("05-session2-expanded renders B8+B5 as G03 and B6 as a single booking", () => {
    const tables = ["B8", "B5", "B6"].map((code) => realTables.find((t) => t.code === code)!)
    const ids = tables.map((t) => t.id)
    const layout = { id: 3, symbolNo: 3, version: 1, displayCode: "G03", tableIds: ids.slice(0, 2) }
    const expanded = { id: 5, symbolNo: 5, displayCode: "G05", tableIds: ids }
    const states = new Map(ids.map((id, index) => {
      const group = index === 2 ? expanded : layout
      return [id, {
        tableId: id, state: index === 2 ? "reserved" : "seated",
        claim: {
          kind: index === 2 ? "reservation" : "visit", displayName: "Test", partySize: 4,
          startsAt: new Date("2026-11-09T19:30:00Z"), sessionNo: index === 2 ? 2 : 1,
          groupId: group.id, symbolNo: group.symbolNo, groupDisplayCode: group.displayCode, tableIds: group.tableIds,
        },
      } as FloorTableState] as const
    }))
    const groups = [layout, expanded]
    const props = { tables, mode: "live" as const, selectedIds: [ids[2]] }
    const single = new Map(states)
    const b6 = states.get(ids[2])!
    single.set(ids[2], { ...b6, claim: { ...b6.claim!, groupId: null, groupDisplayCode: null, symbolNo: null, tableIds: [ids[2]] } })
    const html = renderCanvas({ ...props, states, groups })
    expect(html).toContain('data-cluster-code-value="G03"')
    expect(html).not.toContain('data-cluster-code-value="G05"')
    expect(html === renderCanvas({ ...props, states: single, groups: [layout] })).toBe(true)
    expect(visibleFloorGroups(groups, states)).toEqual([layout])
    expect(b6.claim!.tableIds).toEqual(ids)
    states.set(ids[1], { ...b6, tableId: ids[1] })
    expect(visibleFloorGroups(groups, states)).toEqual([layout, { ...expanded, tableIds: ids.slice(1) }])
    states.set(ids[0], { ...b6, tableId: ids[0] })
    expect(visibleFloorGroups(groups, states)).toEqual([expanded])
  })

  it("keeps adjacent tables in one booking as separate cells with 3px status border and no data-group-color", () => {
    const tB5 = realTables.find((t) => t.code === "B5")!
    const tB6 = realTables.find((t) => t.code === "B6")!
    const group = { id: 101, symbolNo: 1, tableIds: [tB5.id, tB6.id] }

    const states = new Map<number, FloorTableState>([
      [
        tB5.id,
        {
          state: "reserved",
          tableId: tB5.id,
          claim: {
            reservationId: 1,
            tableIds: [tB5.id, tB6.id],
            displayName: "Nam",
            partySize: 4,
            startsAt: new Date(),
          },
        } as any,
      ],
      [
        tB6.id,
        {
          state: "reserved",
          tableId: tB6.id,
          claim: {
            reservationId: 1,
            tableIds: [tB5.id, tB6.id],
            displayName: "Nam",
            partySize: 4,
            startsAt: new Date(),
          },
        } as any,
      ],
    ])

    const html = renderCanvas({
      tables: realTables,
      mode: "live",
      groups: [group],
      states,
      selectedIds: [],
    })

    // Both tables render their own individual cells. 05/12/2026 (a Hưng): mỗi ô một dòng "mã - tên".
    expect(html).toContain(">B5 - Nam<")
    expect(html).toContain(">B6 - Nam<")
    // Border uses business status color, not group palette
    expect(html).not.toContain("data-group-color")
    expect(html).toContain(`stroke="${STATE_META.reserved.color}"`)
    // Group members have thick 3px border
    expect(html).toContain('stroke-width="3"')
  })

  it("keeps tables far apart in one booking with 3px status border and no connector", () => {
    const tA0 = realTables.find((t) => t.code === "A0")!
    const tC1 = realTables.find((t) => t.code === "C1")!
    const group = { id: 102, symbolNo: 1, tableIds: [tA0.id, tC1.id] }

    const states = new Map<number, FloorTableState>([
      [
        tA0.id,
        {
          state: "seated",
          tableId: tA0.id,
          claim: { visitId: 10, tableIds: [tA0.id, tC1.id], displayName: "Party", partySize: 6, startsAt: new Date() },
        } as any,
      ],
      [
        tC1.id,
        {
          state: "seated",
          tableId: tC1.id,
          claim: { visitId: 10, tableIds: [tA0.id, tC1.id], displayName: "Party", partySize: 6, startsAt: new Date() },
        } as any,
      ],
    ])

    const html = renderCanvas({
      tables: realTables,
      mode: "live",
      groups: [group],
      states,
      selectedIds: [],
    })

    // 05/12/2026 (a Hưng): mỗi ô một dòng "mã - tên", tên dài thì cắt cuối bằng "…".
    expect(html).toMatch(/>A0 - Part/)
    expect(html).toMatch(/>C1 - P/)
    expect(html).not.toContain("data-group-color")
    expect(html).toContain(`stroke="${STATE_META.seated.color}"`)
    expect(html).toContain('stroke-width="3"')
  })

  it("keeps Bar seats in one booking as separate circles with 3px status border", () => {
    const bar = realTables.filter((t) => t.kind === "BAR_SEAT")
    const pair = bar.slice(0, 2) // Bar 1, Bar 2
    const group = { id: 103, version: 1, symbolNo: 1, tableIds: pair.map((t) => t.id) }

    const html = renderCanvas({
      tables: realTables,
      mode: "live",
      groups: [group],
      selectedIds: [],
    })

    expect(html).toContain(">1<")
    expect(html).toContain(">2<")
    expect(html).not.toContain("data-group-color")
    expect(html).toContain('stroke-width="3"')
  })

  it("keeps adjacent vertical Bar groups clear of an unrelated seat and draws their codes last", () => {
    const barSeat = (no: number) => realTables.find((t) => t.kind === "BAR_SEAT" && t.seqNo === no)!
    const upper = [11, 10, 9, 8, 7, 6].map(barSeat)
    const lower = [4, 3, 2, 1].map(barSeat)
    const seat5 = barSeat(5)
    const groups = [
      { id: 201, version: 1, symbolNo: 1, tableIds: upper.map((t) => t.id) },
      { id: 202, version: 1, symbolNo: 2, tableIds: lower.map((t) => t.id) },
    ]

    const html = renderCanvas({
      tables: [...upper, seat5, ...lower],
      mode: "live",
      groups,
      selectedIds: [],
    })

    // The rendered 21px seats on a 24px pitch leave a 3px gap. A 2px
    // capsule pad stays clear of the independent Bar 5, including its stroke.
    expect(html).toContain(
      'data-cluster-kind="bar" data-cluster-orientation="vertical" pointer-events="none"><rect x="143.5" y="409.5" width="25" height="145" rx="12.5"',
    )
    expect(html).toContain(
      'data-cluster-kind="bar" data-cluster-orientation="vertical" pointer-events="none"><rect x="143.5" y="577.5" width="25" height="97" rx="12.5"',
    )
    expect(seat5.y - seat5.h / 2).toBe(555.5)
    expect(seat5.y + seat5.h / 2).toBe(576.5)

    expect((html.match(/data-cluster-label-side="left"/g) || []).length).toBe(2)
    expect(html.indexOf('data-cluster-code="1"')).toBeGreaterThan(html.lastIndexOf("data-group-id="))
  })

  it("renders normal 2px border for single tables versus 3px for grouped tables", () => {
    const single = realTables.find((t) => t.code === "C4")!
    const pair = [realTables.find((t) => t.code === "B3")!, realTables.find((t) => t.code === "B4")!]
    const group = { id: 104, version: 1, symbolNo: 1, tableIds: pair.map((t) => t.id) }

    const html = renderCanvas({
      tables: [single, ...pair],
      mode: "live",
      groups: [group],
      selectedIds: [],
    })

    expect(html).toContain('stroke-width="2"')
    expect(html).toContain('stroke-width="3"')
  })

  it("shows neutral #64748B selection ring on all members when selected, and removes it on deselect", () => {
    const bar = realTables.filter((t) => t.kind === "BAR_SEAT")
    const pair = bar.slice(0, 2) // Bar 1, Bar 2
    const group = { id: 105, version: 1, symbolNo: 1, tableIds: pair.map((t) => t.id) }

    // When selecting Bar 1:
    const htmlSelected = renderCanvas({
      tables: realTables,
      mode: "live",
      groups: [group],
      selectedIds: [pair[0].id],
    })

    // Both seats get the dashed ring in neutral #64748B
    const ringMatches = (htmlSelected.match(/data-selection-ring="1"/g) || []).length
    expect(ringMatches).toBeGreaterThanOrEqual(2)
    expect(htmlSelected).toContain('stroke="#64748B"')
    expect(htmlSelected).toContain('stroke-dasharray="5 3"')

    // When deselected:
    const htmlDeselected = renderCanvas({
      tables: realTables,
      mode: "live",
      groups: [group],
      selectedIds: [],
    })

    expect(htmlDeselected).not.toContain('data-selection-ring="1"')
    expect(htmlDeselected).not.toContain('stroke="#64748B"')
  })

  it("does not duplicate guest count badge across tables in a multi-table booking", () => {
    const tB5 = realTables.find((t) => t.code === "B5")!
    const tB6 = realTables.find((t) => t.code === "B6")!
    const group = { id: 106, symbolNo: 1, tableIds: [tB5.id, tB6.id] }

    const states = new Map<number, FloorTableState>([
      [
        tB5.id,
        {
          state: "seated",
          tableId: tB5.id,
          claim: {
            visitId: 11,
            tableIds: [tB5.id, tB6.id],
            displayName: "Anh Nam",
            partySize: 5,
            startsAt: new Date(),
          },
        } as any,
      ],
      [
        tB6.id,
        {
          state: "seated",
          tableId: tB6.id,
          claim: {
            visitId: 11,
            tableIds: [tB5.id, tB6.id],
            displayName: "Anh Nam",
            partySize: 5,
            startsAt: new Date(),
          },
        } as any,
      ],
    ])

    const html = renderCanvas({
      tables: [tB5, tB6],
      mode: "live",
      groups: [group],
      states,
      selectedIds: [],
    })

    // Guest count badge is shown only once on the first member, never repeated on each table, and never as "5 khách" cell text
    const badgeMatches = (html.match(/data-testid="guest-count-badge"/g) || []).length
    expect(badgeMatches).toBe(1)
    expect(html).toContain(">5<")
    expect(html).not.toContain(">5 khách<")
  })

  it("formats Bar seat groups and table groups correctly", () => {
    const bar = realTables.filter((t) => t.kind === "BAR_SEAT")
    const pair = bar.slice(4, 6) // Bar 5, 6
    expect(groupDisplayName(pair)).toBe("Bar5-6")

    const triple = bar.slice(9, 12) // Bar 10, 11, 12
    expect(groupDisplayName(triple)).toBe("Bar10-12")

    const bTables = realTables.filter((t) => ["B5", "B6", "B7"].includes(t.code))
    expect(groupDisplayName(bTables)).toBe("B5-B6-B7")
  })

  describe("J1 - Redesigned table cells, corner badges, TurnBadge at top-right, and group brackets/arcs", () => {
    it("removes outside TableInfoCard and Khách quầy bar block completely", () => {
      const tA2 = realTables.find((t) => t.code === "A2")!
      const barSeat = realTables.find((t) => t.kind === "BAR_SEAT")!
      const states = new Map<number, FloorTableState>([
        [
          tA2.id,
          {
            tableId: tA2.id,
            state: "reserved",
            claim: {
              reservationId: 101,
              displayName: "Anh Hưng",
              partySize: 4,
              startsAt: new Date("2026-11-09T15:30:00Z"),
              tableIds: [tA2.id],
            },
          } as any,
        ],
        [
          barSeat.id,
          {
            tableId: barSeat.id,
            state: "seated",
            claim: {
              visitId: 103,
              displayName: "Khách Bar",
              partySize: 1,
              startsAt: new Date("2026-11-09T14:00:00Z"),
              tableIds: [barSeat.id],
            },
          } as any,
        ],
      ])

      const html = renderCanvas({
        tables: [tA2, barSeat],
        mode: "live",
        states,
        selectedIds: [],
      })

      expect(html).not.toContain('data-testid="table-info-card"')
      expect(html).not.toContain('data-testid="bar-khu-c-block"')
      expect(html).not.toContain("Khách quầy bar:")
    })

    it("shows code + booked time for booked tables and code + truncated guest name for checked-in tables", () => {
      const tB21 = realTables.find((t) => t.code === "B21")!
      const tB3 = realTables.find((t) => t.code === "B3")!
      const tA3 = realTables.find((t) => t.code === "A3")!
      const states = new Map<number, FloorTableState>([
        [
          tB21.id,
          {
            tableId: tB21.id,
            state: "reserved",
            claim: {
              reservationId: 201,
              displayName: "Chị Lan",
              partySize: 4,
              startsAt: new Date("2026-11-09T15:30:00Z"), // 22:30 ICT
              tableIds: [tB21.id],
            },
          } as any,
        ],
        [
          tB3.id,
          {
            tableId: tB3.id,
            state: "seated",
            claim: {
              visitId: 202,
              displayName: "Anh Nam",
              partySize: 4,
              startsAt: new Date("2026-11-09T13:30:00Z"),
              tableIds: [tB3.id],
            },
          } as any,
        ],
        [
          tA3.id,
          {
            tableId: tA3.id,
            state: "seated",
            claim: {
              visitId: 203,
              displayName: "Khách Walk-in",
              partySize: 2,
              startsAt: new Date("2026-11-09T13:45:00Z"),
              tableIds: [tA3.id],
            },
          } as any,
        ],
      ])

      const html = renderCanvas({
        tables: [tB21, tB3, tA3],
        mode: "live",
        states,
        selectedIds: [],
      })

      expect(html).toContain(">B21 - Chị Lan<")
      expect(html).toContain(">22:30<")
      // 05/12/2026: ô khu B rộng 55 đủ chỗ ghi "B3 - Nam" trên một dòng ở cỡ chữ lớn nhất.
      expect(html).toContain(">B3 - Anh Nam<")
      // Walk-in without a real name shows "Walk-in", never fake name or "N khách"
      expect(html).toContain(">A3 - Walk-in<")
      expect(html).not.toContain("4 khách<")
      expect(html).not.toContain("2 khách<")
      expect(html).not.toContain('font-size="7.3"')

      // Long name truncation helper check: preserves honorific / start and truncates at the end with "…"
      expect(formatCellGuestName("Nguyễn Hoàng Bảo Trâm", 10)).toBe("Nguyễn Ho…")
      expect(formatCellGuestName("  Chị   Nguyễn   Lan   Anh  ", 11)).toBe("Chị Nguyễn…")
      expect(formatCellGuestName("  Nguyễn   Văn   Tùng  ", 8)).toBe("Nguyễn…")
      expect(formatCellGuestName("Anh Tùng", 11)).toBe("Anh Tùng")
      expect(formatCellGuestName("Tùng", 8)).toBe("Tùng")
      expect(formatCellGuestName("Minh Anh", 8)).toBe("Minh Anh")
      expect(formatCellGuestName("Nguyễn Hoàng Bảo Trâm", 4, true)).toBe("Trâm")
    })

    it("Feedback 04/12/2026: prints only an exact three-digit masked phone tail", () => {
      const tA7 = realTables.find((t) => t.code === "A7")!

      // NA-50: o co 12.3 thi danh xung khong con vua, nen dong ten ra 'A7 - Tung'.
      // Ten day du van o aria-label va o chi tiet ban.
      expect(formatTableCellLabel("A7", "Tùng", "MR", tA7.w)).toBe("A7 - Tùng")

      // Chỉ đúng ba chữ số được in; mọi giá trị khác trả về chuỗi rỗng nên ô bàn không in gì.
      expect(formatCellPhoneLast3("321")).toBe("•321")
      for (const bad of [null, undefined, "", "32", "3210", "0901234567", "abc"]) {
        expect(formatCellPhoneLast3(bad)).toBe("")
      }
    })

    it("applies separate MR/MS honorific metadata before end-ellipsis truncation at 12.3 font size and keeps full name in aria-label", () => {
      const tA7 = realTables.find((t) => t.code === "A7")!
      const tB7 = realTables.find((t) => t.code === "B7")!
      const tB5 = realTables.find((t) => t.code === "B5")!
      const tB6 = realTables.find((t) => t.code === "B6")!

      // Direct formatter unit coverage at 12.3 font size (>= 0.85 scale floor drops honorific before cutting short name)
      expect(formatTableCellLabel("A7", "Tùng", "MR", tA7.w)).toBe("A7 - Tùng")
      expect(formatTableCellLabel("B7", "Lan", "MS", tB7.w)).toBe("B7 - Lan")
      expect(formatTableCellLabel("B5", "Khoa", null, tB5.w)).toBe("B5 - Khoa") // ô 55 (05/12/2026) đủ chỗ cho tên ngắn
      const longB7 = formatTableCellLabel("B7", "Tùng Nguyễn Hoàng Bảo Trâm", "MR", tB7.w)
      const longA7 = formatTableCellLabel("A7", "Tùng Nguyễn Hoàng Bảo Trâm", "MS", tA7.w)
      const longA7NoHon = formatTableCellLabel("A7", "Phạm Quốc Khoa", null, tA7.w)
      expect(longB7).toMatch(/^B7 - T.*…$/)
      expect(longB7).not.toBe("B7 - Mr…")
      expect(longA7).toMatch(/^A7 - Tù.*…$/)
      expect(longA7NoHon).toMatch(/^A7 - Ph.*…$/)

      const states = new Map<number, FloorTableState>([
        [
          tA7.id,
          {
            tableId: tA7.id,
            state: "upcoming",
            claim: {
              reservationId: 301,
              displayName: "Tùng Nguyễn Hoàng Bảo Trâm",
              honorific: "MS",
              partySize: 4,
              startsAt: new Date("2026-11-09T15:00:00Z"),
              tableIds: [tA7.id],
            },
          } as any,
        ],
        [
          tB7.id,
          {
            tableId: tB7.id,
            state: "upcoming",
            claim: {
              reservationId: 302,
              displayName: "Tùng Nguyễn Hoàng Bảo Trâm",
              honorific: "MR",
              partySize: 4,
              startsAt: new Date("2026-11-09T15:00:00Z"),
              tableIds: [tB7.id],
            },
          } as any,
        ],
        [
          tB5.id,
          {
            tableId: tB5.id,
            state: "seated",
            claim: {
              visitId: 303,
              displayName: "Lan",
              honorific: "MS",
              partySize: 2,
              startsAt: new Date("2026-11-09T14:00:00Z"),
              tableIds: [tB5.id],
            },
          } as any,
        ],
        [
          tB6.id,
          {
            tableId: tB6.id,
            state: "seated",
            claim: {
              visitId: 304,
              displayName: "Khoa",
              honorific: null,
              partySize: 2,
              startsAt: new Date("2026-11-09T14:00:00Z"),
              tableIds: [tB6.id],
            },
          } as any,
        ],
      ])

      const html = renderCanvas({
        tables: [tA7, tB7, tB5, tB6],
        mode: "live",
        states,
        selectedIds: [],
      })

      // 05/12/2026 (a Hưng): mỗi ô một dòng "mã - tên".
      expect(html).toMatch(/>A7 - (Ms )?Tùn/)
      expect(html).toMatch(/>B7 - (Mr )?Tùn/)
      expect(html).toMatch(/>B5<|>B5 - (Ms )?Lan</)
      expect(html).toMatch(/>B6<|>B6 - Khoa</)
      expect(html).toMatch(/>Ms Lan<|>B5 - (Ms )?Lan</)
      expect(html).toMatch(/>Khoa<|>B6 - Khoa</)
      expect(html).toContain(">22:00<")
      expect(html).toContain("Ms Tùng")
      expect(html).toContain("Mr Tùng")
      expect(html).toContain("Bàn A7, Sắp tới, Ms Tùng Nguyễn Hoàng Bảo Trâm, 4 khách")
      expect(html).toContain("Bàn B7, Sắp tới, Mr Tùng Nguyễn Hoàng Bảo Trâm, 4 khách")
      expect(html).toContain("Bàn B5, Đã tới, Ms Lan, 2 khách")
      expect(html).toContain("Bàn B6, Đã tới, Khoa, 2 khách")
      expect(html).toContain('font-size="7.1"')
      expect(html).not.toContain('font-size="7.3"')
    })

    it("Feedback 04/12/2026: tile sub-line carries the three-digit tail beside the booked time, and the Admin read-only map does not", () => {
      const tA7 = realTables.find((t) => t.code === "A7")!
      const tB5 = realTables.find((t) => t.code === "B5")!
      const states = new Map<number, FloorTableState>([
        [
          tA7.id,
          {
            tableId: tA7.id,
            state: "reserved",
            claim: {
              reservationId: 501,
              displayName: "Tùng",
              honorific: "MR",
              phoneLast3: "321",
              partySize: 4,
              startsAt: new Date("2026-11-09T15:00:00Z"), // 22:00 ICT
              reservedExpectedAt: new Date("2026-11-09T15:00:00Z"),
              tableIds: [tA7.id],
            },
          } as any,
        ],
        [
          tB5.id,
          {
            tableId: tB5.id,
            state: "seated",
            claim: {
              visitId: 502,
              displayName: "Lan",
              honorific: null,
              phoneLast3: "777",
              partySize: 2,
              startsAt: new Date("2026-11-09T14:00:00Z"),
              tableIds: [tB5.id],
            },
          } as any,
        ],
      ])

      const live = renderCanvas({ tables: [tA7, tB5], mode: "live", states, selectedIds: [] })
      // 05/12/2026 (a Hưng): một dòng "mã - tên" (giữ danh xưng), dòng 2 giờ + đuôi số.
      // 15/12/2026: đuôi số là chữ riêng sau giờ, có biểu tượng điện thoại đứng trước.
      expect(live).toContain(">A7 - Mr Tùng</text>")
      expect(live).toContain(">22:00<")
      expect(live).toMatch(/data-cell-label="phone"[^>]*>321</)
      // Bàn đã tới cũng ghi giờ vào + đuôi số (05/12/2026).
      expect(live).toMatch(/>B5 - (Ms )?Lan<\/text>/)
      expect(live).toMatch(/data-cell-label="phone"[^>]*>777</)
      expect(live).not.toContain("•321")

      // Sơ đồ read-only của Admin: chỉ tên, không đuôi số (ADM-02/ADM-05).
      const adminHtml = renderToString(
        createElement(FloorCanvas, {
          zones: dummyZones,
          now: new Date("2026-11-09T19:30:00Z"),
          onTableClick: () => {},
          tables: [tA7, tB5],
          mode: "live",
          states,
          selectedIds: [],
          readOnly: true,
          hideGuestNames: false,
        } as any),
      )
      expect(adminHtml).toContain(">A7 - Mr Tùng</text>")
      expect(adminHtml).not.toContain("321")
      expect(adminHtml).not.toContain("777")
    })

    it("BR-03: shows seat number plus booked time in cell for booked Bar seat (e.g. Bar16 at 22:15)", () => {
      const bar16 = realTables.find((t) => t.kind === "BAR_SEAT" && t.seqNo === 16)!
      const states = new Map<number, FloorTableState>([
        [
          bar16.id,
          {
            tableId: bar16.id,
            state: "reserved",
            claim: {
              reservationId: 401,
              displayName: "Anh Tuấn",
              partySize: 2,
              startsAt: new Date("2026-11-09T15:15:00Z"), // 22:15 ICT
              tableIds: [bar16.id],
            },
          } as any,
        ],
      ])

      const html = renderCanvas({
        tables: [bar16],
        mode: "live",
        states,
        selectedIds: [],
      })

      expect(html).toContain(">16<")
      expect(html).toContain(">22:15<")
    })

    it("BR-04: empty table (e.g. B5, C1) shows its code only and no capacity text in cell", () => {
      const tB5 = realTables.find((t) => t.code === "B5")!
      const tC1 = realTables.find((t) => t.code === "C1")!
      const states = new Map<number, FloorTableState>([
        [tB5.id, { tableId: tB5.id, state: "free", claim: null } as any],
        [tC1.id, { tableId: tC1.id, state: "free", claim: null } as any],
      ])

      const html = renderCanvas({
        tables: [tB5, tC1],
        mode: "live",
        states,
        selectedIds: [],
      })

      expect(html).toContain(">B5<")
      expect(html).toContain(">C1<")
      expect(html).not.toContain("4 chỗ")
      expect(html).not.toContain("chỗ")
    })

    it("places TurnBadge at top-right, guest count at top-left, regular/new at bottom-left (never both), and VIP/pin/cake at bottom-right", () => {
      const tA3 = realTables.find((t) => t.code === "A3")!
      const hw = tA3.w / 2
      const hh = tA3.h / 2
      const geo = getTableCornerGeometry(tA3.w, tA3.h)
      const states = new Map<number, FloorTableState>([
        [
          tA3.id,
          {
            tableId: tA3.id,
            state: "seated",
            seatedTurnCount: 2,
            claim: {
              visitId: 105,
              displayName: "Sếp Tuấn",
              partySize: 4,
              flags: ["BIRTHDAY", "RETURNING", "NEW"],
              iconKeys: ["star", "pin"],
              tableIds: [tA3.id],
            },
          } as any,
        ],
      ])

      const resolved = resolveCellCornerIcons(states.get(tA3.id)!.claim)
      expect(resolved.topRight).toEqual([]) // the turn badge owns that corner
      expect(resolved.bottomLeft).toEqual(["fire"]) // RETURNING wins over NEW, never both
      expect(resolved.bottomRight).toEqual(["star", "pin", "cake"])

      const html = renderCanvas({
        tables: [tA3],
        mode: "live",
        states,
        selectedIds: [],
      })

      // Top-left count badge: number only (4)
      expect(html).toContain('data-testid="guest-count-badge"')
      expect(html).toContain(`transform="translate(${geo.guestBadge.centerXFor(4)} ${geo.guestBadge.y})"`)
      expect(html).toContain(">4<")

      // Bottom-left returning icon (and not new guest), using enlarged radius
      expect(html).toContain('data-icon="fire"')
      expect(html).not.toContain('data-icon="new"')
      expect(html).toContain(`transform="translate(${geo.bottomLeftIcons.x} ${geo.bottomLeftIcons.y})"`)
      // Bottom-right star, pin, cake icons
      expect(html).toContain("⭐")
      expect(html).toContain("📌")
      expect(html).toContain("🎂")
      expect(html).toContain(`transform="translate(${geo.bottomRightIcons.x} ${geo.bottomRightIcons.y})"`)
      expect(html).toContain(`r="${TABLE_ICON_RADIUS}"`)

      // TurnBadge at top-right corner with enlarged radius (never mid-right edge or bottom-left)
      expect(html).toContain('data-testid="turn-badge"')
      expect(html).toContain(`transform="translate(${geo.turnBadge.centerXFor(2)} ${geo.turnBadge.y})"`)
      expect(html).toContain(`r="${TURN_BADGE_RADIUS}"`)
      expect(html).not.toContain(`transform="translate(${hw} 0)"`)
      expect(html).not.toContain(`transform="translate(${-hw} ${hh})"`)
      expect(html).toContain(">2<")
    })

    it("keeps 2-digit guest count and 2-digit turn badge readable and inward-aligned without clipping or group duplication", () => {
      const tC4 = realTables.find((t) => t.code === "C4")!
      const tB5 = realTables.find((t) => t.code === "B5")!
      const tB6 = realTables.find((t) => t.code === "B6")!
      const bar1 = realTables.find((t) => t.kind === "BAR_SEAT" && t.seqNo === 1)!
      const geoC4 = getTableCornerGeometry(tC4.w, tC4.h)

      const group = { id: 109, symbolNo: 1, tableIds: [tB5.id, tB6.id] }
      const states = new Map<number, FloorTableState>([
        [
          tC4.id,
          {
            tableId: tC4.id,
            state: "seated",
            seatedTurnCount: 12,
            claim: {
              visitId: 401,
              displayName: "Anh Minh",
              partySize: 14,
              flags: ["NEW", "VIP", "DESIGNATED", "BIRTHDAY"],
              tableIds: [tC4.id],
            },
          } as any,
        ],
        [
          tB5.id,
          {
            tableId: tB5.id,
            state: "seated",
            seatedTurnCount: 3,
            claim: {
              visitId: 402,
              displayName: "Chị Hà",
              partySize: 10,
              tableIds: [tB5.id, tB6.id],
              groupId: 109,
              symbolNo: 1,
            },
          } as any,
        ],
        [
          tB6.id,
          {
            tableId: tB6.id,
            state: "seated",
            seatedTurnCount: 3,
            claim: {
              visitId: 402,
              displayName: "Chị Hà",
              partySize: 10,
              tableIds: [tB5.id, tB6.id],
              groupId: 109,
              symbolNo: 1,
            },
          } as any,
        ],
        [
          bar1.id,
          {
            tableId: bar1.id,
            state: "seated",
            seatedTurnCount: 4,
            claim: {
              visitId: 403,
              displayName: "Khách Bar",
              partySize: 2,
              flags: ["VIP"],
              tableIds: [bar1.id],
            },
          } as any,
        ],
      ])

      const html = renderCanvas({
        tables: [tC4, tB5, tB6, bar1],
        mode: "live",
        groups: [group],
        states,
        selectedIds: [],
      })

      expect(html).toContain(`transform="translate(${geoC4.guestBadge.centerXFor(14)} ${geoC4.guestBadge.y})"`)
      expect(html).toContain(`transform="translate(${geoC4.turnBadge.centerXFor(12)} ${geoC4.turnBadge.y})"`)
      expect(html).toContain(">14<")
      expect(html).toContain(">12<")
      // Group B5+B6 renders exactly one guest badge and one turn badge; Bar seat renders neither
      expect((html.match(/data-testid="guest-count-badge"/g) || []).length).toBe(2)
      expect((html.match(/data-testid="turn-badge"/g) || []).length).toBe(2)
    })

    it("removes all connectors, brackets, arcs, and link icons (K1 Section 2), showing relation via 3px border, single guest count badge and dashed rings", () => {
      const tB21 = realTables.find((t) => t.code === "B21")!
      const tB22 = realTables.find((t) => t.code === "B22")!
      const bar7 = realTables.find((t) => t.code === "BAR07")!
      const bar8 = realTables.find((t) => t.code === "BAR08")!
      const tA0 = realTables.find((t) => t.code === "A0")!
      const tC1 = realTables.find((t) => t.code === "C1")!

      expect(findGroupRepresentativeId([tB21, tB22])).toBe(tB21.id)
      expect(findGroupRepresentativeId([bar7, bar8])).toBe(bar7.id)
      expect(findGroupRepresentativeId([tA0, tC1])).toBe(tA0.id)

      const states = new Map<number, FloorTableState>([
        [
          tA0.id,
          {
            tableId: tA0.id,
            state: "seated",
            claim: {
              visitId: 301,
              displayName: "Anh Khoa",
              partySize: 6,
              flags: ["NEW"],
              tableIds: [tA0.id, tC1.id],
              groupId: 3,
            },
          } as any,
        ],
        [
          tC1.id,
          {
            tableId: tC1.id,
            state: "seated",
            claim: {
              visitId: 301,
              displayName: "Anh Khoa",
              partySize: 6,
              flags: ["NEW"],
              tableIds: [tA0.id, tC1.id],
              groupId: 3,
            },
          } as any,
        ],
      ])

      const htmlFar = renderCanvas({
        tables: [tA0, tC1],
        mode: "live",
        groups: [{ id: 3, symbolNo: 1, tableIds: [tA0.id, tC1.id] }],
        states,
        selectedIds: [tA0.id],
      })

      // K1 Section 2: No connector, curve, SVG path, long bracket or standalone link icon
      expect(htmlFar).not.toContain("data-group-bracket")
      expect(htmlFar).not.toContain("data-group-arc")
      expect(htmlFar).not.toContain('data-testid="group-link-icon"')
      expect(htmlFar).not.toContain("data-link-placement")

      // K1 Section 7: One guest count badge on the representative table, number only
      const badges = (htmlFar.match(/data-testid="guest-count-badge"/g) || []).length
      expect(badges).toBe(1)
      expect(htmlFar).toContain(">6<")

      // Both members get dashed selection ring when group member is tapped (K1 Section 4)
      const rings = (htmlFar.match(/data-selection-ring="1"/g) || []).length
      expect(rings).toBe(2)
      expect(htmlFar).toContain('stroke="#64748B"')

      // Corner flags still present
      expect(htmlFar).toContain('data-icon="new"')
    })
  })
})

describe("mỗi cụm đúng một khung viền trên sơ đồ", () => {
  // Sơ đồ nhận hai nguồn cho cùng một cụm: `groups[]` đọc từ bảng thành viên
  // cụm, còn `claim.tableIds` đọc từ bàn khách đang chiếm.
  const cum = (groupId: number, tableIds: number[], code: string) => ({ groupId, tableIds, code })

  it("ghép thêm bàn cho khách đang ngồi trên cụm chỉ còn một khung", () => {
    // Cụm LAYOUT B8+B6, khách được ghép thêm B5. `POST /visits/:id/merge`
    // dùng lại `group_id` nhưng không thêm thành viên vào cụm, nên hai danh
    // sách bàn lệch nhau mà vẫn là một cụm.
    const out = oneOutlinePerCluster([cum(393, [11, 12], "G04"), cum(393, [11, 12, 13], "G04")])
    expect(out).toHaveLength(1)
    expect(out[0].tableIds).toEqual([11, 12, 13])
    expect(out[0].code).toBe("G04")
  })

  it("khách về thì khung thu lại đúng cụm, không giữ bàn ghép tạm", () => {
    const out = oneOutlinePerCluster([cum(393, [11, 12], "G04")])
    expect(out).toHaveLength(1)
    expect(out[0].tableIds).toEqual([11, 12])
  })

  it("hai danh sách trùng nhau vẫn chỉ một khung", () => {
    const out = oneOutlinePerCluster([cum(393, [11, 12], "G04"), cum(393, [11, 12], "G04")])
    expect(out).toHaveLength(1)
  })

  it("hai cụm khác nhau vẫn ra hai khung", () => {
    const out = oneOutlinePerCluster([cum(393, [11, 12], "G04"), cum(394, [20, 21], "G06")])
    expect(out.map((o) => o.code)).toEqual(["G04", "G06"])
  })

  it("bằng số bàn thì giữ mã của cụm, không phải của claim", () => {
    // `groups[]` được đẩy vào trước, nên khi hai bên bằng nhau thì mã hiển
    // thị vẫn lấy từ cụm — giữ nguyên hành vi cũ.
    const out = oneOutlinePerCluster([cum(393, [11, 12], "G04"), cum(393, [11, 12], "KHONG-DUNG")])
    expect(out[0].code).toBe("G04")
  })

  it("cụm không suy ra được groupId thì vẫn khử trùng theo danh sách bàn", () => {
    const out = oneOutlinePerCluster([
      { groupId: null, tableIds: [11, 12], code: "G04" },
      { groupId: null, tableIds: [12, 11], code: "G04" },
      { groupId: null, tableIds: [20, 21], code: "G06" },
    ])
    expect(out).toHaveLength(2)
  })
})

describe("cluster outline & label collision clearance (F-02)", () => {
  it("finds a clear group label outside the usual slots when nearby tiles block them", () => {
    const points = [
      [74, 60, 46, 32],
      [123, 60, 46, 32],
      [27, 60, 22, 24],
      [168, 60, 22, 24],
      [59, 27, 42, 20],
      [100, 27, 42, 20],
      [141, 27, 42, 20],
      [59, 95, 42, 20],
      [100, 95, 42, 20],
      [141, 95, 42, 20],
    ]
    const tables = points.map(([x, y, w, h], i) => ({
      ...realTables[0],
      id: i + 1,
      x,
      y,
      w,
      h,
      kind: "TABLE" as const,
      seating: "none" as const,
    }))
    const [group] = computeClusterDecorations({
      tables,
      groups: [{ id: 7, version: 1, symbolNo: 7, tableIds: [1, 2] }],
      mode: "live",
      groupRepresentativeMap: new Map(),
      tableById: new Map(tables.map((table) => [table.id, table])),
    })
    expect(group.code).toBe("G07")
    expect(group.label).not.toBeNull()
    const { x, y, width, height } = group.label!
    expect(
      tables.every(
        (tile) =>
          x + width + 0.7 <= tile.x - tile.w / 2 - 1.5 ||
          x - 0.7 >= tile.x + tile.w / 2 + 1.5 ||
          y + height + 0.7 <= tile.y - tile.h / 2 - 1.5 ||
          y - 0.7 >= tile.y + tile.h / 2 + 1.5,
      ),
    ).toBe(true)
  })

  it("keeps stacked G02/G03 frames separated including 1.6-unit strokes and keeps code pills clear of guest-count badges and neighbouring cells", () => {
    const byCode = (code: string) => realTables.find((t) => t.code === code)!
    const tA6 = byCode("A6")
    const tA7 = byCode("A7")
    const tB6 = byCode("B6")
    const tB8 = byCode("B8")
    const tB11 = byCode("B11")
    const tB12 = byCode("B12")
    const tB21 = byCode("B21")
    const tB22 = byCode("B22")
    const bar5 = byCode("BAR05")
    const bar6 = byCode("BAR06")
    const bar10 = byCode("BAR10")
    const bar11 = byCode("BAR11")
    const bar12 = byCode("BAR12")
    const bar16 = byCode("BAR16")
    const bar17 = byCode("BAR17")

    const groups = [
      { id: 1, symbolNo: 1, displayCode: "G01", tableIds: [tA6.id, tA7.id] },
      { id: 2, symbolNo: 2, displayCode: "G02", tableIds: [tB11.id, tB12.id] },
      { id: 3, symbolNo: 3, displayCode: "G03", tableIds: [tB21.id, tB22.id] },
      { id: 4, symbolNo: 4, displayCode: "G04", tableIds: [tB6.id, tB8.id] },
      { id: 5, symbolNo: 5, displayCode: "G05", tableIds: [bar5.id, bar6.id] },
      { id: 6, symbolNo: 6, displayCode: "G06", tableIds: [bar10.id, bar11.id, bar12.id] },
      { id: 7, symbolNo: 7, displayCode: "G07", tableIds: [bar16.id, bar17.id] },
    ]

    const makeClaim = (tableIds: number[], partySize: number, symbolNo: number, flags: string[] = []) => ({
      displayName: "Khách Test",
      partySize,
      tableIds,
      groupId: symbolNo,
      symbolNo,
      groupDisplayCode: `G0${symbolNo}`,
      flags,
      startsAt: new Date("2026-11-17T15:30:00Z"),
    })

    const states = new Map<number, FloorTableState>([
      [tA6.id, { tableId: tA6.id, state: "reserved", claim: makeClaim([tA6.id, tA7.id], 6, 1) } as any],
      [tA7.id, { tableId: tA7.id, state: "reserved", claim: makeClaim([tA6.id, tA7.id], 6, 1) } as any],
      [
        tB11.id,
        {
          tableId: tB11.id,
          state: "seated",
          seatedTurnCount: 2,
          claim: makeClaim([tB11.id, tB12.id], 7, 2, ["RETURNING"]),
        } as any,
      ],
      [
        tB12.id,
        { tableId: tB12.id, state: "seated", claim: makeClaim([tB11.id, tB12.id], 7, 2, ["RETURNING"]) } as any,
      ],
      [
        tB21.id,
        {
          tableId: tB21.id,
          state: "reserved",
          claim: makeClaim([tB21.id, tB22.id], 8, 3, ["NEW", "VIP", "BIRTHDAY"]),
        } as any,
      ],
      [
        tB22.id,
        {
          tableId: tB22.id,
          state: "reserved",
          claim: makeClaim([tB21.id, tB22.id], 8, 3, ["NEW", "VIP", "BIRTHDAY"]),
        } as any,
      ],
      [tB6.id, { tableId: tB6.id, state: "seated", claim: makeClaim([tB6.id, tB8.id], 7, 4) } as any],
      [tB8.id, { tableId: tB8.id, state: "seated", claim: makeClaim([tB6.id, tB8.id], 7, 4) } as any],
    ])

    const tableById = new Map(realTables.map((t) => [t.id, t]))
    const repMap = new Map<number, boolean>()
    for (const g of groups) {
      const members = g.tableIds.map((id) => tableById.get(id)!)
      const repId = findGroupRepresentativeId(members)
      for (const id of g.tableIds) repMap.set(id, id === repId)
    }

    const decorations = computeClusterDecorations({
      tables: realTables,
      groups,
      states,
      mode: "live",
      groupRepresentativeMap: repMap,
      tableById,
    })

    const g02 = decorations.find((d) => d.code === "G02")!
    const g03 = decorations.find((d) => d.code === "G03")!
    expect(g02).toBeTruthy()
    expect(g03).toBeTruthy()

    // Stroke-inclusive vertical separation between G03 (B21/B22) and G02 (B11/B12)
    const g03BottomWithStroke = g03.y + g03.h + 0.8
    const g02TopWithStroke = g02.y - 0.8
    expect(g02TopWithStroke - g03BottomWithStroke).toBeGreaterThanOrEqual(0.8)

    // Every cluster pill is present, inside WALL_BOUNDS, clear of all tables, guest-count badges, and other outlines
    const overlaps = (
      a: { left: number; top: number; right: number; bottom: number },
      b: { left: number; top: number; right: number; bottom: number },
    ) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)

    const b21Boxes = getTableCornerObstacleBoxes(
      tB21,
      { claim: states.get(tB21.id)!.claim, isAnchor: true, hasActiveClaim: true, clusterPad: g03.pad },
      0,
    )
    const b11Boxes = getTableCornerObstacleBoxes(
      tB11,
      { claim: states.get(tB11.id)!.claim, turnCount: 2, isAnchor: true, hasActiveClaim: true, clusterPad: g02.pad },
      0,
    )

    for (const d of decorations) {
      expect(d.label).not.toBeNull()
      const pill = {
        left: d.label!.x - 0.7,
        top: d.label!.y - 0.7,
        right: d.label!.x + d.label!.width + 0.7,
        bottom: d.label!.y + d.label!.height + 0.7,
      }
      expect(pill.left).toBeGreaterThanOrEqual(WALL_BOUNDS.x)
      expect(pill.right).toBeLessThanOrEqual(WALL_BOUNDS.x + WALL_BOUNDS.w)
      expect(pill.top).toBeGreaterThanOrEqual(WALL_BOUNDS.y)
      expect(pill.bottom).toBeLessThanOrEqual(WALL_BOUNDS.y + WALL_BOUNDS.h)

      expect(overlaps(pill, b21Boxes.guestBadge!)).toBe(false)
      expect(overlaps(pill, b11Boxes.guestBadge!)).toBe(false)
      expect(overlaps(pill, b11Boxes.turnBadge!)).toBe(false)
      expect(overlaps(pill, b11Boxes.bottomLeftIcons!)).toBe(false)

      for (const t of realTables) {
        const cell = { left: t.x - t.w / 2, top: t.y - t.h / 2, right: t.x + t.w / 2, bottom: t.y + t.h / 2 }
        expect(overlaps(pill, cell)).toBe(false)
      }

      for (const other of decorations) {
        if (other.key === d.key) continue
        const otherOutline = {
          left: other.x - 0.8,
          top: other.y - 0.8,
          right: other.x + other.w + 0.8,
          bottom: other.y + other.h + 0.8,
        }
        expect(overlaps(pill, otherOutline)).toBe(false)
      }
    }
  })

  it("keeps worst-case 2-digit badges and all 4 corner icons clear of neighbours, each other, and venue walls on every table", () => {
    const overlaps = (
      a: { left: number; top: number; right: number; bottom: number },
      b: { left: number; top: number; right: number; bottom: number },
    ) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)

    const regularTables = realTables.filter((t) => t.kind !== "BAR_SEAT")
    const fullClaim = {
      partySize: 14,
      flags: ["RETURNING", "VIP", "DESIGNATED", "BIRTHDAY"],
    } as any

    const boxesByTable = regularTables.map((t) => {
      const boxes = getTableCornerObstacleBoxes(
        t,
        { claim: fullClaim, turnCount: 12, isAnchor: true, hasActiveClaim: true },
        0,
      )
      return {
        table: t,
        list: [boxes.guestBadge!, boxes.turnBadge!, boxes.bottomLeftIcons!, boxes.bottomRightIcons!],
        boxes,
      }
    })

    for (const entry of boxesByTable) {
      const { boxes, list } = entry
      // Within same table: no corner badge/icon overlaps another, and multi-icon step clears circle diameter + stroke
      const geo = getTableCornerGeometry(entry.table.w, entry.table.h)
      const rightR = geo.bottomRightIcons.radiusFor(3, 1)
      const rightStep = geo.bottomRightIcons.stepFor(3, 1)
      expect(rightStep).toBeGreaterThanOrEqual(rightR * 2 + geo.bottomRightIcons.strokeWidth)
      expect(overlaps(boxes.guestBadge!, boxes.turnBadge!)).toBe(false)
      expect(overlaps(boxes.bottomLeftIcons!, boxes.bottomRightIcons!)).toBe(false)
      expect(overlaps(boxes.guestBadge!, boxes.bottomLeftIcons!)).toBe(false)
      expect(overlaps(boxes.turnBadge!, boxes.bottomRightIcons!)).toBe(false)

      // Inside WALL_BOUNDS
      for (const b of list) {
        expect(b.left).toBeGreaterThanOrEqual(WALL_BOUNDS.x)
        expect(b.right).toBeLessThanOrEqual(WALL_BOUNDS.x + WALL_BOUNDS.w)
        expect(b.top).toBeGreaterThanOrEqual(WALL_BOUNDS.y)
        expect(b.bottom).toBeLessThanOrEqual(WALL_BOUNDS.y + WALL_BOUNDS.h)
      }

      // Against every other table cell and its corner badges/icons
      for (const other of realTables) {
        if (other.id === entry.table.id) continue
        const otherCell = {
          left: other.x - other.w / 2,
          top: other.y - other.h / 2,
          right: other.x + other.w / 2,
          bottom: other.y + other.h / 2,
        }
        for (const b of list) {
          expect(overlaps(b, otherCell)).toBe(false)
        }
      }

      for (const otherEntry of boxesByTable) {
        if (otherEntry.table.id === entry.table.id) continue
        for (const b1 of list) {
          for (const b2 of otherEntry.list) {
            expect(overlaps(b1, b2)).toBe(false)
          }
        }
      }
    }
  })

  it("avoids top-right TurnBadge when placing G03 and G04 cluster labels above representative tables", () => {
    const byCode = (code: string) => realTables.find((t) => t.code === code)!
    const tB21 = byCode("B21")
    const tB22 = byCode("B22")
    const tB6 = byCode("B6")
    const tB8 = byCode("B8")
    const groups = [
      { id: 3, symbolNo: 3, displayCode: "G03", tableIds: [tB21.id, tB22.id] },
      { id: 4, symbolNo: 4, displayCode: "G04", tableIds: [tB6.id, tB8.id] },
    ]
    const states = new Map<number, FloorTableState>([
      [
        tB21.id,
        {
          tableId: tB21.id,
          state: "seated",
          seatedTurnCount: 11,
          claim: { displayName: "A", partySize: 8, tableIds: [tB21.id, tB22.id], groupId: 3, symbolNo: 3 },
        } as any,
      ],
      [
        tB6.id,
        {
          tableId: tB6.id,
          state: "seated",
          seatedTurnCount: 2,
          claim: { displayName: "B", partySize: 7, tableIds: [tB6.id, tB8.id], groupId: 4, symbolNo: 4 },
        } as any,
      ],
    ])
    states.set(tB22.id, { ...states.get(tB21.id)!, tableId: tB22.id })
    states.set(tB8.id, { ...states.get(tB6.id)!, tableId: tB8.id })
    const tableById = new Map(realTables.map((t) => [t.id, t]))
    const repMap = new Map<number, boolean>([
      [tB21.id, true],
      [tB22.id, false],
      [tB6.id, true],
      [tB8.id, false],
    ])
    const decorations = computeClusterDecorations({
      tables: realTables,
      groups,
      states,
      mode: "live",
      groupRepresentativeMap: repMap,
      tableById,
    })

    const overlaps = (
      a: { left: number; top: number; right: number; bottom: number },
      b: { left: number; top: number; right: number; bottom: number },
    ) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)

    const g03 = decorations.find((d) => d.code === "G03")!
    const g04 = decorations.find((d) => d.code === "G04")!
    const b21Turn = getTableCornerObstacleBoxes(
      tB21,
      { turnCount: 11, isAnchor: true, hasActiveClaim: true, clusterPad: g03.pad },
      0,
    ).turnBadge!
    const b6Turn = getTableCornerObstacleBoxes(
      tB6,
      { turnCount: 2, isAnchor: true, hasActiveClaim: true, clusterPad: g04.pad },
      0,
    ).turnBadge!
    const toPill = (d: typeof g03) => ({
      left: d.label!.x - 0.7,
      top: d.label!.y - 0.7,
      right: d.label!.x + d.label!.width + 0.7,
      bottom: d.label!.y + d.label!.height + 0.7,
    })
    expect(overlaps(toPill(g03), b21Turn)).toBe(false)
    expect(overlaps(toPill(g04), b6Turn)).toBe(false)
  })
})

describe("05/12/2026 (a Hưng): ô bàn không bao giờ ghi tên trạng thái", () => {
  it("giữ / quá hạn / tới muộn / sắp tới / sơ cua / ngưng chỉ thể hiện bằng màu và viền", () => {
    const pick = (code: string) => realTables.find((t) => t.code === code)!
    const [a1, a2, a3, a4, a5, b5] = ["A1", "A2", "A3", "A4", "A5", "B5"].map(pick)
    const states = new Map<number, FloorTableState>([
      [
        a1.id,
        {
          tableId: a1.id,
          state: "hold",
          claim: { waitlistEntryId: 1, displayName: "Chờ", partySize: 2, tableIds: [a1.id], startsAt: new Date() },
        } as any,
      ],
      [
        a2.id,
        {
          tableId: a2.id,
          state: "hold_overdue",
          claim: { waitlistEntryId: 2, displayName: "Chờ 2", partySize: 2, tableIds: [a2.id], startsAt: new Date() },
        } as any,
      ],
      [
        a3.id,
        {
          tableId: a3.id,
          state: "late",
          claim: {
            reservationId: 3,
            displayName: "Muộn",
            partySize: 2,
            tableIds: [a3.id],
            startsAt: new Date("2026-11-09T14:00:00Z"),
          },
        } as any,
      ],
      [
        a4.id,
        {
          tableId: a4.id,
          state: "upcoming",
          claim: {
            reservationId: 4,
            displayName: "Sắp",
            partySize: 2,
            tableIds: [a4.id],
            startsAt: new Date("2026-11-09T14:30:00Z"),
          },
        } as any,
      ],
      [a5.id, { tableId: a5.id, state: "oos", claim: null } as any],
      [b5.id, { tableId: b5.id, state: "spare", claim: null } as any],
    ])
    const html = renderCanvas({ tables: [a1, a2, a3, a4, a5, b5], mode: "live", states, selectedIds: [] })
    const cellTexts = [...html.matchAll(/data-cell-label="(?:primary|sub|code)"[^>]*>([^<]*)</g)].map((m) => m[1])
    for (const word of ["giữ", "quá hạn", "Tới muộn", "Sắp tới", "sơ cua", "ngưng", "Đã đặt", "Trống"]) {
      expect(cellTexts.join(" | ")).not.toContain(word)
    }
    expect(cellTexts).toContain("A5")
    expect(cellTexts).toContain("B5")
  })
})

describe("ReadOnlyFloorMap and FloorCanvas readOnly mode", () => {
  it("renders full spatial layout (C/B/A, 21 bar seats, A10 spare, groups, Lối vào) without any interactive button roles or write handlers", () => {
    const tA6 = realTables.find((t) => t.code === "A6")!
    const tA7 = realTables.find((t) => t.code === "A7")!
    const bar5 = realTables.find((t) => t.code === "BAR05")!
    const bar6 = realTables.find((t) => t.code === "BAR06")!

    const states = new Map<number, FloorTableState>([
      [
        tA6.id,
        {
          tableId: tA6.id,
          state: "seated",
          seatedTurnCount: 2,
          staleFromPreviousDay: false,
          claim: {
            kind: "visit",
            visitId: 101,
            reservationId: null,
            waitlistEntryId: null,
            holdId: null,
            displayName: "Phạm Quốc Khoa",
            honorific: "MR",
            phoneLast3: "888",
            partySize: 6,
            startsAt: new Date("2026-11-18T20:55:00+07:00"),
            deadlineAt: null,
            paid: false,
            origin: "RESERVATION",
            tableIds: [tA6.id, tA7.id],
            groupId: 1,
            symbolNo: 1,
            groupDisplayCode: "G01",
            flags: ["RETURNING", "VIP"],
            warning: null,
            minutesLate: 0,
            sourceCode: null,
            note: null,
            version: 1,
          },
        },
      ],
      [
        tA7.id,
        {
          tableId: tA7.id,
          state: "seated",
          seatedTurnCount: 2,
          staleFromPreviousDay: false,
          claim: {
            kind: "visit",
            visitId: 101,
            reservationId: null,
            waitlistEntryId: null,
            holdId: null,
            displayName: "Phạm Quốc Khoa",
            honorific: "MR",
            phoneLast3: "888",
            partySize: 6,
            startsAt: new Date("2026-11-18T20:55:00+07:00"),
            deadlineAt: null,
            paid: false,
            origin: "RESERVATION",
            tableIds: [tA6.id, tA7.id],
            groupId: 1,
            symbolNo: 1,
            groupDisplayCode: "G01",
            flags: ["RETURNING", "VIP"],
            warning: null,
            minutesLate: 0,
            sourceCode: null,
            note: null,
            version: 1,
          },
        },
      ],
      [
        bar5.id,
        {
          tableId: bar5.id,
          state: "seated",
          staleFromPreviousDay: false,
          claim: {
            kind: "visit",
            visitId: 202,
            reservationId: 303,
            waitlistEntryId: null,
            holdId: null,
            displayName: "Dương Quốc Long",
            phoneLast3: "777",
            partySize: 2,
            startsAt: new Date("2026-11-18T20:00:00+07:00"),
            reservedExpectedAt: new Date("2026-11-18T20:00:00+07:00"),
            deadlineAt: null,
            paid: false,
            origin: "RESERVATION",
            tableIds: [bar5.id, bar6.id],
            groupId: 2,
            symbolNo: 2,
            groupDisplayCode: "G02",
            flags: ["VIP"],
            warning: null,
            minutesLate: 0,
            sourceCode: null,
            note: null,
            version: 1,
          },
        },
      ],
      [
        bar6.id,
        {
          tableId: bar6.id,
          state: "seated",
          staleFromPreviousDay: false,
          claim: {
            kind: "visit",
            visitId: 202,
            reservationId: 303,
            waitlistEntryId: null,
            holdId: null,
            displayName: "Dương Quốc Long",
            phoneLast3: "777",
            partySize: 2,
            startsAt: new Date("2026-11-18T20:00:00+07:00"),
            reservedExpectedAt: new Date("2026-11-18T20:00:00+07:00"),
            deadlineAt: null,
            paid: false,
            origin: "RESERVATION",
            tableIds: [bar5.id, bar6.id],
            groupId: 2,
            symbolNo: 2,
            groupDisplayCode: "G02",
            flags: ["VIP"],
            warning: null,
            minutesLate: 0,
            sourceCode: null,
            note: null,
            version: 1,
          },
        },
      ],
    ])

    const renderReadOnly = (canViewGuestNames: boolean) =>
      renderToString(
        createElement(ReadOnlyFloorMap, {
          tables: realTables,
          zones: dummyZones,
          states,
          groups: [
            { id: 1, displayCode: "G01", symbolNo: 1, tableIds: [tA6.id, tA7.id] },
            { id: 2, displayCode: "G02", symbolNo: 2, tableIds: [bar5.id, bar6.id] },
          ],
          now: new Date("2026-11-18T21:15:00+07:00"),
          canViewGuestNames,
        }),
      )

    // 1. Permitted (customer.view_masked): shows guest names on tiles, BarGuestList & ARIA, zero buttons/phones
    const htmlWithNames = renderReadOnly(true)
    expect(htmlWithNames).toContain('data-readonly="true"')
    expect(htmlWithNames).toContain("Khu C")
    expect(htmlWithNames).toContain("Khu B")
    expect(htmlWithNames).toContain("Khu A")
    // a Luân 05/12/2026: dải "QUẦY BAR" bỏ khỏi sơ đồ, chỗ đó trả cho danh sách tên khách.
    expect(htmlWithNames).not.toContain("QUẦY BAR")
    expect(htmlWithNames).toContain("LỐI VÀO")
    expect(htmlWithNames).toContain("A10")
    expect(htmlWithNames).toContain("sơ cua")
    expect(htmlWithNames).toContain("G01")
    expect(htmlWithNames).toContain("G02")
    expect(htmlWithNames).toContain("Khách quầy bar")
    expect(htmlWithNames).toContain("Phạm Quốc Khoa")
    expect(htmlWithNames).toContain("Dương Quốc Long")
    expect(htmlWithNames).not.toContain('role="button"')
    expect(htmlWithNames).not.toContain("<button")
    expect(htmlWithNames).not.toContain("aria-pressed")
    expect(htmlWithNames).not.toContain("data-mobile-waitlist-marker")
    expect(htmlWithNames).not.toContain("888")
    expect(htmlWithNames).not.toContain("777")

    // 2. Revoked/absent (canViewGuestNames=false): omits guest names everywhere without mutating cache or faking Walk-in
    const htmlRedacted = renderReadOnly(false)
    expect(htmlRedacted).toContain('data-readonly="true"')
    expect(htmlRedacted).toContain("G01")
    expect(htmlRedacted).toContain("G02")
    expect(htmlRedacted).not.toContain('role="button"')
    expect(htmlRedacted).not.toContain("<button")
    expect(htmlRedacted).not.toContain("Phạm Quốc Khoa")
    expect(htmlRedacted).not.toContain("Dương Quốc Long")
    expect(htmlRedacted).not.toContain("Khách Walk-in")
    // Source claim objects were never mutated
    expect(states.get(tA6.id)?.claim?.displayName).toBe("Phạm Quốc Khoa")
    expect(states.get(bar5.id)?.claim?.displayName).toBe("Dương Quốc Long")
  })

  it("keeps corner badges/icons strictly inside grouped outline inner strokes (including rx corners) for G01-G04, G08 (C4+C5), and occupied C1 stress", () => {
    const byCode = (code: string) => realTables.find((t) => t.code === code)!
    const tA3 = byCode("A3")
    const tA6 = byCode("A6")
    const tA7 = byCode("A7")
    const tB6 = byCode("B6")
    const tB8 = byCode("B8")
    const tB11 = byCode("B11")
    const tB12 = byCode("B12")
    const tB21 = byCode("B21")
    const tB22 = byCode("B22")
    const tC4 = byCode("C4")
    const tC5 = byCode("C5")
    const tC1 = byCode("C1")

    const groups = [
      { id: 1, symbolNo: 1, displayCode: "G01", tableIds: [tA6.id, tA7.id] },
      { id: 2, symbolNo: 2, displayCode: "G02", tableIds: [tB11.id, tB12.id] },
      { id: 3, symbolNo: 3, displayCode: "G03", tableIds: [tB21.id, tB22.id] },
      { id: 4, symbolNo: 4, displayCode: "G04", tableIds: [tB6.id, tB8.id] },
      { id: 8, symbolNo: 8, displayCode: "G08", tableIds: [tC4.id, tC5.id] },
    ]

    const makeStressClaim = (tableIds: number[], symbolNo: number | null) => ({
      displayName: "Khách Stress",
      partySize: 14,
      tableIds,
      groupId: symbolNo,
      symbolNo,
      groupDisplayCode: symbolNo ? `G0${symbolNo}` : null,
      flags: ["RETURNING", "VIP", "DESIGNATED", "BIRTHDAY"],
      startsAt: new Date("2026-11-18T14:00:00Z"),
    })

    const states = new Map<number, FloorTableState>([
      [
        tA3.id,
        {
          tableId: tA3.id,
          state: "seated",
          seatedTurnCount: 2,
          claim: {
            displayName: "Hưng",
            partySize: 4,
            tableIds: [tA3.id],
            groupId: null,
            symbolNo: null,
            flags: ["RETURNING"],
            startsAt: new Date("2026-11-18T14:00:00Z"),
          },
        } as any,
      ],
      [
        tA6.id,
        { tableId: tA6.id, state: "seated", seatedTurnCount: 12, claim: makeStressClaim([tA6.id, tA7.id], 1) } as any,
      ],
      [
        tA7.id,
        { tableId: tA7.id, state: "seated", seatedTurnCount: 12, claim: makeStressClaim([tA6.id, tA7.id], 1) } as any,
      ],
      [
        tB11.id,
        {
          tableId: tB11.id,
          state: "seated",
          seatedTurnCount: 12,
          claim: makeStressClaim([tB11.id, tB12.id], 2),
        } as any,
      ],
      [
        tB12.id,
        {
          tableId: tB12.id,
          state: "seated",
          seatedTurnCount: 12,
          claim: makeStressClaim([tB11.id, tB12.id], 2),
        } as any,
      ],
      [
        tB21.id,
        {
          tableId: tB21.id,
          state: "reserved",
          seatedTurnCount: 12,
          claim: makeStressClaim([tB21.id, tB22.id], 3),
        } as any,
      ],
      [
        tB22.id,
        {
          tableId: tB22.id,
          state: "reserved",
          seatedTurnCount: 12,
          claim: makeStressClaim([tB21.id, tB22.id], 3),
        } as any,
      ],
      [
        tB6.id,
        { tableId: tB6.id, state: "seated", seatedTurnCount: 12, claim: makeStressClaim([tB6.id, tB8.id], 4) } as any,
      ],
      [
        tB8.id,
        { tableId: tB8.id, state: "seated", seatedTurnCount: 12, claim: makeStressClaim([tB6.id, tB8.id], 4) } as any,
      ],
      [
        tC4.id,
        { tableId: tC4.id, state: "seated", seatedTurnCount: 12, claim: makeStressClaim([tC4.id, tC5.id], 8) } as any,
      ],
      [
        tC5.id,
        { tableId: tC5.id, state: "seated", seatedTurnCount: 12, claim: makeStressClaim([tC4.id, tC5.id], 8) } as any,
      ],
      [
        tC1.id,
        { tableId: tC1.id, state: "seated", seatedTurnCount: 12, claim: makeStressClaim([tC1.id], null) } as any,
      ],
    ])

    const tableById = new Map(realTables.map((t) => [t.id, t]))
    const repMap = new Map<number, boolean>([
      [tA3.id, true],
      [tC1.id, true],
    ])
    for (const g of groups) {
      const members = g.tableIds.map((id) => tableById.get(id)!)
      const repId = findGroupRepresentativeId(members)
      for (const id of g.tableIds) repMap.set(id, id === repId)
    }

    const decorations = computeClusterDecorations({
      tables: realTables,
      groups,
      states,
      mode: "live",
      groupRepresentativeMap: repMap,
      tableById,
    })

    const sampleBoxPerimeter = (box: { left: number; top: number; right: number; bottom: number }) => {
      const r = (box.bottom - box.top) / 2
      const leftCapX = box.left + r
      const rightCapX = box.right - r
      const capY = (box.top + box.bottom) / 2
      const pts: [number, number][] = []
      for (let i = 0; i <= 16; i++) {
        const aLeft = Math.PI / 2 + (i / 16) * Math.PI
        pts.push([leftCapX + Math.cos(aLeft) * r, capY + Math.sin(aLeft) * r])
        const aRight = -Math.PI / 2 + (i / 16) * Math.PI
        pts.push([rightCapX + Math.cos(aRight) * r, capY + Math.sin(aRight) * r])
      }
      for (let i = 0; i <= 8; i++) {
        const x = leftCapX + ((rightCapX - leftCapX) * i) / 8
        pts.push([x, box.top], [x, box.bottom])
      }
      return pts
    }

    const signedDistRoundedRect = (px: number, py: number, c: (typeof decorations)[number], strokeOffset: number) => {
      const left = c.x - strokeOffset
      const top = c.y - strokeOffset
      const right = c.x + c.w + strokeOffset
      const bottom = c.y + c.h + strokeOffset
      const rx = Math.max(0, c.rx + strokeOffset)
      const cx = (left + right) / 2
      const cy = (top + bottom) / 2
      const halfW = (right - left) / 2 - rx
      const halfH = (bottom - top) / 2 - rx
      const dx = Math.abs(px - cx) - halfW
      const dy = Math.abs(py - cy) - halfH
      return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - rx
    }

    // Exact signed distance from actual painted pill/circle perimeter to cluster outline inner stroke
    const minClearanceInsideRoundedRect = (
      box: { left: number; top: number; right: number; bottom: number },
      c: (typeof decorations)[number],
    ) => Math.min(...sampleBoxPerimeter(box).map(([px, py]) => -signedDistRoundedRect(px, py, c, -0.8)))

    const minClearanceOutsideRoundedRect = (
      box: { left: number; top: number; right: number; bottom: number },
      c: (typeof decorations)[number],
    ) => Math.min(...sampleBoxPerimeter(box).map(([px, py]) => signedDistRoundedRect(px, py, c, 0.8)))

    for (const c of decorations) {
      for (const id of c.memberIds) {
        if (!repMap.get(id)) continue
        const t = tableById.get(id)!
        const boxes = getTableCornerObstacleBoxes(
          t,
          { claim: states.get(id)!.claim, turnCount: 12, isAnchor: true, hasActiveClaim: true, clusterPad: c.pad },
          0,
        )
        for (const box of [boxes.guestBadge, boxes.turnBadge, boxes.bottomLeftIcons, boxes.bottomRightIcons]) {
          expect(box).not.toBeNull()
          const clearance = minClearanceInsideRoundedRect(box!, c)
          expect(clearance).toBeGreaterThanOrEqual(0.25)
        }
      }
    }

    // BDG-02: adjacent non-member C1 badges/icons remain strictly outside G08 (C4+C5) outer stroke
    const g08 = decorations.find((d) => d.code === "G08")!
    const g02 = decorations.find((d) => d.code === "G02")!
    const g03 = decorations.find((d) => d.code === "G03")!
    expect(g02.y - 0.8 - (g03.y + g03.h + 0.8)).toBeGreaterThanOrEqual(1.0)

    const c1Boxes = getTableCornerObstacleBoxes(
      tC1,
      { claim: states.get(tC1.id)!.claim, turnCount: 12, isAnchor: true, hasActiveClaim: true },
      0,
    )
    for (const box of [c1Boxes.guestBadge, c1Boxes.turnBadge, c1Boxes.bottomLeftIcons, c1Boxes.bottomRightIcons]) {
      expect(box).not.toBeNull()
      expect(minClearanceOutsideRoundedRect(box!, g08)).toBeGreaterThanOrEqual(0.25)
    }

    // G08 pill label also clears C1's guest-count badge and corner icons
    const g08Pill = {
      left: g08.label!.x - 0.7,
      top: g08.label!.y - 0.7,
      right: g08.label!.x + g08.label!.width + 0.7,
      bottom: g08.label!.y + g08.label!.height + 0.7,
    }
    const overlaps = (
      a: { left: number; top: number; right: number; bottom: number },
      b: { left: number; top: number; right: number; bottom: number },
    ) => !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top)
    expect(overlaps(g08Pill, c1Boxes.guestBadge!)).toBe(false)
    expect(overlaps(g08Pill, c1Boxes.bottomLeftIcons!)).toBe(false)

    // Ungrouped A3 turn-2 geometry remains unchanged
    const a3Geo = getTableCornerGeometry(tA3.w, tA3.h)
    expect(a3Geo.turnBadge.r).toBe(5.5)
    expect(a3Geo.turnBadge.y).toBe(-tA3.h / 2 + 3.1)
  })

  it("suppresses phone-shaped guest names (ASCII, full-width, non-ASCII Unicode, mixed, spaced) across every Admin ReadOnlyFloorMap surface", () => {
    const tA1 = realTables.find((t) => t.code === "A1")!
    const tA3 = realTables.find((t) => t.code === "A3")!
    const tA4 = realTables.find((t) => t.code === "A4")!
    const tA5 = realTables.find((t) => t.code === "A5")!
    const tA6 = realTables.find((t) => t.code === "A6")!
    const bar1 = realTables.find((t) => t.code === "BAR01")!
    const bar2 = realTables.find((t) => t.code === "BAR02")!
    const bar3 = realTables.find((t) => t.code === "BAR03")!
    const bar4 = realTables.find((t) => t.code === "BAR04")!

    const mkClaim = (tableIds: number[], displayName: string, kind: "visit" | "reservation" = "visit") => ({
      kind,
      visitId: kind === "visit" ? tableIds[0] * 10 : null,
      reservationId: kind === "reservation" ? tableIds[0] * 10 : null,
      waitlistEntryId: null,
      holdId: null,
      displayName,
      phoneLast3: "567",
      partySize: 2,
      startsAt: new Date("2026-11-18T20:15:00+07:00"),
      deadlineAt: null,
      paid: false,
      origin: "RESERVATION" as const,
      tableIds,
      groupId: null,
      symbolNo: null,
      flags: [],
      warning: null,
      minutesLate: 0,
      sourceCode: null,
      note: null,
      version: 1,
    })

    const states = new Map<number, FloorTableState>([
      [
        tA1.id,
        { tableId: tA1.id, state: "seated", staleFromPreviousDay: false, claim: mkClaim([tA1.id], "٠٩٠١٢٣٤٥٦٧") },
      ],
      [
        tA3.id,
        {
          tableId: tA3.id,
          state: "seated",
          staleFromPreviousDay: false,
          claim: mkClaim([tA3.id], "０９０１２３４５６７"),
        },
      ],
      [
        tA4.id,
        {
          tableId: tA4.id,
          state: "reserved",
          staleFromPreviousDay: false,
          claim: mkClaim([tA4.id], "Khách ０９０ １２３ ４５６７", "reservation"),
        },
      ],
      [
        tA5.id,
        { tableId: tA5.id, state: "seated", staleFromPreviousDay: false, claim: mkClaim([tA5.id], "090 １２３ 4567") },
      ],
      [
        tA6.id,
        { tableId: tA6.id, state: "seated", staleFromPreviousDay: false, claim: mkClaim([tA6.id], "Phạm Quốc Khoa") },
      ],
      [
        bar1.id,
        {
          tableId: bar1.id,
          state: "seated",
          staleFromPreviousDay: false,
          claim: mkClaim([bar1.id], "０９１２３４５６７８"),
        },
      ],
      [
        bar2.id,
        {
          tableId: bar2.id,
          state: "seated",
          staleFromPreviousDay: false,
          claim: mkClaim([bar2.id], "（＋８４）９１２－３４５－６７８"),
        },
      ],
      [
        bar3.id,
        {
          tableId: bar3.id,
          state: "seated",
          staleFromPreviousDay: false,
          claim: mkClaim([bar3.id], "Nguyễn 090 １２３ 4567"),
        },
      ],
      [
        bar4.id,
        {
          tableId: bar4.id,
          state: "seated",
          staleFromPreviousDay: false,
          claim: mkClaim([bar4.id], "Dương Quốc Long"),
        },
      ],
    ])

    const htmlMasked = renderToString(
      createElement(ReadOnlyFloorMap, {
        tables: realTables,
        zones: dummyZones,
        states,
        groups: [],
        now: new Date("2026-11-18T21:15:00+07:00"),
        canViewGuestNames: true,
      }),
    )
    expect(htmlMasked).toContain("Phạm Quốc Khoa")
    expect(htmlMasked).toContain("Dương Quốc Long")
    for (const leaked of [
      "٠٩٠١٢٣٤٥٦٧",
      "０９０１２３４５６７",
      "０９０ １２３ ４５６７",
      "090 １２３ 4567",
      "０９１２３４５６７８",
      "９１２－３４５－６７８",
      "Nguyễn 090",
    ]) {
      expect(htmlMasked).not.toContain(leaked)
    }
    expect(htmlMasked).not.toContain('href="tel:')

    const htmlNoName = renderToString(
      createElement(ReadOnlyFloorMap, {
        tables: realTables,
        zones: dummyZones,
        states,
        groups: [],
        now: new Date("2026-11-18T21:15:00+07:00"),
        canViewGuestNames: false,
      }),
    )
    expect(htmlNoName).not.toContain("Phạm Quốc Khoa")
    expect(htmlNoName).not.toContain("Dương Quốc Long")
    expect(htmlNoName).not.toContain("０９０１２３４５６７")
    expect(htmlNoName).not.toContain("０９１２３４５６７８")
    expect(htmlNoName).not.toContain("Khách Walk-in")
  })

  it("ADM-05: BarGuestList preserves real Reception names while Admin readOnly suppresses Unicode phone variants on direct and table-derived rows", () => {
    const directRows = [
      {
        bookingKey: "r1",
        seatNumbers: [1],
        seatsLabel: "Bar1",
        time: "20:00",
        seatedTime: null,
        partySize: 2,
        guestName: "Nguyễn (090 123 4567)",
        phoneLast3: null,
        state: "reserved" as const,
        icons: {},
      },
      {
        bookingKey: "r2",
        seatNumbers: [2],
        seatsLabel: "Bar2",
        time: "20:30",
        seatedTime: null,
        partySize: 2,
        guestName: "Nguyễn 18-11-2026",
        phoneLast3: null,
        state: "reserved" as const,
        icons: {},
      },
      {
        bookingKey: "r3",
        seatNumbers: [3],
        seatsLabel: "Bar3",
        time: "21:00",
        seatedTime: null,
        partySize: 2,
        guestName: "０９１２３４５６７８",
        phoneLast3: null,
        state: "seated" as const,
        icons: {},
      },
      {
        bookingKey: "r4",
        seatNumbers: [4],
        seatsLabel: "Bar4",
        time: "21:15",
        seatedTime: null,
        partySize: 2,
        guestName: "Dương Quốc Long",
        phoneLast3: null,
        state: "seated" as const,
        icons: {},
      },
    ]

    const receptionHtml = renderToString(createElement(BarGuestList, { rows: directRows, as: "html", readOnly: false }))
    expect(receptionHtml).toContain("Nguyễn (090 123 4567)")
    expect(receptionHtml).toContain("Nguyễn 18-11-2026")
    expect(receptionHtml).toContain("Dương Quốc Long")

    const adminHtml = renderToString(createElement(BarGuestList, { rows: directRows, as: "html", readOnly: true }))
    expect(adminHtml).toContain("Dương Quốc Long")
    expect(adminHtml).toContain("Nguyễn 18-11-2026")
    expect(adminHtml).not.toContain("Nguyễn (090 123 4567)")
    expect(adminHtml).not.toContain("０９１２３４５６７８")

    const adminRedactedHtml = renderToString(
      createElement(BarGuestList, { rows: directRows, as: "html", readOnly: true, hideGuestNames: true }),
    )
    expect(adminRedactedHtml).not.toContain("Dương Quốc Long")
    expect(adminRedactedHtml).not.toContain("Nguyễn 18-11-2026")
    expect(adminRedactedHtml).not.toContain("Nguyễn (090 123 4567)")
    expect(adminRedactedHtml).not.toContain("０９１２３４５６７８")
  })

  it("ADM-02 round 4: redacts >=9-digit guest strings across every Admin surface while preserving <9-digit names per permission and leaving Reception unaffected", () => {
    const phoneVariants: Array<{ label: string; name: string }> = [
      // Unicode dot look-alikes (U+00B7, U+2022, U+2024, U+2027, U+30FB, U+FF65, U+2E31, U+2E33, U+06D4, U+22EF)
      { label: "U+00B7 middle dot", name: "0912\u00B7345\u00B7678" },
      { label: "U+2022 bullet", name: "Oanh 090\u2022123\u20224567" },
      { label: "U+2024 one dot leader", name: "Lan 090\u2024123\u20244567" },
      { label: "U+2027 hyphenation point", name: "Hoa 090\u2027123\u20274567" },
      { label: "U+30FB katakana middle dot", name: "Tâm 090\u30FB123\u30FB4567" },
      { label: "U+FF65 halfwidth middle dot", name: "Yến 090\uFF65123\uFF654567" },
      { label: "U+2E31 word separator dot + fw/Arabic", name: "Mai ０９０\u2E31١٢٣\u2E314567" },
      { label: "U+2E33 raised dot", name: "Sơn 090\u2E33123\u2E334567" },
      { label: "U+06D4 Arabic full stop", name: "Phương 090\u06D4123\u06D44567" },
      { label: "U+22EF midline ellipsis", name: "Trang 090\u22EF123\u22EF4567" },
      // U+2212 and other dashes
      { label: "U+2212 minus + Arabic-Indic", name: "Mai ０９０\u2212١٢٣\u22124567" },
      { label: "U+2212 mixed Thai + fw", name: "Vy ๐๙๑\u2212２３４\u2212٥٦٧٨" },
      { label: "U+2010 hyphen", name: "An 090\u2010123\u20104567" },
      { label: "U+2013 en-dash", name: "Dũng 090\u2013123\u20134567" },
      { label: "U+2014 em-dash", name: "Em 090\u2014123\u20144567" },
      { label: "U+2043 hyphen-bullet", name: "Hà 090\u2043123\u20434567" },
      { label: "U+02D7 modifier minus", name: "Huy 090\u02D7123\u02D74567" },
      { label: "U+FF0D fw-hyphen", name: "Minh 090\uFF0D123\uFF0D4567" },
      // NBSP / thin spaces
      { label: "NBSP+thin-space", name: "Ngọc 090\u00A0123\u20094567" },
      { label: "NNBSP+hair-space", name: "Quân 090\u202F123\u200A4567" },
      // Slashes and brackets
      { label: "slashes", name: "Khang 090/123/4567" },
      { label: "backslashes", name: "Kiên 090\\123\\4567" },
      { label: "brackets", name: "Bảo (090)[123]{4567}" },
      { label: "fullwidth brackets", name: "Tuấn （０９０）１２３－４５６７" },
      // Full-width, Arabic-Indic, mixed letters+digits
      { label: "full-width digits", name: "０９０１２３４５６７" },
      { label: "Arabic-Indic digits", name: "٠٩٠١٢٣٤٥٦٧" },
      { label: "mixed letters+digits", name: "A0B9C0D1E2F3G4H5I6" },
      { label: "9-digit mixed boundary", name: "Khách 0a9b0c1d2e3f4g5h6" },
    ]

    const tA3 = realTables.find((t) => t.code === "A3")!
    const bar1 = realTables.find((t) => t.code === "BAR01")!
    const mkClaim = (tableIds: number[], displayName: string) => ({
      kind: "visit" as const,
      visitId: tableIds[0] * 10,
      reservationId: null,
      waitlistEntryId: null,
      holdId: null,
      displayName,
      phoneLast3: "567",
      partySize: 2,
      startsAt: new Date("2026-11-18T20:15:00+07:00"),
      deadlineAt: null,
      paid: false,
      origin: "RESERVATION" as const,
      tableIds,
      groupId: null,
      symbolNo: null,
      flags: [],
      warning: null,
      minutesLate: 0,
      sourceCode: null,
      note: null,
      version: 1,
    })

    for (const { label, name } of phoneVariants) {
      const states = new Map<number, FloorTableState>([
        [tA3.id, { tableId: tA3.id, state: "seated", staleFromPreviousDay: false, claim: mkClaim([tA3.id], name) }],
        [bar1.id, { tableId: bar1.id, state: "seated", staleFromPreviousDay: false, claim: mkClaim([bar1.id], name) }],
      ])

      const adminHtml = renderToString(
        createElement(ReadOnlyFloorMap, {
          tables: realTables,
          zones: dummyZones,
          states,
          groups: [],
          now: new Date("2026-11-18T21:15:00+07:00"),
          canViewGuestNames: true,
        }),
      )

      expect(adminHtml, `${label}: full guest string leaked`).not.toContain(name)
      // Exact Admin redaction text on regular tile, Bar seat, <title>, aria-label, and BarGuestList row
      expect(adminHtml, `${label}: exact tile ARIA`).toContain('aria-label="Bàn A3, Đã tới, 2 khách"')
      expect(adminHtml, `${label}: exact tile SVG title`).toContain("<title>Bàn A3, Đã tới, 2 khách</title>")
      expect(adminHtml, `${label}: exact tile text`).toContain(">A3</text>")
      expect(adminHtml, `${label}: exact Bar seat ARIA`).toContain('aria-label="Ghế Bar 1, Đã tới, 2 khách"')
      expect(adminHtml, `${label}: exact Bar seat SVG title`).toContain("<title>Ghế Bar 1, Đã tới, 2 khách</title>")
      expect(adminHtml, `${label}: Bar seat shows time instead of name`).toContain(">20:15</text>")
      expect(adminHtml, `${label}: exact BarGuestList row ARIA`).toContain(
        'aria-label="Bar1, vào lúc 20:15, 2 khách, Trạng thái: Đã tới"',
      )
      expect(adminHtml, `${label}: BarGuestList omitted HTML title`).not.toContain(`title="${name}"`)

      // Reception BarGuestList remains unaffected (raw phone-only strings fall back to Khách Walk-in per ADM-05; named strings keep name)
      const receptionBarHtml = renderToString(
        createElement(BarGuestList, { tables: realTables, states, as: "html", readOnly: false }),
      )
      if (!/^\+?[\d\s.\-()]{6,}$/.test(name) && (/[a-zA-ZÀ-ỹ]/.test(name) || !/\d{4,}/.test(name))) {
        expect(receptionBarHtml, `${label}: Reception Bar row preserved`).toContain(name)
      }
    }

    // Negatives: normal Vietnamese names & names with 1-8 digits keep existing permission-gated behaviour
    const negativeVariants: Array<{ label: string; name: string }> = [
      { label: "Vietnamese name", name: "Phạm Quốc Khoa" },
      { label: "1-digit name", name: "Anh Minh 2" },
      { label: "2-digit table/party", name: "Bàn 12" },
      { label: "4-digit group", name: "Nhóm 2024" },
      { label: "8-digit date suffix", name: "Nguyễn 18-11-2026" },
      { label: "8-digit boundary", name: "Khách 12345678" },
    ]

    for (const { label, name } of negativeVariants) {
      const states = new Map<number, FloorTableState>([
        [tA3.id, { tableId: tA3.id, state: "seated", staleFromPreviousDay: false, claim: mkClaim([tA3.id], name) }],
        [bar1.id, { tableId: bar1.id, state: "seated", staleFromPreviousDay: false, claim: mkClaim([bar1.id], name) }],
      ])

      const adminPermittedHtml = renderToString(
        createElement(ReadOnlyFloorMap, {
          tables: realTables,
          zones: dummyZones,
          states,
          groups: [],
          now: new Date("2026-11-18T21:15:00+07:00"),
          canViewGuestNames: true,
        }),
      )
      // 05/12/2026 (a Hưng): ô Lễ tân/Admin ghi một dòng "mã - tên" (bố cục reception-cell-layout).
      const layout = resolveReceptionCellLayout({
        table: { code: tA3.code, w: tA3.w, h: tA3.h },
        strokeWidth: 2,
        claim: { displayName: name },
        subText: "20:15",
        timeIcon: true,
        suppressGuestName: false,
      })
      expect(layout.primaryLine.text.startsWith(`${tA3.code} - `)).toBe(true)
      expect(adminPermittedHtml, `${label} permitted: guest label`).toContain(`>${layout.primaryLine.text}</text>`)
      expect(adminPermittedHtml, `${label} permitted: tile ARIA`).toContain(
        `aria-label="Bàn A3, Đã tới, ${name}, 2 khách"`,
      )
      expect(adminPermittedHtml, `${label} permitted: tile SVG title`).toContain(
        `<title>Bàn A3, Đã tới, ${name}, 2 khách</title>`,
      )
      expect(adminPermittedHtml, `${label} permitted: Bar seat ARIA`).toContain(
        `aria-label="Ghế Bar 1, Đã tới, ${name}, 2 khách"`,
      )
      expect(adminPermittedHtml, `${label} permitted: Bar seat SVG title`).toContain(
        `<title>Ghế Bar 1, Đã tới, ${name}, 2 khách</title>`,
      )
      expect(adminPermittedHtml, `${label} permitted: Bar row ARIA`).toContain(
        `aria-label="Bar1, vào lúc 20:15, 2 khách, ${name}, Trạng thái: Đã tới"`,
      )
      expect(adminPermittedHtml, `${label} permitted: Bar row HTML title`).toContain(`title="${name}"`)

      const adminRevokedHtml = renderToString(
        createElement(ReadOnlyFloorMap, {
          tables: realTables,
          zones: dummyZones,
          states,
          groups: [],
          now: new Date("2026-11-18T21:15:00+07:00"),
          canViewGuestNames: false,
        }),
      )
      expect(adminRevokedHtml, `${label} revoked: name omitted`).not.toContain(name)
      expect(adminRevokedHtml, `${label} revoked: exact tile ARIA`).toContain('aria-label="Bàn A3, Đã tới, 2 khách"')
      expect(adminRevokedHtml, `${label} revoked: exact Bar row ARIA`).toContain(
        'aria-label="Bar1, vào lúc 20:15, 2 khách, Trạng thái: Đã tới"',
      )
    }
  })
})

describe("UI-11 small table and bar seat hit areas", () => {
  it("renders >=44px invisible hit-area rects on interactive FloorCanvas without changing bar seat radius or adding them in readOnly", () => {
    const html = renderCanvas({
      tables: realTables,
      mode: "live",
      selectedIds: [realTables[0].id],
    })
    expect(html).toContain('data-hit-area="1"')
    expect(html).toContain('width="44.5" height="44.5"')
    // Visual bar seat circle radius remains unchanged (r=10.5 for w=21 in realTables, or r=10 for BAR_SEAT_SIZE=20)
    expect(html).toContain('r="10.5"')
    // Focus rings, transparent padding shapes, and selection rings must not intercept pointer hits
    const focusRingMatches = html.match(/<(?:circle|rect)[^>]*class="focus-ring[^"]*"[^>]*>/g) ?? []
    expect(focusRingMatches.length).toBeGreaterThan(0)
    for (const tag of focusRingMatches) {
      expect(tag).toContain('pointer-events="none"')
    }
    const transparentMatches = html.match(/<(?:circle|rect)[^>]*fill="transparent"[^>]*>/g) ?? []
    expect(transparentMatches.length).toBeGreaterThan(0)
    for (const tag of transparentMatches) {
      expect(tag).toContain('pointer-events="none"')
    }

    const availHtml = renderCanvas({
      tables: realTables,
      mode: "availability",
      selectedIds: [realTables[0].id],
    })
    const availFocusRings = availHtml.match(/<(?:circle|rect)[^>]*class="focus-ring[^"]*"[^>]*>/g) ?? []
    expect(availFocusRings.length).toBeGreaterThan(0)
    for (const tag of availFocusRings) {
      expect(tag).toContain('pointer-events="none"')
    }
    const availTransparent = availHtml.match(/<(?:circle|rect)[^>]*fill="transparent"[^>]*>/g) ?? []
    expect(availTransparent.length).toBeGreaterThan(0)
    for (const tag of availTransparent) {
      expect(tag).toContain('pointer-events="none"')
    }

    const readOnlyHtml = renderToString(
      createElement(ReadOnlyFloorMap, {
        tables: realTables,
        zones: dummyZones,
        now: new Date("2026-11-09T19:30:00Z"),
      }),
    )
    expect(readOnlyHtml).not.toContain('data-hit-area="1"')
  })

  it("picks the nearest bar seat or small table inside expanded hit areas without stealing taps from neighbours", () => {
    const bar1 = realTables.find((t) => t.code === "BAR01")!
    const bar2 = realTables.find((t) => t.code === "BAR02")!
    const bar3 = realTables.find((t) => t.code === "BAR03")!
    const bar5 = realTables.find((t) => t.code === "BAR05")!
    const a10 = realTables.find((t) => t.code === "A10")!
    const minHitSvg = 44.5 / 0.99

    const box = computeTableHitBox(bar1, minHitSvg)
    expect(box.w * 0.99).toBeGreaterThanOrEqual(44)
    expect(box.h * 0.99).toBeGreaterThanOrEqual(44)

    // Tap in the aisle to the left of BAR05 resolves to BAR05 (not BAR04 or BAR06)
    expect(findNearestTableInHitArea(realTables, bar5.x - 16, bar5.y, minHitSvg)?.id).toBe(bar5.id)
    // Tap between A10 right edge (138) and BAR02 rim (146) closer to BAR02 picks BAR02
    expect(findNearestTableInHitArea(realTables, 143, bar2.y, minHitSvg)?.id).toBe(bar2.id)
    // Tap slightly closer to BAR01 than BAR02 (midpoint is y=650) picks BAR01
    expect(findNearestTableInHitArea(realTables, bar1.x, 652, minHitSvg)?.id).toBe(bar1.id)
    // Tap slightly closer to BAR02 than BAR01 picks BAR02 (not stolen by BAR03 above)
    expect(findNearestTableInHitArea(realTables, bar2.x, 648, minHitSvg)?.id).toBe(bar2.id)
    // Tap between BAR02 (y=638) and BAR03 (y=614) closer to BAR03 picks BAR03
    expect(findNearestTableInHitArea(realTables, bar3.x, 620, minHitSvg)?.id).toBe(bar3.id)
    // Tap closer to A10 right edge (111 + 27 = 138) than BAR02 rim (156 - 10 = 146) picks A10
    expect(findNearestTableInHitArea(realTables, 140, a10.y, minHitSvg)?.id).toBe(a10.id)
    // Tap far from any table returns null
    expect(findNearestTableInHitArea(realTables, 340, 680, minHitSvg)).toBeNull()
  })
})

describe("NA-50 floor-plan readability & WCAG AA contrast", () => {
  it("increases guest name and arrival time SVG plan-unit font sizes by ~1.5x over baseline", () => {
    expect(CELL_PRIMARY_FONT_SIZE).toBeCloseTo(8.2 * 1.5, 1)
    expect(CELL_SUB_FONT_SIZE).toBeCloseTo(7.1 * 1.5, 0)
    expect(BAR_SUB_BOOKED_FONT_SIZE).toBeCloseTo(5.2 * 1.5, 1)
    expect(BAR_SUB_SEATED_FONT_SIZE).toBeGreaterThanOrEqual(7.8)
    expect(BAR_CODE_WITH_SUB_FONT_SIZE).toBeGreaterThanOrEqual(5.0)
    expect(AVAIL_SUB_FONT_SIZE).toBeGreaterThanOrEqual(10.5)
    expect(AVAIL_TIME_FONT_SIZE).toBeCloseTo(8.2 * 1.5, 1)
  })

  it("keeps full table codes, full arrival times, and >= 0.85 horizontal scale in Option (B) layout", () => {
    const tA7 = realTables.find((t) => t.code === "A7")!
    const tA5 = realTables.find((t) => t.code === "A5")!
    const tB4 = realTables.find((t) => t.code === "B4")!
    const tB21 = realTables.find((t) => t.code === "B21")!
    const tA0 = realTables.find((t) => t.code === "A0")!

    // Unbadged wide single-line case (12.3 guest-code line on non-anchor A5)
    const singleStates = new Map<number, FloorTableState>([
      [
        tA7.id,
        {
          tableId: tA7.id,
          state: "seated",
          claim: { visitId: 900, displayName: "Nam", partySize: 4, tableIds: [tA7.id, tA5.id] },
        } as any,
      ],
      [
        tA5.id,
        {
          tableId: tA5.id,
          state: "seated",
          claim: { visitId: 900, displayName: "Nam", partySize: 4, tableIds: [tA7.id, tA5.id] },
        } as any,
      ],
    ])
    const singleHtml = renderCanvas({ tables: [tA7, tA5], mode: "live", states: singleStates, selectedIds: [] })
    // 05/12/2026 (a Hưng): cỡ chữ theo mẫu (8,2 trên ô 34 cao), một dòng "mã - tên".
    expect(singleHtml).toContain('font-size="8.2"')
    expect(singleHtml).toContain(">A7 - Nam</text>")

    // Stress fixtures: A7, B4 with 12-guest + 12-turn badges & long name, B21 cluster, A0 stale mark
    const states = new Map<number, FloorTableState>([
      [
        tA7.id,
        {
          tableId: tA7.id,
          state: "reserved",
          claim: {
            reservationId: 901,
            displayName: "Nguyễn Hoàng Bảo Trâm",
            honorific: "MS",
            partySize: 4,
            startsAt: new Date("2026-11-09T12:00:00Z"), // 19:00 ICT
            tableIds: [tA7.id],
          },
        } as any,
      ],
      [
        tB4.id,
        {
          tableId: tB4.id,
          state: "reserved",
          seatedTurnCount: 12,
          claim: {
            reservationId: 902,
            displayName: "Nguyễn Huỳnh Thị Hoàng Yến",
            honorific: "MS",
            partySize: 12,
            startsAt: new Date("2026-11-09T15:00:00Z"), // 22:00 ICT
            tableIds: [tB4.id],
          },
        } as any,
      ],
      [
        tB21.id,
        {
          tableId: tB21.id,
          state: "seated",
          claim: {
            visitId: 903,
            displayName: "Lê Minh Quân",
            partySize: 4,
            startsAt: new Date("2026-11-09T12:00:00Z"),
            tableIds: [tB21.id],
          },
        } as any,
      ],
      [
        tA0.id,
        {
          tableId: tA0.id,
          state: "seated",
          staleFromPreviousDay: true,
          claim: {
            visitId: 904,
            displayName: "Trần Thị Minh",
            partySize: 6,
            startsAt: new Date("2026-11-09T12:00:00Z"),
            tableIds: [tA0.id],
          },
        } as any,
      ],
    ])
    const html = renderCanvas({ tables: [tA7, tB4, tB21, tA0], mode: "live", states, selectedIds: [] })
    expect(html).toContain(">19:00<")
    expect(html).toContain(">22:00<")
    expect(html).toMatch(/>A7 - /)
    expect(html).toMatch(/>B4 - /)
    expect(html).toMatch(/>B21 - /)
    expect(html).toMatch(/>A0 - /)

    // Check Option (B) layout invariants directly on tightest badged cell (B4: 12/12 badges + 22:00 + long honorific)
    const b4Layout = resolveRegularCellLabelLayout({
      table: { code: tB4.code, w: tB4.w, h: tB4.h },
      strokeWidth: 2,
      claim: states.get(tB4.id)!.claim,
      subText: "22:00",
      preferTimeIcon: false,
      suppressGuestName: false,
      showCountBadge: true,
      turnCount: 12,
      isTurnAnchor: true,
      hasStaleMark: false,
      isAnchor: true,
      hasActiveClaim: true,
      cornerIcons: resolveCellCornerIcons(null),
    })
    expect(b4Layout.mode).toBe("multi")
    expect(b4Layout.codeLine?.text).toBe("B4")
    expect(b4Layout.subLine?.text).toBe("22:00")
    expect(b4Layout.subLine?.fontSize).toBe(CELL_SUB_FONT_SIZE)
    expect(b4Layout.primaryLine.text).not.toBe("Ms…")
    expect(b4Layout.primaryLine.text).toMatch(/…$/)
    for (const line of [b4Layout.codeLine!, b4Layout.primaryLine, b4Layout.subLine!]) {
      const natW = estimateSvgTextWidth(line.text, line.fontSize, line.letterSpacing, line.fontWeight)
      const ratio = line.fit.textLength ? line.fit.textLength / natW : 1
      expect(ratio).toBeGreaterThanOrEqual(MIN_TEXT_SQUEEZE_RATIO - 0.005)
      expect(Math.abs(line.x) + (line.fit.textLength ?? natW) / 2).toBeLessThanOrEqual(
        tB4.w / 2 - 1 - CELL_INNER_PADDING + 0.01,
      )
    }
    expect(fitSvgTextToWidth("B5", 11, 42)).toEqual({})
    expect(fitSvgTextToWidth("B4", 9.5, 42)).toEqual({})
  })

  it("fits Bar seat codes, names, and booked arrival times inside circle chord clearance (>= 0.75 from inner stroke)", () => {
    const r = 10
    const groupedStroke = 3
    const bookedBar = resolveBarSeatLabelLayout({
      rawSubText: "22:15",
      isBooked: true,
      isSeated: false,
      suppressGuestName: false,
      hasToneLabel: false,
      r,
      strokeWidth: groupedStroke,
    })
    expect(bookedBar.codeFontSize).toBe(BAR_CODE_WITH_SUB_FONT_SIZE)
    expect(bookedBar.subText).toBe("22:15")
    expect(bookedBar.subFontSize).toBeGreaterThanOrEqual(7.5)
    const availBookedChord = barCircleChordWidth(r, groupedStroke, bookedBar.subY, BAR_CIRCLE_INNER_PADDING)
    expect(bookedBar.subMaxWidth).toBeLessThanOrEqual(availBookedChord)

    const longBar = resolveBarSeatLabelLayout({
      seatCode: "5",
      rawSubText: "Ms Đặng Hoàng Phương",
      isBooked: false,
      isSeated: true,
      suppressGuestName: false,
      hasToneLabel: false,
      r,
      strokeWidth: groupedStroke,
    })
    expect(longBar.codeFontSize).toBe(BAR_CODE_WITH_SUB_FONT_SIZE)
    expect(longBar.subText).toMatch(/…$/)
    expect(countVisibleRealNameChars(longBar.subText)).toBeGreaterThanOrEqual(2)
    expect(longBar.subFontSize).toBeGreaterThanOrEqual(5.5)
    const longDesc = /[gjpqy]/u.test(longBar.subText) ? longBar.subFontSize * 0.24 : 0
    const availSeatedChord = barCircleChordWidth(r, groupedStroke, longBar.subY + longDesc, BAR_CIRCLE_INNER_PADDING)
    expect(longBar.subMaxWidth).toBeLessThanOrEqual(availSeatedChord)

    // Short 4-char bar name ("Long") renders in full without dropping to "L…" while keeping code at 8.2
    const shortFullBar = resolveBarSeatLabelLayout({
      seatCode: "5",
      rawSubText: "Dương Quốc Long",
      isBooked: false,
      isSeated: true,
      suppressGuestName: false,
      hasToneLabel: false,
      r,
      strokeWidth: groupedStroke,
    })
    expect(shortFullBar.codeFontSize).toBe(BAR_CODE_WITH_SUB_FONT_SIZE)
    expect(shortFullBar.subText).toBe("Long")
    expect(shortFullBar.subFontSize).toBeGreaterThanOrEqual(5.5)

    // Honorific-only guard: never output "Ms…" / "Mr…" / "Anh…" on map when stripping leaves <2 real chars
    const tA7 = realTables.find((t) => t.code === "A7")!
    const tB21 = realTables.find((t) => t.code === "B21")!
    const a7ClusterLayout = resolveRegularCellLabelLayout({
      table: { code: tA7.code, w: tA7.w, h: tA7.h },
      strokeWidth: 3,
      clusterPad: 4.8,
      claim: { displayName: "Nguyễn Thị Hoàng Bảo Trâm", honorific: "MS", partySize: 8 },
      subText: "20:55",
      preferTimeIcon: false,
      suppressGuestName: false,
      showCountBadge: true,
      isTurnAnchor: true,
      hasStaleMark: false,
      isAnchor: true,
      hasActiveClaim: true,
      cornerIcons: resolveCellCornerIcons(null),
    })
    expect(a7ClusterLayout.primaryLine.text).not.toMatch(/^(?:A7 - )?(?:Ms|Mr|Anh|Chị)…$/u)
    expect(
      countVisibleRealNameChars(a7ClusterLayout.primaryLine.text.replace(/^A7 - /u, ""), "ms"),
    ).toBeGreaterThanOrEqual(2)

    const b21BookedIcons = resolveRegularCellLabelLayout({
      table: { code: tB21.code, w: tB21.w, h: tB21.h },
      strokeWidth: 3,
      clusterPad: 4.8,
      claim: {
        displayName: "Nguyễn Hoàng Bảo Trâm",
        honorific: "MR",
        partySize: 8,
      },
      subText: "22:30",
      preferTimeIcon: false,
      suppressGuestName: false,
      showCountBadge: true,
      isTurnAnchor: true,
      hasStaleMark: false,
      isAnchor: true,
      hasActiveClaim: true,
      cornerIcons: resolveCellCornerIcons({ flags: ["RETURNING", "VIP"] }),
    })
    expect(b21BookedIcons.codeLine?.text).toBe("B21")
    expect(b21BookedIcons.codeLine?.fontSize).toBeGreaterThanOrEqual(8.2)
    expect(b21BookedIcons.subLine?.text).toBe("22:30")
    expect(b21BookedIcons.subLine?.fontSize).toBe(CELL_SUB_FONT_SIZE)
    expect(b21BookedIcons.primaryLine.text).not.toMatch(/^(?:Ms|Mr|Anh|Chị)…$/u)
    expect(countVisibleRealNameChars(b21BookedIcons.primaryLine.text, "mr")).toBeGreaterThanOrEqual(2)
  })

  it("renders reserved claimStartsAt at ~12.3 (1.50x) inside AvailabilityGlyph pick map", () => {
    const tB4 = realTables.find((t) => t.code === "B4")!
    const html = renderToString(
      createElement(FloorCanvas, {
        tables: [tB4],
        mode: "availability",
        availability: new Map([
          [
            tB4.id,
            {
              tableId: tB4.id,
              status: "reserved" as const,
              claimStartsAt: new Date("2026-11-09T15:00:00Z"), // 22:00 ICT
              reason: "Đã đặt 22:00",
            },
          ],
        ]),
        selectedIds: [],
        onTableClick: () => {},
        zones: [],
        now: new Date("2026-11-09T14:00:00Z"),
      }),
    )
    expect(html).toContain('font-size="12.3"')
    expect(html).toContain(">22:00<")
    expect(html).toContain(">B4<")
  })

  it("ensures every status fill and badge (including StaleMark & TurnBadge) meets WCAG AA (>= 4.5:1) in light and dark themes", () => {
    for (const [theme, entries] of Object.entries(STATUS_CELL_PALETTE)) {
      for (const [status, pair] of Object.entries(entries)) {
        const cr = contrastRatio(pair.text, pair.fill)
        expect(cr, `${theme} cell ${status} (${pair.text} on ${pair.fill})`).toBeGreaterThanOrEqual(4.5)
        expect(meetsWcagAA(pair.text, pair.fill)).toBe(true)
      }
    }
    for (const [theme, entries] of Object.entries(STATUS_BADGE_PALETTE)) {
      for (const [status, pair] of Object.entries(entries)) {
        const cr = contrastRatio(pair.text, pair.fill)
        expect(cr, `${theme} badge ${status} (${pair.text} on ${pair.fill})`).toBeGreaterThanOrEqual(4.5)
        expect(meetsWcagAA(pair.text, pair.fill)).toBe(true)
      }
    }
    // Dark-green fill (#559624) must pick dark ink (>= 4.5:1), never white (3.71:1)
    expect(contrastRatio("#ffffff", "#559624")).toBeLessThan(4.5)
    expect(pickAccessibleTextColor("#559624")).toBe("#081604")
    expect(contrastRatio(pickAccessibleTextColor("#559624"), "#559624")).toBeGreaterThanOrEqual(4.5)
  })

  it("renders WCAG AA text colors on dark-green seated, upcoming, reserved, StaleMark, and hatched oos cells", () => {
    const tA3 = realTables.find((t) => t.code === "A3")!
    const tA5 = realTables.find((t) => t.code === "A5")!
    const tC1 = realTables.find((t) => t.code === "C1")!
    const states = new Map<number, FloorTableState>([
      [
        tA3.id,
        {
          tableId: tA3.id,
          state: "seated",
          staleFromPreviousDay: true,
          claim: { visitId: 910, displayName: "Anh Nam", partySize: 4, tableIds: [tA3.id] },
        } as any,
      ],
      [
        tA5.id,
        {
          tableId: tA5.id,
          state: "upcoming",
          claim: {
            reservationId: 911,
            displayName: "Chị Lan",
            partySize: 3,
            startsAt: new Date("2026-11-09T12:00:00Z"),
            tableIds: [tA5.id],
          },
        } as any,
      ],
      [tC1.id, { tableId: tC1.id, state: "oos", claim: null } as any],
    ])
    const html = renderCanvas({ tables: [tA3, tA5, tC1], mode: "live", states, selectedIds: [] })
    expect(resolveTableCellTextColor("seated")).toBe("var(--on-seated)")
    // Rule 11/12/2026: số khách trên huy hiệu luôn trắng, có viền tối mảnh để nổi trên nền sáng.
    expect(resolveBadgeTextColor("seated")).toBe("#ffffff")
    expect(resolveBadgeTextColor("upcoming")).toBe("#ffffff")
    expect(resolveBadgeTextColor("reserved")).toBe("#ffffff")
    expect(html).toContain('fill="var(--on-seated)"')
    expect(html).not.toContain('fill="#081604"')
    expect(html).not.toContain('fill="#1a1200"')
    expect(html).toContain('stroke="rgba(7, 20, 38, 0.45)"')
    expect(html).toContain('fill="var(--destructive-foreground)"')
    expect(html).toContain('paint-order="stroke"')
  })
})

describe("13/12/2026 — thao tác nhanh trên sơ đồ", () => {
  const tables = [createTable(3, 300, 400, 50, 40, "B"), createTable(4, 320, 450, 50, 40, "B")]
  const zones = [{ code: "B", name: "Khu B" }] as unknown as ZoneView[]
  const html = (extra: Record<string, unknown>) =>
    renderToString(
      createElement(FloorCanvas, {
        tables,
        zones,
        mode: "live",
        selectedIds: [],
        now: new Date("2026-12-13T14:30:00Z"),
        onTableClick: () => {},
        ...extra,
      }),
    )

  it("giữ 0,3 giây để kéo bàn", () => expect(TABLE_DRAG_HOLD_MS).toBe(300))

  it("vẽ lớp nhấp nháy cho bàn vừa đặt và viền chờ cho bàn đang chờ check-in", () => {
    const out = html({ flashIds: [3], pendingIds: [4] })
    expect(out).toMatch(/data-testid="flash-highlight"[\s\S]*data-table-id="3"/)
    expect(out).toMatch(/data-testid="pending-checkin"[\s\S]*data-table-id="4"/)
  })

  it("Sửa cụm: vẽ viền đỏ đứt cho bàn sẽ tách khỏi cụm", () => {
    expect(html({ removedIds: [4] })).toMatch(/data-testid="removed-from-group"[\s\S]*data-table-id="4"/)
    expect(html({})).not.toContain("removed-from-group")
  })

  it("không có gì để nhấp nháy thì không vẽ lớp nào", () => {
    const out = html({})
    expect(out).not.toContain("flash-highlight")
    expect(out).not.toContain("pending-checkin")
  })
})
