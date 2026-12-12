/** MID9 (organization 11 / venue 11): sơ đồ dọc sinh từ `sources/mid9.source.ts`. */
import { portraitVenue } from "./portrait-venue"
import { MID9_SOURCE } from "./sources/mid9.source"

export const venue11 = portraitVenue({
  venueId: 11,
  source: MID9_SOURCE,
  zones: [
    { code: "V", name: "Khu V" },
    { code: "D", name: "Khu D" },
    { code: "BAR", name: "Quầy Bar" },
    { code: "E", name: "Khu E" },
    { code: "G", name: "Khu G" },
  ],
  // Khoảng trống bên phải, dưới đầu quầy bar, trên khu G.
  waitlistAt: { x: 310, y: 560 },
  barFixtureId: "bar",
})
