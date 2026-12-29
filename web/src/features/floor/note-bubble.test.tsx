import { createElement, type KeyboardEvent, type MouseEvent } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { ClaimView, FloorTableState, TableView } from "@/domain/models"
import { getVenueLayout } from "@/domain/venue-layout"
import { BarGuestList } from "./bar-guest-list"
import { buildBarGuestRows } from "./bar-guest-rows"
import { FloorCanvas, type FloorCanvasProps } from "./floor-canvas"
import {
  estimateSvgTextWidth,
  getTableCornerGeometry,
  getTableCornerObstacleBoxes,
  hasNote,
  noteBubbleBox,
  noteBubbleHitBox,
  noteCornerBubble,
  reachCornerBubble,
  type RectBox,
  type RegularCellLabelLayout,
  resolveRegularCellLabelLayout,
} from "./floor-visual-rules"
import { NoteBubbleHit } from "./note-bubble"
import { NoteDialogBody } from "./note-dialog"
import { resolveReceptionCellLayout } from "./reception-cell-layout"

const EPS = 0.05
const overlaps = (a: RectBox, b: RectBox) =>
  a.left < b.right - EPS && b.left < a.right - EPS && a.top < b.bottom - EPS && b.top < a.bottom - EPS

const claim = (over: Partial<ClaimView> = {}): ClaimView =>
  ({
    kind: "visit",
    visitId: 9,
    reservationId: 5,
    waitlistEntryId: null,
    holdId: null,
    displayName: "Tùng",
    phoneLast3: "257",
    partySize: 4,
    startsAt: new Date("2026-12-29T13:30:00Z"),
    deadlineAt: null,
    paid: false,
    origin: "RESERVATION",
    tableIds: [1],
    groupId: null,
    symbolNo: null,
    groupDisplayCode: null,
    turnNo: null,
    flags: ["BIRTHDAY", "RETURNING"],
    iconKeys: ["star", "pin"],
    warning: null,
    minutesLate: 0,
    sourceCode: "HOTLINE",
    note: "Gần sân khấu",
    version: 1,
    ...over,
  }) as ClaimView

const table = (over: Partial<TableView> = {}): TableView =>
  ({
    id: 1,
    code: "A3",
    displayName: "A3",
    kind: "TABLE",
    zoneCode: "A",
    capacity: 4,
    x: 60,
    y: 480,
    w: 56,
    h: 34,
    isSpare: false,
    status: "ACTIVE",
    seqNo: null,
    ...over,
  }) as TableView

const seatedState = (tableId: number, value: ClaimView, over: Partial<FloorTableState> = {}): FloorTableState =>
  ({ tableId, state: "seated", claim: value, staleFromPreviousDay: false, ...over }) as FloorTableState

function render(props: Partial<FloorCanvasProps> = {}, tables = [table()], states = [seatedState(1, claim())]) {
  return renderToStaticMarkup(
    createElement(FloorCanvas, {
      mode: "live",
      tables,
      zones: [],
      states: new Map(states.map((s) => [s.tableId, s])),
      groups: [],
      selectedIds: [],
      now: new Date("2026-12-29T14:00:00Z"),
      onTableClick: () => {},
      ...props,
    } as FloorCanvasProps),
  )
}

/** Khung chữ của một ô (toạ độ quanh tâm ô). */
function textBoxes(layout: RegularCellLabelLayout): RectBox[] {
  const line = (text: string, x: number, y: number, size: number, spacing: number, weight: number, fit?: number) => {
    const w = fit ?? estimateSvgTextWidth(text, size, spacing, weight)
    return { left: x - w / 2, right: x + w / 2, top: y - size * 0.74, bottom: y }
  }
  const of = (l: {
    text: string
    x: number
    y: number
    fontSize: number
    letterSpacing: number
    fontWeight: number
    fit: { textLength?: number }
  }) => line(l.text, l.x, l.y, l.fontSize, l.letterSpacing, l.fontWeight, l.fit.textLength)
  const out = [of(layout.primaryLine)]
  if (layout.codeLine) out.push(of(layout.codeLine))
  const sub = layout.subLine
  if (sub) {
    out.push(of(sub))
    if (sub.phone) out.push(line(sub.phone.text, sub.phone.x, sub.y, sub.fontSize, sub.letterSpacing, 600))
  }
  return out
}

/** Cỡ ô thật của hai quán ô lớn, kèm giãn dọc của điện thoại. */
const cells = [11, 12].flatMap((venue) => {
  const l = getVenueLayout(venue)
  const sizes = l.tables.filter((t) => t.w > 24).map((t) => `${t.w}x${t.h}`)
  return [...new Set(sizes)].flatMap((s) =>
    [1, 1.18].map((stretch) => {
      const [w, h] = s.split("x").map(Number) as [number, number]
      return { venue, w, h: h * stretch, large: venue !== 1, name: `quán ${venue}, ô ${s} giãn ${stretch}` }
    }),
  )
})

describe("hasNote", () => {
  it("chỉ khoảng trắng thì coi như không có ghi chú", () => {
    expect([null, undefined, "", "  \n "].map((n) => hasNote(n))).toEqual([false, false, false, false])
    expect(hasNote(" a ")).toBe(true)
  })
})

describe("dải bong bóng ghi chú trong ô", () => {
  it("rộng 40% ô, sát mép phải, cao bằng ô", () => {
    expect(noteBubbleBox({ w: 100, h: 40 })).toEqual({ left: 10, right: 50, top: -20, bottom: 20 })
  })

  it.each(cells)("$name: chữ, huy hiệu, icon không chồng lên dải và vẫn trong ô", ({ w, h, large }) => {
    const box = noteBubbleBox({ w, h })
    const strip = box.right - box.left
    for (const fold of [false, true]) {
      const g = getTableCornerGeometry(w, h, undefined, { large, sessionFold: fold, noteStrip: strip })
      const turn = {
        right: g.turnBadge.centerXFor(2) + g.turnBadge.widthFor(2) / 2,
        left: g.turnBadge.centerXFor(2) - g.turnBadge.widthFor(2) / 2,
      }
      const guestRight = g.guestBadge.centerXFor(4) + g.guestBadge.widthFor(4) / 2
      expect(turn.right).toBeLessThanOrEqual(box.left + EPS)
      expect(turn.left).toBeGreaterThanOrEqual(guestRight - EPS)
      for (const count of [1, 2, 3]) {
        const r = g.bottomRightIcons.radiusFor(count, 1)
        expect(g.bottomRightIcons.x + r).toBeLessThanOrEqual(box.left + EPS)
        const lastLeft = g.bottomRightIcons.x - (count - 1) * g.bottomRightIcons.stepFor(count, 1) - r
        const letterRight = g.bottomLeftIcons.x + g.bottomLeftIcons.radiusFor(1, count)
        expect(lastLeft).toBeGreaterThanOrEqual(letterRight - EPS)
      }
      const obstacles: RectBox[] = [
        {
          left: turn.left,
          right: turn.right,
          top: g.turnBadge.y - g.turnBadge.r,
          bottom: g.turnBadge.y + g.turnBadge.r,
        },
      ]
      for (const name of ["Tùng", "Nguyễn Hoàng Bảo Trâm"]) {
        for (const phoneDigits of ["", "257"]) {
          const layout = resolveReceptionCellLayout({
            table: { code: "D2", w, h },
            strokeWidth: 2,
            claim: { displayName: name },
            subText: "20:30",
            phoneDigits,
            timeIcon: true,
            suppressGuestName: false,
            obstacles: large ? obstacles : [],
            large,
            noteStrip: strip,
          })
          expect(layout.primaryLine.text.startsWith("D2")).toBe(true)
          expect(layout.primaryLine.text.length).toBeGreaterThan(3)
          expect(layout.subLine?.text).toContain("20:30")
          for (const text of textBoxes(layout)) {
            expect(text.right).toBeLessThanOrEqual(box.left + EPS)
            expect(text.left).toBeGreaterThanOrEqual(-w / 2)
          }
        }
      }
    }
  })

  it("không truyền noteStrip thì mọi hình học giữ nguyên", () => {
    const params = {
      table: { code: "A3", w: 56, h: 34 },
      strokeWidth: 2,
      claim: { displayName: "Tùng" },
      subText: "20:30",
      phoneDigits: "257",
      timeIcon: true,
      suppressGuestName: false,
    }
    expect(resolveReceptionCellLayout({ ...params, noteStrip: 0 })).toEqual(resolveReceptionCellLayout(params))
    const cell = { ...table(), x: 0, y: 0 }
    const opts = { claim: claim(), turnCount: 2, isAnchor: true, hasActiveClaim: true }
    expect(getTableCornerObstacleBoxes(cell, { ...opts, noteStrip: 0 })).toEqual(
      getTableCornerObstacleBoxes(cell, opts),
    )
  })
})

describe("21GAM: bong bóng nhỏ ở góc trên phải", () => {
  const sizes = ["56x34", "54x34", "55x41", "58x40"].map((s) => s.split("x").map(Number) as [number, number])
  const edges = (b: { x: number; y: number; w: number; h: number }): RectBox => ({
    left: b.x - b.w / 2,
    right: b.x + b.w / 2,
    top: b.y - b.h / 2,
    bottom: b.y + b.h / 2,
  })

  it("không chạm số khách, số lượt, dấu khách ngày trước và chữ trong ô", () => {
    for (const [w, h] of sizes) {
      for (const pad of [undefined, 4]) {
        for (const sessionFold of [false, true]) {
          for (const turns of [null, 2, 12]) {
            const g = getTableCornerGeometry(w, h, pad, { large: false, sessionFold })
            const bubble = edges(noteCornerBubble(g, turns))
            const name = `${w}x${h} nhóm ${pad} gấp ${sessionFold} lượt ${turns}`
            expect(bubble.left, name).toBeGreaterThanOrEqual(g.guestBadge.centerXFor(8) + g.guestBadge.widthFor(8) / 2)
            if (turns)
              expect(bubble.right, name).toBeLessThanOrEqual(
                g.turnBadge.centerXFor(turns) - g.turnBadge.widthFor(turns) / 2,
              )
            if (g.sessionFold) expect(bubble.right, name).toBeLessThanOrEqual(w / 2 - g.sessionFold.leg)
            const layout = resolveReceptionCellLayout({
              table: { code: "A3", w, h },
              strokeWidth: 2,
              claim: { displayName: "Nguyễn Hoàng Bảo Trâm" },
              subText: "20:30",
              phoneDigits: "257",
              timeIcon: true,
              suppressGuestName: false,
              large: false,
            })
            for (const text of textBoxes(layout)) expect(overlaps(text, bubble), name).toBe(false)
          }
        }
      }
    }
  })

  it("ô Phục vụ: chữ không chạm bong bóng", () => {
    for (const [w, h] of sizes) {
      for (const hasSessionFold of [false, true]) {
        for (const turnCount of [null, 2]) {
          const layout = resolveRegularCellLabelLayout({
            table: { code: "B11", w, h },
            strokeWidth: 2,
            claim: null,
            subText: "đang gọi",
            preferTimeIcon: false,
            suppressGuestName: true,
            showCountBadge: true,
            turnCount,
            isTurnAnchor: true,
            hasStaleMark: false,
            isAnchor: true,
            hasActiveClaim: true,
            cornerIcons: { bottomLeft: [], topRight: [], bottomRight: [] },
            hasSessionFold,
          })
          const g = getTableCornerGeometry(w, h, undefined, { large: false, sessionFold: hasSessionFold })
          const b = noteCornerBubble(g, turnCount)
          const k = b.h / 13.2
          const body = { ...edges(b), bottom: b.y + 3.8 * k }
          const tail = { left: b.x - 3 * k, right: b.x + 0.4 * k, top: body.bottom, bottom: b.y + 6.8 * k }
          expect(b.tail).toBe(!(hasSessionFold && turnCount))
          for (const shape of b.tail ? [body, tail] : [body])
            for (const text of textBoxes(layout)) expect(overlaps(text, shape)).toBe(false)
        }
      }
    }
  })

  it("chữ trong ô y hệt lúc không có ghi chú", () => {
    const texts = (html: string) => html.match(/<text[^>]*data-cell-label[^>]*>.*?<\/text>/g)
    const withNote = texts(render({ onOpenNote: () => {} }))
    expect(withNote).not.toBeNull()
    expect(withNote).toEqual(
      texts(render({ onOpenNote: () => {} }, undefined, [seatedState(1, claim({ note: null }))])),
    )
  })

  it("vùng chạm phủ hết bong bóng, chừa nửa dưới ô cho cửa sổ bàn", () => {
    for (const [w, h] of sizes) {
      const cell = { id: 1, x: 100, y: 100, w, h }
      const corner = noteBubbleHitBox(cell, [cell], false)
      for (const sessionFold of [false, true]) {
        for (const turns of [null, 2]) {
          const bubble = noteCornerBubble(getTableCornerGeometry(w, h, undefined, { large: false, sessionFold }), turns)
          const b = edges(bubble)
          const hit = reachCornerBubble(corner, bubble)
          expect(hit.left).toBeLessThanOrEqual(b.left)
          expect(hit.right).toBeGreaterThanOrEqual(b.right)
          expect(hit.top).toBeLessThanOrEqual(b.top)
          expect(hit.bottom).toBeGreaterThanOrEqual(b.bottom)
        }
      }
      expect(corner.right - corner.left).toBeGreaterThanOrEqual(30)
      expect(corner.bottom).toBeLessThanOrEqual(h * 0.15)
    }
  })
})

describe("vùng chạm bong bóng", () => {
  const cell = { id: 1, x: 100, y: 100, w: 56, h: 34 }
  it("nới 4 đơn vị ra ngoài ô khi chung quanh trống, không nới vào phần chữ", () => {
    const strip = noteBubbleBox(cell)
    expect(noteBubbleHitBox(cell, [cell], true)).toEqual({ left: strip.left, right: 32, top: -21, bottom: 21 })
  })
  it("không lấn ô bên cạnh: chỉ nới tới giữa khe", () => {
    const right = { id: 2, x: 159, y: 100, w: 56, h: 34 }
    const below = { id: 3, x: 100, y: 136, w: 56, h: 34 }
    const hit = noteBubbleHitBox(cell, [cell, right, below], true)
    expect(hit.right).toBeCloseTo(28 + 1.5)
    expect(hit.bottom).toBeCloseTo(17 + 1)
    expect(hit.top).toBe(-21)
  })
  it("ba quán: vùng chạm không đè lên ô nào khác", () => {
    for (const venue of [1, 11, 12]) {
      const all = getVenueLayout(venue).tables.map((t, id) => ({ id, x: t.x, y: t.y, w: t.w, h: t.h }))
      for (const t of all) {
        const hit = noteBubbleHitBox(t, all, venue !== 1)
        const abs = { left: t.x + hit.left, right: t.x + hit.right, top: t.y + hit.top, bottom: t.y + hit.bottom }
        for (const o of all) {
          if (o.id === t.id) continue
          const other = { left: o.x - o.w / 2, right: o.x + o.w / 2, top: o.y - o.h / 2, bottom: o.y + o.h / 2 }
          const self = { left: t.x - t.w / 2, right: t.x + t.w / 2, top: t.y - t.h / 2, bottom: t.y + t.h / 2 }
          if (!overlaps(self, other)) expect(overlaps(abs, other), `quán ${venue}`).toBe(false)
        }
      }
    }
  })
})

describe("bong bóng trên sơ đồ", () => {
  const onOpenNote = () => {}

  it("có ghi chú thì có một nút mang nhãn 'Ghi chú bàn A3'; không ghi chú thì sơ đồ y hệt trước", () => {
    const html = render({ onOpenNote })
    expect(html.match(/data-note-bubble="/g)).toHaveLength(1)
    expect(html).toContain('aria-label="Ghi chú bàn A3"')
    const blank = [seatedState(1, claim({ note: "  \n " }))]
    const plain = render({}, undefined, blank)
    expect(render({ onOpenNote }, undefined, blank)).toBe(plain)
    // Màn không gắn cửa sổ ghi chú (chọn bàn trong form, thu ngân) cũng không đổi.
    expect(render()).toBe(render({}, undefined, [seatedState(1, claim({ note: null }))]))
  })

  it("bàn ghép chỉ có một bong bóng, ở ô neo", () => {
    const shared = claim({ tableIds: [1, 2], groupId: 7, symbolNo: 1, groupDisplayCode: "G01" })
    const html = render(
      { onOpenNote },
      [table(), table({ id: 2, code: "A4", y: 440 })],
      [seatedState(1, shared), seatedState(2, shared)],
    )
    expect(html.match(/data-note-bubble="/g)).toHaveLength(1)
    expect(html.match(/data-note-hit="/g)).toHaveLength(1)
  })

  it("đang chọn bàn để xếp hoặc ghép: vẫn thấy bong bóng nhưng không nhận chạm", () => {
    for (const props of [{ pickable: new Set([1]) }, { onTableSweep: () => {} }]) {
      const html = render({ onOpenNote, ...props } as Partial<FloorCanvasProps>)
      expect(html).toContain("data-note-bubble=")
      expect(html).not.toContain("data-note-hit=")
    }
  })

  it("góc gấp phiên khác vẽ sau vùng chạm bong bóng nên vẫn bấm được", () => {
    const at = new Date("2026-12-29T16:00:00Z")
    const sessions = [
      {
        sessionNo: 1,
        kind: "visit",
        state: "seated",
        displayName: "Tùng",
        partySize: 4,
        arrivalAt: at,
        reservationId: null,
        visitId: 9,
        version: 1,
        claim: claim({ sessionNo: 1 }),
      },
      {
        sessionNo: 2,
        kind: "reservation",
        state: "reserved",
        displayName: "B",
        partySize: 2,
        arrivalAt: at,
        reservationId: 8,
        visitId: null,
        version: 1,
        claim: claim({ sessionNo: 2, kind: "reservation" }),
      },
    ]
    const html = render({ onOpenNote, onTableSessionClick: () => {} }, undefined, [
      seatedState(1, claim({ sessionNo: 1 }), { sessions } as never),
    ])
    expect(html.indexOf("data-note-hit=")).toBeGreaterThan(-1)
    expect(html.indexOf("data-session-fold-hit=")).toBeGreaterThan(html.indexOf("data-note-hit="))
  })

  it("chạm hoặc Enter/Space mở ghi chú, không lan ra bàn", () => {
    const onOpen = vi.fn()
    const el = NoteBubbleHit({ x: 0, y: 0, box: { left: 0, right: 10, top: 0, bottom: 10 }, label: "A3", onOpen })
    const props = el.props as {
      onClick: (e: MouseEvent) => void
      onKeyDown: (e: KeyboardEvent) => void
      tabIndex: number
      role: string
    }
    const event = { stopPropagation: vi.fn(), preventDefault: vi.fn() }
    props.onClick(event as never)
    props.onKeyDown({ ...event, key: "Enter" } as never)
    props.onKeyDown({ ...event, key: " " } as never)
    props.onKeyDown({ ...event, key: "a" } as never)
    expect(onOpen).toHaveBeenCalledTimes(3)
    expect(event.stopPropagation).toHaveBeenCalledTimes(3)
    expect(props).toMatchObject({ role: "button", tabIndex: 0 })
  })
})

describe("khách quầy bar", () => {
  const seat = table({ id: 3, code: "BAR5", kind: "BAR_SEAT", zoneCode: "BAR", w: 20, h: 20, seqNo: 5 })
  const states = new Map([[3, seatedState(3, claim({ tableIds: [3] }))]])

  it("dòng khách có ghi chú mang nút riêng, không lồng trong nút của dòng", () => {
    const rows = buildBarGuestRows({ tables: [seat], states })
    expect(rows[0]).toMatchObject({ tableId: 3, note: "Gần sân khấu" })
    const html = renderToStaticMarkup(createElement(BarGuestList, { rows, as: "html", onOpenNote: () => {} }))
    expect(html).toContain('aria-label="Ghi chú Bar5"')
    expect(html).not.toMatch(/<button(?:(?!<\/button>).)*<button/s)
    expect(renderToStaticMarkup(createElement(BarGuestList, { rows, as: "html" }))).not.toContain("Ghi chú Bar5")
  })

  it("ghế tròn trên sơ đồ không vẽ bong bóng", () => {
    expect(render({ onOpenNote: () => {} }, [seat], [states.get(3)!])).not.toContain("data-note-bubble=")
  })
})

describe("cửa sổ ghi chú", () => {
  it("hiện đủ ghi chú, giữ xuống dòng, cuộn khi dài, không chèn HTML", () => {
    const note = `dòng 1\ndòng 2 <b>x</b>\n${"a".repeat(500)}`
    const html = renderToStaticMarkup(createElement(NoteDialogBody, { note }))
    expect(html).toContain("dòng 1\ndòng 2 &lt;b&gt;x&lt;/b&gt;")
    expect(html).toContain("a".repeat(500))
    expect(html).toContain("whitespace-pre-wrap")
    expect(html).toContain("overflow-y-auto")
  })
})
