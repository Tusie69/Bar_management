import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { FloorTableState } from "@/domain/models"
import { CELL_INNER_PADDING, estimateSvgTextWidth, getHighlightIconBox, getTableCornerObstacleBoxes, type RectBox } from "./floor-visual-rules"
import { resolveReceptionCellLayout } from "./reception-cell-layout"

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

const overlaps = (a: RectBox, b: RectBox) =>
  a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top

describe("icon bàn to (B10 của MID9) trên ô bàn", () => {
  const table = { x: 0, y: 0, w: 132, h: 41, kind: "TABLE" as const }
  const strokeWidth = 1.6
  const icon = getHighlightIconBox(table, strokeWidth)

  test("nằm giữa mép trên ô, trong ô và đủ lớn để đọc trên điện thoại 360px", () => {
    expect(icon.left).toBeCloseTo(-icon.right)
    expect(icon.top).toBeGreaterThanOrEqual(-table.h / 2)
    expect(icon.bottom - icon.top).toBeGreaterThanOrEqual(7)
    expect(icon.right - icon.left).toBeGreaterThanOrEqual(12)
  })

  test("không đè huy hiệu số khách, số lượt, dấu cũ, góc gấp phiên, icon góc dưới ở mọi trạng thái", () => {
    const claims = [
      null,
      { partySize: 3, flags: [] },
      { partySize: 99, flags: ["VIP", "DESIGNATED", "BIRTHDAY", "RETURNING"] },
    ]
    for (const claim of claims) {
      for (const sessionFold of [false, true]) {
        for (const staleFromPreviousDay of [false, true]) {
          for (const turnCount of [null, 12]) {
            const boxes = getTableCornerObstacleBoxes(
              table,
              {
                claim: claim as FloorTableState["claim"],
                turnCount,
                isAnchor: true,
                hasActiveClaim: claim !== null,
                staleFromPreviousDay,
                sessionFold,
              },
              1,
            )
            for (const [name, box] of Object.entries(boxes)) {
              if (box) expect(overlaps(icon, box), `${name} (${JSON.stringify({ claim, sessionFold, staleFromPreviousDay, turnCount })})`).toBe(false)
            }
          }
        }
      }
    }
  })

  test("không chạm chữ mã bàn / tên / giờ của ô trống, ô có khách và ô có giờ", () => {
    for (const claim of [null, { displayName: "Nguyễn Văn An", honorific: "MR" as const }]) {
      for (const subText of ["", "21:30"]) {
        const layout = resolveReceptionCellLayout({
          table: { code: "B10", w: table.w, h: table.h },
          strokeWidth,
          claim,
          subText,
          phoneDigits: subText ? "785" : "",
          timeIcon: true,
          suppressGuestName: false,
          obstacles: [],
          large: true,
        })
        const line = layout.primaryLine
        const textTop = line.y - line.fontSize * 0.74
        expect(textTop - icon.bottom, `${claim ? "có khách" : "trống"} ${subText}`).toBeGreaterThanOrEqual(CELL_INNER_PADDING)
      }
    }
  })
})

describe("B10 nổi bật trên sơ đồ theo cơ sở", () => {
  async function render(venueId: number) {
    vi.stubEnv("VITE_VENUE_ID", String(venueId))
    vi.resetModules()
    const { MockGamApi } = await import("@/services/mock/server")
    const { FloorCanvas } = await import("./floor-canvas")
    const catalog = await new MockGamApi({ businessDayWorkerEnabled: false }).getCatalog()
    return renderToString(
      createElement(FloorCanvas, {
        tables: catalog.tables,
        zones: catalog.zones,
        mode: "live",
        selectedIds: [],
        zoneFocus: "ALL",
        now: new Date("2026-12-12T13:00:00Z"),
        onTableClick: () => {},
        waitingCount: 0,
        onOpenWaitlist: () => {},
      }),
    )
  }

  test("MID9: đúng một icon bàn to, ở B10; aria-label của B10 có 'bàn to', bàn thường thì không", async () => {
    const html = await render(11)
    expect(html.match(/data-highlight-table="1"/g)).toHaveLength(1)
    const b10 = /<g[^>]*aria-label="([^"]*B10[^"]*)"/.exec(html)
    expect(b10?.[1]).toContain("bàn to")
    const v1 = /<g[^>]*aria-label="([^"]*Bàn V1[^"]*)"/.exec(html)
    expect(v1?.[1]).not.toContain("bàn to")
    // Icon nằm trong chính nhóm của B10, không phải của bàn khác.
    const group = html.slice(html.indexOf(b10![0]), html.indexOf("</g></g>", html.indexOf(b10![0])))
    expect(group).toContain("data-highlight-table")
  })

  test("Blank và cơ sở 1: không bàn nào nổi bật", async () => {
    for (const venueId of [12, 1]) {
      const html = await render(venueId)
      expect(html).not.toContain("data-highlight-table")
      expect(html).not.toContain("bàn to")
    }
  })
})

describe("mã bàn to đậm 900 (22/12/2026)", () => {
  const base = {
    table: { code: "B10", w: 132, h: 41 },
    strokeWidth: 1.6,
    subText: "21:30",
    phoneDigits: "785",
    timeIcon: true,
    suppressGuestName: false,
    obstacles: [],
    large: true,
  }
  const longName = { displayName: "Nguyễn Thị Hoàng Phương Anh Thư", honorific: "MS" as const }

  test("bàn thường: bố cục y như trước, kể cả khi truyền highlight=false", () => {
    for (const claim of [null, longName]) {
      expect(resolveReceptionCellLayout({ ...base, claim, highlight: false })).toEqual(
        resolveReceptionCellLayout({ ...base, claim }),
      )
    }
  })

  test("dòng có khách: mã rộng hơn nhưng dòng vẫn nằm trong ô, kể cả tên dài nhất", () => {
    const layout = resolveReceptionCellLayout({ ...base, claim: longName, highlight: true })
    const line = layout.primaryLine
    const inner = base.table.w - base.strokeWidth - 2 * CELL_INNER_PADDING
    const extra = estimateSvgTextWidth("B10", line.fontSize, line.letterSpacing, 700) * 0.06
    // textLength là bề rộng vẽ cuối cùng (đã co); không có thì bề rộng ước lượng cộng phần mã 900 rộng thêm.
    const width = line.fit.textLength ?? estimateSvgTextWidth(line.text, line.fontSize, line.letterSpacing, 700) + extra
    expect(line.text.startsWith("B10")).toBe(true)
    expect(width).toBeLessThanOrEqual(inner + 0.01)
  })

  test("ô trống không giờ: mã to hơn bàn thường tối đa 15% và vẫn trong ô", () => {
    const empty = { ...base, subText: "", phoneDigits: "", claim: null }
    const normal = resolveReceptionCellLayout(empty).primaryLine
    const bold = resolveReceptionCellLayout({ ...empty, highlight: true }).primaryLine
    expect(bold.fontSize).toBeGreaterThan(normal.fontSize)
    expect(bold.fontSize).toBeLessThanOrEqual(normal.fontSize * 1.15 + 0.01)
    expect(bold.fontSize * 0.74).toBeLessThan(base.table.h / 2 - 3)
  })

  test("dòng có khách giữ nguyên cỡ chữ", () => {
    const normal = resolveReceptionCellLayout({ ...base, claim: { displayName: "An" } }).primaryLine
    const bold = resolveReceptionCellLayout({ ...base, claim: { displayName: "An" }, highlight: true }).primaryLine
    expect(bold.fontSize).toBe(normal.fontSize)
  })

  async function renderB10(claimed: boolean, venueId = 11) {
    vi.stubEnv("VITE_VENUE_ID", String(venueId))
    vi.resetModules()
    const { MockGamApi } = await import("@/services/mock/server")
    const { FloorCanvas } = await import("./floor-canvas")
    const catalog = await new MockGamApi({ businessDayWorkerEnabled: false }).getCatalog()
    const b10 = catalog.tables.find((t) => t.code === "B10")
    const states = new Map<number, FloorTableState>()
    if (claimed && b10) {
      states.set(b10.id, {
        tableId: b10.id,
        state: "seated",
        staleFromPreviousDay: false,
        claim: {
          kind: "visit", visitId: 1, reservationId: null, waitlistEntryId: null, holdId: null,
          displayName: "Đinh Quốc Yến", phoneLast3: null, partySize: 4, startsAt: new Date("2026-12-12T12:00:00Z"),
          deadlineAt: null, paid: false, origin: null, tableIds: [b10.id], groupId: null,
          warning: "none", minutesLate: 0, sourceCode: null, note: null,
        } as unknown as FloorTableState["claim"],
      } as FloorTableState)
    }
    return renderToString(
      createElement(FloorCanvas, {
        tables: catalog.tables, zones: catalog.zones, states, mode: "live", selectedIds: [], zoneFocus: "ALL",
        now: new Date("2026-12-12T13:00:00Z"), onTableClick: () => {}, waitingCount: 0, onOpenWaitlist: () => {},
      }),
    )
  }

  test("B10 trống: chữ mã weight 900; bàn thường không có", async () => {
    const html = await renderB10(false)
    expect(html.match(/font-weight="900"/g)).toHaveLength(1)
    expect(html).toMatch(/font-weight="900"[^>]*>B10</)
  })

  test("B10 có khách: chỉ tspan mã B10 là 900, phần tên giữ như cũ", async () => {
    const html = await renderB10(true)
    expect(html.match(/font-weight="900"/g)).toHaveLength(1)
    expect(html).toMatch(/<tspan[^>]*font-weight="900"[^>]*>B10<\/tspan>/)
    expect(html).toContain("Đinh Quốc Yến")
  })

  test("Blank và cơ sở 1: không có weight 900", async () => {
    for (const venueId of [12, 1]) expect(await renderB10(false, venueId)).not.toContain('font-weight="900"')
  })
})
