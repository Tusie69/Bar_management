import { runtimeConfig } from "@/config/runtime"
import { subscribeVenueFeatures } from "./venue-features"
import { VENUE_META } from "./venue-layout/venue-data"

/** Mặc định khi chưa đọc được cấu hình (chốt 23/12/2026): chỉ MID9 và Blank đếm khách theo tệp. */
export function supportsGuestMix(venueId: number): boolean {
  const code = VENUE_META[venueId]?.code
  return code === "MID9" || code === "BLANK"
}

/** Giá trị đang có hiệu lực. Component phải đọc qua `useGuestMixEnabled` để vẽ lại khi Admin đổi cờ. */
export let guestMixEnabled = supportsGuestMix(runtimeConfig.venueId)

// Đăng ký lúc nạp module, tức là trước mọi component, nên component nghe sau luôn đọc được giá trị mới.
subscribeVenueFeatures((features) => {
  guestMixEnabled = features?.guestMix ?? supportsGuestMix(runtimeConfig.venueId)
})
