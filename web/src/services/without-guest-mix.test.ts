import { expect, it, vi } from "vitest"
import { emptyGuestMix } from "@/domain/guest-mix"
import { supportsGuestMix } from "@/domain/guest-mix-venue"
import type { GamApi } from "./contracts"
import { withoutGuestMix } from "./without-guest-mix"

it("chỉ MID9 và Blank chia khách theo tệp", () => {
  expect([1, 11, 12].map(supportsGuestMix)).toEqual([false, true, true])
})

it("21GAM: mọi lệnh có số khách đều bỏ guestMix, giữ nguyên phần còn lại", async () => {
  const methods = ["createReservation", "updateReservation", "checkIn", "seatWalkIn", "addWaitlist"] as const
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
