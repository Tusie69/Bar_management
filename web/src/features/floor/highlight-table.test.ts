import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { afterEach, describe, expect, test, vi } from "vitest"
import type { FloorTableState } from "@/domain/models"
import { CELL_INNER_PADDING, getHighlightIconBox, getTableCornerObstacleBoxes, type RectBox } from "./floor-visual-rules"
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
