import type { GamApi } from "./contracts"

/**
 * Quán không chia tệp (21GAM) chỉ gửi tổng số khách: bản ghi ở lại "chưa phân loại" thay vì thành toàn
 * khách Việt. Chặn ở một chỗ để không form nào sót. Ghi đè thẳng lên `api` được truyền vào.
 */
export function withoutGuestMix<T extends GamApi>(api: T): T {
  const createReservation = api.createReservation.bind(api)
  const updateReservation = api.updateReservation.bind(api)
  const checkIn = api.checkIn.bind(api)
  const seatWalkIn = api.seatWalkIn.bind(api)
  const addWaitlist = api.addWaitlist.bind(api)
  const overrides: Partial<GamApi> = {
    createReservation: ({ guestMix: _mix, ...input }) => createReservation(input),
    updateReservation: ({ guestMix: _mix, ...input }) => updateReservation(input),
    checkIn: ({ guestMix: _mix, ...input }) => checkIn(input),
    seatWalkIn: ({ guestMix: _mix, ...input }) => seatWalkIn(input),
    addWaitlist: ({ guestMix: _mix, ...input }) => addWaitlist(input),
  }
  return Object.assign(api, overrides)
}
