import { runtimeConfig } from "@/config/runtime"
import { VENUE_META } from "./venue-layout/venue-data"

/** Chốt 23/12/2026: chỉ MID9 và Blank đếm khách theo tệp; 21GAM giữ form số khách cũ. */
export function supportsGuestMix(venueId: number): boolean {
  const code = VENUE_META[venueId]?.code
  return code === "MID9" || code === "BLANK"
}

export const guestMixEnabled = supportsGuestMix(runtimeConfig.venueId)
