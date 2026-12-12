import { describe, expect, test } from "vitest"
import { TABLES, getVenueLayout } from "@/domain/venue-layout"

import { venue1Geometry as snapshot } from "./__snapshots__/venue-1.geometry"

describe("venue layout registry", () => {
  test("venue 1 layout không đổi so với snapshot trước khi tách", () => {
    const l = getVenueLayout(1)
    const actual = JSON.parse(
      JSON.stringify({
        FLOOR_W: l.floorW,
        FLOOR_H: l.floorH,
        WALL_BOUNDS: l.wallBounds,
        WAITLIST_MARKER: l.waitlistMarker,
        TABLES: l.tables,
        BAR_SEATS: l.barSeats,
        ZONES: l.zones,
        COMBINATIONS: l.combinations,
        FIXTURES: l.fixtures,
        outerWall: l.outerWallPath(),
        outerWall13: l.outerWallPath(1.3),
        entrance: l.entrancePath?.(),
        entrance13: l.entrancePath?.(1.3),
        barGuestListBounds: l.barGuestListBounds,
        barObstacle: l.barObstacle,
      }),
    )
    expect(actual).toEqual(snapshot)
  })

  test("venue chưa có sơ đồ thì báo lỗi rõ", () => {
    expect(() => getVenueLayout(99)).toThrow("Chưa có sơ đồ bàn cho cơ sở 99.")
  })

  test("re-export mặc định là venue 1 khi VITE_VENUE_ID không đặt", () => {
    expect(TABLES).toBe(getVenueLayout(1).tables)
  })
})
