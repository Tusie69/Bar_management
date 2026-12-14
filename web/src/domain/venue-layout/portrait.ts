/**
 * Đổi một sơ đồ vẽ NGANG (toạ độ pixel đọc từ ảnh) thành sơ đồ DỌC trong khung
 * 374 x 732 của app: xoay 90° theo chiều kim đồng hồ, co giãn đều cho vừa
 * trong tường rồi căn giữa. Dùng cho các cơ sở mà người dùng gửi sơ đồ ngang.
 */
import type { BarSeatSpec, FixtureKind, FixtureSpec, TableSpec, ZoneCode } from "./types"

/** Một bàn hoặc ghế bar trên ảnh; (cx, cy) là TÂM, w/h theo pixel ảnh. */
export interface ImageSpot {
  code: string
  displayName: string
  /** Tên ngắn trên ô bàn thay cho mã (xem `TableSpec.label`). */
  label?: string
  zone: ZoneCode
  kind: "TABLE" | "BAR_SEAT"
  seqNo?: number
  cx: number
  cy: number
  w: number
  h: number
}

/** Khối cố định (quầy, bếp, cửa) trên ảnh; (x, y) là góc trái trên. */
export interface ImageFixture {
  id: string
  kind: FixtureKind
  label: string
  x: number
  y: number
  w: number
  h: number
}

export interface ImagePlan {
  imageW: number
  imageH: number
  spots: ImageSpot[]
  fixtures: ImageFixture[]
}

export interface PortraitPlan {
  tables: TableSpec[]
  barSeats: BarSeatSpec[]
  fixtures: FixtureSpec[]
  scale: number
}

/** Mặt trong tường, chung cho mọi cơ sở (= WALL_BOUNDS). */
const WALL = { x: 2, y: 2, w: 370, h: 702 }

interface RBox {
  cx: number
  cy: number
  w: number
  h: number
}

export type Padding = number | { top: number; right: number; bottom: number; left: number }

export function toPortrait(plan: ImagePlan, opts: { padding?: Padding; minTable?: number } = {}): PortraitPlan {
  const raw = opts.padding ?? 16
  const pad = typeof raw === "number" ? { top: raw, right: raw, bottom: raw, left: raw } : raw
  const minTable = opts.minTable ?? 32
  // Xoay chiều kim đồng hồ: (x, y) -> (imageH - y, x); rộng/cao đổi chỗ.
  const rotate = (cx: number, cy: number, w: number, h: number): RBox => ({ cx: plan.imageH - cy, cy: cx, w: h, h: w })
  const spots = plan.spots.map((s) => ({ s, r: rotate(s.cx, s.cy, s.w, s.h) }))
  const fixtures = plan.fixtures.map((f) => ({ f, r: rotate(f.x + f.w / 2, f.y + f.h / 2, f.w, f.h) }))
  const all = [...spots.map((x) => x.r), ...fixtures.map((x) => x.r)]
  const minX = Math.min(...all.map((b) => b.cx - b.w / 2))
  const maxX = Math.max(...all.map((b) => b.cx + b.w / 2))
  const minY = Math.min(...all.map((b) => b.cy - b.h / 2))
  const maxY = Math.max(...all.map((b) => b.cy + b.h / 2))
  const bw = Math.max(maxX - minX, 1)
  const bh = Math.max(maxY - minY, 1)
  const availW = WALL.w - pad.left - pad.right
  const availH = WALL.h - pad.top - pad.bottom
  const k = Math.min(availW / bw, availH / bh)
  const offX = WALL.x + pad.left + (availW - bw * k) / 2
  const offY = WALL.y + pad.top + (availH - bh * k) / 2
  const place = (b: RBox) => ({
    x: Math.round(offX + (b.cx - minX) * k),
    y: Math.round(offY + (b.cy - minY) * k),
    w: Math.round(b.w * k),
    h: Math.round(b.h * k),
  })

  const tables: TableSpec[] = []
  const barSeats: BarSeatSpec[] = []
  for (const { s, r } of spots) {
    const p = place(r)
    if (s.kind === "BAR_SEAT") {
      barSeats.push({ no: s.seqNo ?? 0, x: p.x, y: p.y })
      continue
    }
    tables.push({
      code: s.code,
      zone: s.zone,
      x: p.x,
      y: p.y,
      w: Math.max(p.w, minTable),
      h: Math.max(p.h, minTable),
      capacity: 4,
      isSpare: false,
      seating: "none",
      ...(s.label ? { label: s.label } : {}),
    })
  }

  const fixtureSpecs: FixtureSpec[] = fixtures.map(({ f, r }) => {
    const p = place(r)
    const left = p.x - Math.round(p.w / 2)
    const top = p.y - Math.round(p.h / 2)
    return {
      id: f.id,
      kind: f.kind,
      d: `M${left} ${top} H${left + p.w} V${top + p.h} H${left} Z`,
      label: f.label,
      // Khối dọc thì nhãn xoay theo, như dải quầy bar ở cơ sở 1.
      labelAt: { x: p.x, y: p.y, ...(p.h > p.w * 1.5 ? { rotate: -90 } : {}) },
      estimated: false,
    }
  })

  return { tables, barSeats, fixtures: fixtureSpecs, scale: k }
}
