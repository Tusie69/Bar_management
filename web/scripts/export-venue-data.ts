/**
 * Sinh api/database/venues/venue-<id>.json từ sơ đồ web của các cơ sở mới.
 * Chạy: pnpm --dir web venues:export  (rồi commit file JSON đổi theo).
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { VENUE_META, buildVenueData } from "../src/domain/venue-layout/venue-data"
import { venue11 } from "../src/domain/venue-layout/venue-11"
import { venue12 } from "../src/domain/venue-layout/venue-12"

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "api", "database", "venues")
mkdirSync(outDir, { recursive: true })
for (const layout of [venue11, venue12]) {
  const meta = VENUE_META[layout.venueId]
  if (!meta) throw new Error(`Thiếu VENUE_META cho cơ sở ${layout.venueId}`)
  const file = join(outDir, `venue-${layout.venueId}.json`)
  writeFileSync(file, JSON.stringify(buildVenueData(layout, meta), null, 2) + "\n")
  console.log(`Đã ghi ${file}`)
}
