import { describe, expect, it, vi } from "vitest"
import {
  editedGuests,
  emptyGuestMix,
  foreignGuests,
  guestCountText,
  guestMixError,
  guestMixStatistics,
  guestMixText,
  guestMixTotal,
  sameGuestMix,
  setGuestGroup,
  type GuestMix,
} from "./guest-mix"

// Quán có chia khách theo tệp (MID9, Blank); mặc định của bộ test là 21GAM, không chia.
vi.mock("@/domain/guest-mix-venue", () => ({ guestMixEnabled: true }))

const mix = (patch: Partial<GuestMix> = {}): GuestMix => ({ ...emptyGuestMix(0), ...patch })

describe("guest-mix", () => {
  it("khởi tạo toàn khách Việt", () => {
    expect(emptyGuestMix(4)).toEqual({ local: 4, russian: 0, european: 0, asian: 0, foreignUnknown: 0 })
  })

  it("cộng đúng năm tệp, bỏ qua số chưa phân loại đi kèm trong báo cáo", () => {
    const totals = { ...mix({ local: 2, russian: 3, asian: 1, foreignUnknown: 1 }), unclassified: 9 }
    expect(guestMixTotal(totals)).toBe(7)
    expect(foreignGuests(totals)).toBe(5)
  })

  it.each([
    [null, ""],
    [undefined, ""],
    [mix({ local: 5 }), ""],
    [mix({ local: 2, russian: 3 }), "2 Việt, 3 Nga"],
    [mix({ european: 2, asian: 1, foreignUnknown: 4 }), "2 Âu, 1 Á, 4 nước ngoài"],
  ])("chữ tệp khách giống máy chủ: %j", (value, text) => {
    expect(guestMixText(value)).toBe(text)
  })

  it("dòng thống kê Zalo giống máy chủ", () => {
    expect(guestMixStatistics(undefined, 0)).toEqual([])
    expect(guestMixStatistics({ ...mix({ local: 10, russian: 3, european: 2 }), unclassified: 0 }, 15)).toEqual([
      "Tổng khách Việt: 10",
      "Tổng khách nước ngoài: 5 (Nga 3, Châu Âu 2, Châu Á 0)",
    ])
    expect(guestMixStatistics({ ...mix({ local: 1, foreignUnknown: 2 }), unclassified: 4 }, 9)).toEqual([
      "Tổng khách Việt: 1",
      "Tổng khách nước ngoài: 2 (Nga 0, Châu Âu 0, Châu Á 0, Chưa rõ 2)",
      "Khách chưa phân loại: 4",
      "Lưu ý: hệ thống đếm 7 khách, Tổng khách ghi 9 vì có số Lễ tân tự điền",
    ])
  })

  it("so sánh hai tệp, null khác với toàn khách Việt", () => {
    expect(sameGuestMix(null, undefined)).toBe(true)
    expect(sameGuestMix(null, mix({ local: 2 }))).toBe(false)
    expect(sameGuestMix(mix({ local: 2 }), mix({ local: 2 }))).toBe(true)
    expect(sameGuestMix(mix({ local: 2 }), mix({ asian: 2 }))).toBe(false)
  })

  it("kiểm tệp gửi lên cùng câu lỗi với máy chủ", () => {
    expect(guestMixError(mix({ local: 2, russian: 1 }), 3)).toBeNull()
    expect(guestMixError(mix({ local: 2 }), 3)).toBe("Tổng khách theo tệp phải bằng số khách.")
    expect(guestMixError(mix({ local: 4, russian: -1 }), 3)).toBe("Số khách theo tệp phải là số nguyên từ 0 trở lên.")
    expect(guestMixError(mix({ local: 1.5, russian: 1.5 }), 3)).toBe(
      "Số khách theo tệp phải là số nguyên từ 0 trở lên.",
    )
  })
})

describe("editedGuests", () => {
  const stored = { partySize: 4, guestMix: null }
  it("không chạm vào thì không gửi tệp", () => {
    expect(editedGuests(stored, null)).toEqual({ partySize: 4 })
    const classified = { partySize: 4, guestMix: mix({ local: 4 }) }
    expect(editedGuests(classified, { ...classified.guestMix })).toEqual({ partySize: 4 })
  })
  it("đã phân loại hoặc đổi số thì gửi tổng kèm tệp", () => {
    expect(editedGuests(stored, emptyGuestMix(4))).toEqual({ partySize: 4, guestMix: mix({ local: 4 }) })
    const edited = mix({ local: 1, asian: 5 })
    expect(editedGuests({ partySize: 4, guestMix: mix({ local: 4 }) }, edited)).toEqual({
      partySize: 6,
      guestMix: edited,
    })
  })
  it("chữ số khách kèm tệp trên một dòng", () => {
    expect(guestCountText(stored)).toBe("4 khách")
    expect(guestCountText({ partySize: 5, guestMix: mix({ local: 2, russian: 3 }) })).toBe("5 khách (2 Việt, 3 Nga)")
  })
})

describe("setGuestGroup", () => {
  it("thêm khách nước ngoài thì giữ nguyên số khách Việt", () => {
    expect(setGuestGroup(emptyGuestMix(4), "russian", 1, 60)).toEqual(mix({ local: 4, russian: 1 }))
  })
  it("tổng không xuống dưới 1, nhưng bàn toàn khách nước ngoài thì Việt về 0 được", () => {
    expect(setGuestGroup(emptyGuestMix(1), "local", 0, 60)).toEqual(emptyGuestMix(1))
    expect(setGuestGroup(mix({ local: 1, russian: 2 }), "local", 0, 60)).toEqual(mix({ russian: 2 }))
    expect(setGuestGroup(mix({ russian: 1 }), "russian", 0, 60)).toEqual(mix({ russian: 1 }))
  })
  it("tổng không vượt giới hạn của form", () => {
    expect(setGuestGroup(mix({ local: 58, asian: 2 }), "asian", 3, 60)).toEqual(mix({ local: 58, asian: 2 }))
    expect(setGuestGroup(mix({ local: 1, asian: 2 }), "local", 999, 500).local).toBe(498)
  })
  it("bản ghi cũ đã vượt giới hạn vẫn giảm từng người, không nhảy số", () => {
    expect(setGuestGroup(emptyGuestMix(70), "local", 69, 60).local).toBe(69)
    expect(setGuestGroup(emptyGuestMix(70), "local", 71, 60).local).toBe(70)
  })
})
