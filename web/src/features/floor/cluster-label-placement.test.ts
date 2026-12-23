import { describe, expect, it } from "vitest"
import type { FloorTableState, TableView } from "@/domain/models"
import { BAR_SEATS, TABLES, WALL_BOUNDS, barSeatCode, stretchPlanY } from "@/domain/venue-layout"
import {
  type ClusterDecoration,
  type RectBox,
  chromeReserveBoxes,
  computeClusterDecorations,
} from "./floor-visual-rules"

/**
 * 23/12/2026 (Hưng): ghế 15+16 = G13, 17+18+19 = G17, 20+21 = G11 nhưng nhãn G11 nằm trên ghế 16 và nhãn
 * G17 trôi sang trái. Nhãn phải nằm sát cụm của chính nó và không bị nút nổi che.
 */
const K = 357 / 370

function plan(stretch: number): TableView[] {
  const cells = TABLES.filter((t) => !t.retired).map((t) => ({ ...t, kind: "TABLE", zoneCode: t.zone }))
  const seats = BAR_SEATS.map((s) => ({
    code: barSeatCode(s.no),
    seqNo: s.no,
    x: s.x,
    y: s.y,
    w: 18,
    h: 18,
    kind: "BAR_SEAT",
    zoneCode: "BAR",
  }))
  return [...cells, ...seats].map((t, i) => ({
    ...t,
    id: i + 1,
    y: stretchPlanY(t.y, stretch),
    h: t.h * stretch,
  })) as unknown as TableView[]
}

function decorate(spec: Record<string, string[]>, stretch = 1, occupied: string[] = []) {
  const tables = plan(stretch)
  const idOf = (code: string) => tables.find((t) => t.code === code)!.id
  // Cột nút phải chừa đúng 20 đơn vị trên ghế 20/21 (rightColumnRoomPx); ☰/Chờ/Tìm khách và hoàn tác ở hai góc trái.
  const seatTop = stretchPlanY(326, stretch) - 9 * stretch
  const reservedBoxes = chromeReserveBoxes(
    {
      "top-right": { width: 50, height: (seatTop - 20 - WALL_BOUNDS.y) * K },
      "top-left": { width: 42, height: 130 },
      "bottom-left": { width: 84, height: 42 },
    },
    K,
    stretch,
  )
  const states = new Map(
    occupied.map((code) => [
      idOf(code),
      {
        tableId: idOf(code),
        state: "seated",
        seatedTurnCount: 2,
        claim: { tableIds: [idOf(code)], partySize: 12, flags: ["VIP", "BIRTHDAY"], iconKeys: ["VIP", "BIRTHDAY"] },
      } as unknown as FloorTableState,
    ]),
  )
  const decorations = computeClusterDecorations({
    tables,
    groups: Object.entries(spec).map(([code, codes], i) => ({
      id: i + 1,
      version: 1,
      symbolNo: Number(code.slice(1)),
      tableIds: codes.map(idOf),
    })),
    states,
    mode: "live",
    groupRepresentativeMap: new Map(),
    tableById: new Map(tables.map((t) => [t.id, t])),
    stretchY: stretch,
    reservedBoxes,
  })
  return { decorations, reservedBoxes }
}

const pill = (d: ClusterDecoration): RectBox => ({
  left: d.label!.x,
  top: d.label!.y,
  right: d.label!.x + d.label!.width,
  bottom: d.label!.y + d.label!.height,
})
const frame = (d: ClusterDecoration): RectBox => ({ left: d.x, top: d.y, right: d.x + d.w, bottom: d.y + d.h })
const distance = (a: RectBox, b: RectBox) =>
  Math.hypot(Math.max(0, a.left - b.right, b.left - a.right), Math.max(0, a.top - b.bottom, b.top - a.bottom))
const overlaps = (a: RectBox, b: RectBox) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

function expectOwnLabels({ decorations, reservedBoxes }: ReturnType<typeof decorate>) {
  for (const d of decorations) {
    expect(d.label, d.code!).not.toBeNull()
    const own = distance(pill(d), frame(d))
    expect(own, `${d.code} cách cụm của nó`).toBeLessThanOrEqual(8)
    for (const other of decorations) {
      if (other === d) continue
      expect(own, `${d.code} gần ${other.code} hơn`).toBeLessThanOrEqual(distance(pill(d), frame(other)))
      expect(overlaps(pill(d), pill(other)), `${d.code} đè nhãn ${other.code}`).toBe(false)
    }
    for (const box of reservedBoxes) expect(overlaps(pill(d), box), `${d.code} dưới nút nổi`).toBe(false)
  }
}

const seats = (...nos: number[]) => nos.map(barSeatCode)

describe("nhãn cụm nằm sát cụm của chính nó — 23/12/2026", () => {
  for (const stretch of [1, 1.08, 1.18]) {
    for (const occupied of [[], ["B12"]]) {
      const note = `giãn dọc ${stretch}${occupied.length ? ", B12 đủ icon" : ""}`
      it(`ghế 15+16 / 17+18+19 / 20+21 (${note})`, () => {
        const result = decorate({ G13: seats(15, 16), G17: seats(17, 18, 19), G11: seats(20, 21) }, stretch, occupied)
        expectOwnLabels(result)
        for (const d of result.decorations) {
          const center = d.label!.x + d.label!.width / 2
          expect(center, d.code!).toBeGreaterThanOrEqual(d.x)
          expect(center, d.code!).toBeLessThanOrEqual(d.x + d.w)
        }
      })
    }

    it(`B11+B12 ghép cụm không chiếm chỗ nhãn của ghế 17+18 (giãn dọc ${stretch})`, () => {
      expectOwnLabels(
        decorate({ G01: seats(15, 16), G02: seats(17, 18), G03: seats(19, 20, 21), G04: ["B11", "B12"] }, stretch),
      )
    })
  }

  it("nhãn B7+B6 không chui dưới nút Tìm khách", () => {
    expectOwnLabels(decorate({ G07: ["B7", "B6"] }))
  })
})
