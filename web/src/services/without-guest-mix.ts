import type { GuestMix } from "@/domain/guest-mix"
import type { GamApi } from "./contracts"

/**
 * Quán không chia tệp (21GAM) chỉ gửi tổng số khách: bản ghi ở lại "chưa phân loại" thay vì thành toàn
 * khách Việt. Chặn ở một chỗ để không form nào sót. Ghi đè thẳng lên `api` được truyền vào.
 * `enabled` được hỏi lại ở mỗi lệnh vì cờ của quán đổi được khi app đang mở.
 */
export function withoutGuestMix<T extends GamApi>(api: T, enabled: () => boolean = () => false): T {
  const strip = <I extends { guestMix?: GuestMix | null }>(input: I): I => {
    if (enabled()) return input
    const { guestMix: _mix, ...rest } = input
    return rest as I
  }
  const createReservation = api.createReservation.bind(api)
  const updateReservation = api.updateReservation.bind(api)
  const checkIn = api.checkIn.bind(api)
  const seatWalkIn = api.seatWalkIn.bind(api)
  const addWaitlist = api.addWaitlist.bind(api)
  const updateGuests = api.updateGuests.bind(api)
  const overrides: Partial<GamApi> = {
    createReservation: (input) => createReservation(strip(input)),
    updateReservation: (input) => updateReservation(strip(input)),
    checkIn: (input) => checkIn(strip(input)),
    seatWalkIn: (input) => seatWalkIn(strip(input)),
    addWaitlist: (input) => addWaitlist(strip(input)),
    updateGuests: (input) => updateGuests(strip(input)),
  }
  return Object.assign(api, overrides)
}
