/** Blank (organization 12 / venue 12): sơ đồ dọc sinh từ `sources/blank.source.ts`. Không có quầy bar. */
import { portraitVenue } from "./portrait-venue"
import { BLANK_SOURCE } from "./sources/blank.source"

export const venue12 = portraitVenue({
  venueId: 12,
  source: BLANK_SOURCE,
  zones: [
    { code: "VIP", name: "VIP" },
    { code: "B", name: "Khu B" },
    { code: "S", name: "Khu S" },
    { code: "A", name: "Khu A" },
    { code: "DUNG", name: "Bàn Đứng" },
    { code: "N", name: "Khu N" },
  ],
  // Dải trống bên phải sơ đồ.
  waitlistAt: { x: 310, y: 120 },
  barFixtureId: null,
})
