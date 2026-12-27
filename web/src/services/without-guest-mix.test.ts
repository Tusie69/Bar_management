import { expect, it, vi } from "vitest"
import { emptyGuestMix } from "@/domain/guest-mix"
import { supportsGuestMix } from "@/domain/guest-mix-venue"
import type { GamApi } from "./contracts"
import { withoutGuestMix } from "./without-guest-mix"

it("chỉ MID9 và Blank chia khách theo tệp", () => {
  expect([1, 11, 12].map(supportsGuestMix)).toEqual([false, true, true])
})

it("quán đang bật form nhóm khách thì gửi nguyên; đổi cờ có hiệu lực ngay ở lệnh sau", async () => {
  const createReservation = vi.fn()
  const others = {
    updateReservation: vi.fn(),
    checkIn: vi.fn(),
    seatWalkIn: vi.fn(),
    addWaitlist: vi.fn(),
    updateGuests: vi.fn(),
  }
  let on = true
  const api = withoutGuestMix({ createReservation, ...others } as unknown as GamApi, () => on)
  const input = { partySize: 5, guestMix: emptyGuestMix(5) } as never
  await api.createReservation(input)
  on = false
  await api.createReservation(input)
  expect(createReservation.mock.calls).toEqual([[input], [{ partySize: 5 }]])
})

it("21GAM: mọi lệnh có số khách đều bỏ guestMix, giữ nguyên phần còn lại", async () => {
  const methods = [
    "createReservation",
    "updateReservation",
    "checkIn",
    "seatWalkIn",
    "addWaitlist",
    "updateGuests",
  ] as const
  const sent = Object.fromEntries(methods.map((name) => [name, vi.fn()])) as Record<
    (typeof methods)[number],
    ReturnType<typeof vi.fn>
  >
  const api = withoutGuestMix({ ...sent } as unknown as GamApi)
  for (const name of methods) {
    await (api[name] as (input: unknown) => unknown)({ version: 3, guestCount: 5, guestMix: emptyGuestMix(5) })
    expect(sent[name]).toHaveBeenCalledExactlyOnceWith({ version: 3, guestCount: 5 })
  }
})
