import { runtimeConfig } from "@/config/runtime"
import { useSession } from "@/state/session"
import { VENUE_META } from "@/domain/venue-layout/venue-data"

export function supportsStandingGuests(venueId: number) {
  return VENUE_META[venueId]?.code === "MID9"
}

export function useStandingGuestsSupported() {
  return useSession((state) => supportsStandingGuests(state.principal?.venueId ?? runtimeConfig.venueId))
}
