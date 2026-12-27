import { describe, expect, it, vi } from "vitest"
import {
  addToGuestTotals,
  editedGuests,
  emptyGuestMix,
  emptyGuestMixTotals,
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

const KOREAN = { chinese: 0, indian: 0, japanese: 0, korean: 1 }
const totalsOf = (value: GuestMix, unclassified = 0) => {
  const totals = emptyGuestMixTotals()
  addToGuestTotals(totals, value, guestMixTotal(value))
  addToGuestTotals(totals, null, unclassified)
  return totals
}

describe("guest-mix", () => {
  it("khởi tạo toàn khách Việt", () => {
    expect(emptyGuestMix(4)).toEqual({ local: 4, russian: 0, european: 0, asian: 0, foreignUnknown: 0 })
  })

  it("cộng đúng năm tệp, bỏ qua số chưa phân loại đi kèm trong báo cáo", () => {
    const totals = totalsOf(mix({ local: 2, russian: 3, asian: 1, foreignUnknown: 1 }), 9)
    expect(guestMixTotal(totals)).toBe(7)
    expect(foreignGuests(totals)).toBe(5)
  })

  it.each([
    [null, ""],
    [undefined, ""],
    [mix({ local: 5 }), ""],
    [mix({ local: 2, russian: 3 }), "Local 2, NNN Nga 3"],
    [mix({ european: 2, asian: 1, foreignUnknown: 4 }), "NNN Âu 2, NNN chưa rõ 4, NNN Á 1"],
    [mix({ local: 2, russian: 2, asian: 1, asianDetail: KOREAN }), "Local 2, NNN Nga 2, NNN Á 1: Hàn 1"],
    [mix({ asian: 3, asianDetail: KOREAN }), "NNN Á 3: Hàn 1, Á khác 2"],
  ])("chữ tệp khách giống máy chủ: %j", (value, text) => {
    expect(guestMixText(value)).toBe(text)
  })

  it("dòng thống kê Zalo giống máy chủ", () => {
    expect(guestMixStatistics(undefined, 0)).toEqual([])
    expect(guestMixStatistics(totalsOf(mix({ local: 10, russian: 3, european: 2 })), 15)).toEqual([
      "Tổng khách Local: 10",
      "Tổng khách NNN: 5 (NNN Âu 2, NNN Nga 3, NNN Á 0)",
    ])
    const asian = totalsOf(mix({ asian: 3, asianDetail: KOREAN }))
    addToGuestTotals(asian, mix({ local: 1, asian: 2 }), 3)
    expect(guestMixStatistics(asian, 6)).toEqual([
      "Tổng khách Local: 1",
      "Tổng khách NNN: 5 (NNN Âu 0, NNN Nga 0, NNN Á 5: Hàn 1, Á khác 2, chưa tách nước 2)",
    ])
    expect(guestMixStatistics(totalsOf(mix({ local: 1, foreignUnknown: 2 }), 4), 9)).toEqual([
      "Tổng khách Local: 1",
      "Tổng khách NNN: 2 (NNN Âu 0, NNN Nga 0, Chưa rõ 2, NNN Á 0)",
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
    expect(guestMixError(mix({ local: 2 }), 3)).toBe("Tổng khách theo quốc tịch phải bằng số khách.")
    expect(guestMixError(mix({ local: 4, russian: -1 }), 3)).toBe(
      "Số khách theo quốc tịch phải là số nguyên từ 0 trở lên.",
    )
    expect(guestMixError(mix({ local: 1.5, russian: 1.5 }), 3)).toBe(
      "Số khách theo quốc tịch phải là số nguyên từ 0 trở lên.",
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
  it("mở phân loại rồi để mọi ô bằng 0 thì coi như chưa chạm", () => {
    expect(editedGuests(stored, emptyGuestMix(0))).toEqual({ partySize: 4 })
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
    expect(guestCountText({ partySize: 5, guestMix: mix({ local: 2, russian: 3 }) })).toBe(
      "5 khách (Local 2, NNN Nga 3)",
    )
  })
})

describe("setGuestGroup", () => {
  it("thêm khách nước ngoài thì giữ nguyên số khách Việt", () => {
    expect(setGuestGroup(emptyGuestMix(4), "russian", 1, 60)).toEqual(mix({ local: 4, russian: 1 }))
  })
  it("mọi ô về 0 được: nơi gửi mới chặn", () => {
    expect(setGuestGroup(emptyGuestMix(1), "local", 0, 60)).toEqual(emptyGuestMix(0))
    expect(setGuestGroup(mix({ asian: 1, asianDetail: KOREAN }), "korean", 0, 60)).toEqual(emptyGuestMix(0))
  })
  it("chưa tách nước: sửa ô khác vẫn là chưa tách, thêm một nước mới thành đã tách", () => {
    const old = mix({ local: 1, asian: 2 })
    expect(setGuestGroup(old, "local", 3, 60)).toEqual(mix({ local: 3, asian: 2 }))
    expect(setGuestGroup(old, "otherAsian", 3, 60)).toEqual(mix({ local: 1, asian: 3 }))
    expect(setGuestGroup(old, "korean", 1, 60)).toEqual(mix({ local: 1, asian: 3, asianDetail: KOREAN }))
  })
  it("tổng không vượt giới hạn của form", () => {
    expect(setGuestGroup(mix({ local: 58, asian: 2 }), "otherAsian", 3, 60)).toEqual(mix({ local: 58, asian: 2 }))
    expect(setGuestGroup(mix({ local: 1, asian: 2 }), "local", 999, 500).local).toBe(498)
  })
  it("bản ghi cũ đã vượt giới hạn vẫn giảm từng người, không nhảy số", () => {
    expect(setGuestGroup(emptyGuestMix(70), "local", 69, 60).local).toBe(69)
    expect(setGuestGroup(emptyGuestMix(70), "local", 71, 60).local).toBe(70)
  })
})
