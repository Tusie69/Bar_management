import { describe, expect, it } from "vitest"
import type { FloorTableState } from "@/domain/models"
import { fromVenueLocal } from "@/lib/time"
import { bookingAllowedHint, bookingBlockedHint, earliestBooking } from "./booking-hint"

const at = (hhmm: string, day = "2026-12-21") => fromVenueLocal(day, hhmm)
const states = (entries: Array<[number, Date | null | undefined]>) =>
  new Map(
    entries.map(([tableId, nextBookingAt]) => [tableId, { tableId, claim: null, nextBookingAt }]),
  ) as unknown as Map<number, FloorTableState>

describe("21/12/2026 — giờ đặt sớm nhất của các bàn", () => {
  it("không bàn nào có lịch (hoặc trường vắng như màn Lễ tân): null", () => {
    expect(
      earliestBooking(
        states([
          [1, undefined],
          [2, null],
        ]),
        [1, 2, 3],
      ),
    ).toBeNull()
  })

  it("hai lịch: trả lịch sớm hơn kèm bàn có lịch đó", () => {
    expect(
      earliestBooking(
        states([
          [4, at("21:30")],
          [5, at("20:00")],
        ]),
        [4, 5],
      ),
    ).toEqual({ tableId: 5, at: at("20:00") })
  })

  it("so theo thời điểm: 23:30 sớm hơn 00:30 sáng hôm sau dù chữ nhỏ hơn", () => {
    const found = earliestBooking(
      states([
        [4, at("00:30", "2026-12-22")],
        [5, at("23:30")],
      ]),
      [4, 5],
    )
    expect(found?.tableId).toBe(5)
  })

  it("chỉ xét các bàn được hỏi", () => {
    expect(
      earliestBooking(
        states([
          [4, at("21:30")],
          [5, at("20:00")],
        ]),
        [4],
      ),
    ).toEqual({ tableId: 4, at: at("21:30") })
  })
})

describe("21/12/2026 — câu nhắc giờ đặt", () => {
  it("câu chữ đúng theo thiết kế", () => {
    expect(bookingAllowedHint("A4", at("21:30"))).toBe("A4 có lịch đặt 21:30. Vẫn chuyển được.")
    expect(bookingBlockedHint("A4", at("21:30"))).toBe("A4 có lịch đặt 21:30. Nhờ Lễ tân đổi.")
  })
})
