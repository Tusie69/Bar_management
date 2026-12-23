import { useSyncExternalStore } from "react"
import { guestMixEnabled } from "./guest-mix-venue"
import { subscribeVenueFeatures } from "./venue-features"

const read = () => guestMixEnabled

/** Quán đang đếm khách theo tệp hay không; tự vẽ lại khi cờ đổi. */
export function useGuestMixEnabled(): boolean {
  return useSyncExternalStore(subscribeVenueFeatures, read, read)
}
