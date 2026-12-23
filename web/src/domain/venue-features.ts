/**
 * Việc 001 — tính năng của quán do máy chủ trả trong `GET /settings`, sửa ở Admin → Cấu hình.
 *
 * Để ngoài React vì cả lớp gọi API (`without-guest-mix.ts`) lẫn phần dựng text cũng đọc. `undefined` là chưa đọc được:
 * mỗi tính năng tự về mặc định của quán.
 */
export interface VenueFeatures {
  guestMix: boolean
}

const listeners = new Set<(features: VenueFeatures | undefined) => void>()
let current: VenueFeatures | undefined

export function applyVenueFeatures(next: VenueFeatures | undefined): void {
  if (next?.guestMix === current?.guestMix) return
  current = next
  for (const listener of listeners) listener(next)
}

export function subscribeVenueFeatures(listener: (features: VenueFeatures | undefined) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
