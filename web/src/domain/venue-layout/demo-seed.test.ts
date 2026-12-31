/// <reference types="node" />
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { BAR_SEAT_SIZE, barSeatCode } from "./types"
import { venue1 } from "./venue-1"

/**
 * Bản Dev lấy vị trí bàn 21GAM từ `demo.sql`, Production lấy từ database đã qua migration, và cả hai phải
 * bằng `venue-1.ts`. 31/12/2026: file seed bị bỏ quên khi dời Khu B, C (0065) nên sơ đồ Dev lệch 10 bàn.
 */
function seededTables() {
  const sql = readFileSync(new URL("../../../../api/database/seeds/demo.sql", import.meta.url), "utf8")
  const rows = sql.matchAll(/\(\d+,1,1,\d+,'([^']+)','(?:Bàn|Ghế Bar) [^']+','(?:TABLE|BAR_SEAT)',[^)]*?(\d+),(\d+),(\d+),(\d+)\)/g)
  return new Map(Array.from(rows, ([, code, x, y, w, h]) => [code, { x: +x, y: +y, w: +w, h: +h }]))
}

describe("dữ liệu mẫu của bản Dev", () => {
  it("đặt mọi bàn và ghế bar 21GAM đúng vị trí, đúng cỡ của sơ đồ", () => {
    const expected = new Map([
      ...venue1.tables.map((t) => [t.code, { x: t.x, y: t.y, w: t.w, h: t.h }] as const),
      ...venue1.barSeats.map((s) => [barSeatCode(s.no), { x: s.x, y: s.y, w: BAR_SEAT_SIZE, h: BAR_SEAT_SIZE }] as const),
    ])
    expect(Object.fromEntries(seededTables())).toEqual(Object.fromEntries(expected))
  })
})
