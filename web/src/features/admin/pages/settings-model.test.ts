import { describe, expect, it } from "vitest"
import type { VenueSettingsView } from "@/domain/models"
import {
  buildUpdate,
  formValuesOf,
  hasIssues,
  isDirty,
  parseQuickTimes,
  shiftMoved,
  validateSettings,
  type SettingsFormValues,
} from "./settings-model"

const VIEW: VenueSettingsView = {
  quickTimes: ["21:00", "21:30", "22:00", "22:30"],
  upcomingMinutes: 10,
  noShowMinutes: 30,
  businessDayStartLocal: "17:00:00",
  businessDayCutoffLocal: "05:00:00",
}

const limits = { lateWarningMinutes: 15 }
const values = (patch: Partial<SettingsFormValues> = {}): SettingsFormValues => ({ ...formValuesOf(VIEW), ...patch })

describe("formValuesOf", () => {
  it("rút giờ ca về HH:mm và ghép giờ nhanh thành một dòng", () => {
    expect(formValuesOf(VIEW)).toEqual({
      quickTimes: "21:00, 21:30, 22:00, 22:30",
      upcomingMinutes: "10",
      noShowMinutes: "30",
      startLocal: "17:00",
      cutoffLocal: "05:00",
      // Máy chủ chưa trả công tắc = đang tự đếm.
      autoOutCancelCount: true,
    })
  })
})

describe("21/12/2026 — công tắc tự đếm bàn out / bàn hủy", () => {
  it("đổi thì bật nút Lưu và gửi lên; không đổi thì không gửi", () => {
    expect(isDirty(values({ autoOutCancelCount: false }), VIEW)).toBe(true)
    expect(buildUpdate(values({ autoOutCancelCount: false }), VIEW)).toMatchObject({ autoOutCancelCount: false })
    expect(buildUpdate(values(), VIEW)).not.toHaveProperty("autoOutCancelCount")
    const off = { ...VIEW, autoOutCancelCount: false }
    expect(isDirty(formValuesOf(off), off)).toBe(false)
  })
})

describe("parseQuickTimes", () => {
  it.each([
    ["21:00, 21:30", ["21:00", "21:30"]],
    ["21:00 21:30", ["21:00", "21:30"]],
    ["  21:00 ,, 21:30  ", ["21:00", "21:30"]],
    ["", []],
  ])("tách %j", (raw, expected) => {
    expect(parseQuickTimes(raw)).toEqual(expected)
  })
})

describe("validateSettings", () => {
  it("giá trị đang lưu thì không có lỗi nào", () => {
    expect(validateSettings(values(), limits)).toEqual({})
    expect(hasIssues({})).toBe(false)
  })

  it("đòi ít nhất một mốc giờ nhanh", () => {
    expect(validateSettings(values({ quickTimes: "   " }), limits).quickTimes).toMatch(/ít nhất một/)
  })

  it("chặn quá 24 mốc giờ", () => {
    const many = Array.from({ length: 25 }, (_, index) => `19:${String(index).padStart(2, "0")}`).join(", ")
    expect(validateSettings(values({ quickTimes: many }), limits).quickTimes).toMatch(/Tối đa 24/)
  })

  it.each([
    ["21:60", /không phải giờ dạng HH:mm/],
    ["9:30", /không phải giờ dạng HH:mm/],
    // 18:00 nằm trước cửa sổ nhận booking 19:00–01:00, giống `validQuickTimes` của API.
    ["18:00", /ngoài cửa sổ nhận booking/],
    ["02:00", /ngoài cửa sổ nhận booking/],
  ])("từ chối mốc giờ %s", (time, pattern) => {
    expect(validateSettings(values({ quickTimes: time }), limits).quickTimes).toMatch(pattern)
  })

  it("từ chối mốc giờ trùng", () => {
    expect(validateSettings(values({ quickTimes: "21:00, 21:00" }), limits).quickTimes).toMatch(/hai lần/)
  })

  it.each(["0", "241", "", "10.5", "-1", "abc"])("từ chối cửa sổ sắp đến %j", (raw) => {
    expect(validateSettings(values({ upcomingMinutes: raw }), limits).upcomingMinutes).toBeDefined()
  })

  it("mốc không tới phải lớn hơn mốc đến muộn của quán", () => {
    expect(validateSettings(values({ noShowMinutes: "15" }), limits).noShowMinutes).toMatch(/15 phút/)
    expect(validateSettings(values({ noShowMinutes: "16" }), limits).noShowMinutes).toBeUndefined()
  })

  it("chưa tải được danh mục thì bỏ qua giới hạn dưới và để máy chủ từ chối", () => {
    expect(validateSettings(values({ noShowMinutes: "1" }), { lateWarningMinutes: null }).noShowMinutes).toBeUndefined()
  })

  it.each([
    ["17:0", "05:00"],
    ["17:00", "5:00"],
  ])("đòi giờ ca dạng HH:mm (%s → %s)", (startLocal, cutoffLocal) => {
    expect(validateSettings(values({ startLocal, cutoffLocal }), limits).shift).toMatch(/dạng HH:mm/)
  })

  it("ca không bao trọn cửa sổ nhận booking thì bị chặn", () => {
    // Mở 20:00 sẽ nhận một booking 19:00 mà quán không thể xếp chỗ.
    expect(validateSettings(values({ startLocal: "20:00" }), limits).shift).toMatch(/bao trọn cửa sổ/)
    // Cắt 23:00 thì không phục vụ nổi khách hẹn 00:30.
    expect(validateSettings(values({ cutoffLocal: "23:00" }), limits).shift).toMatch(/bao trọn cửa sổ/)
  })
})

describe("isDirty", () => {
  it("đổi khoảng trắng của ô giờ nhanh không tính là có thay đổi", () => {
    expect(isDirty(values({ quickTimes: "21:00 21:30 22:00 22:30" }), VIEW)).toBe(false)
    expect(isDirty(values({ upcomingMinutes: " 10 " }), VIEW)).toBe(false)
  })

  it.each([
    { quickTimes: "21:00" },
    { upcomingMinutes: "20" },
    { noShowMinutes: "40" },
    { startLocal: "18:00" },
    { cutoffLocal: "04:00" },
  ])("nhận ra thay đổi thật %j", (patch) => {
    expect(isDirty(values(patch), VIEW)).toBe(true)
  })

  it("đổi thứ tự mốc giờ nhanh là một thay đổi thật", () => {
    expect(isDirty(values({ quickTimes: "21:30, 21:00, 22:00, 22:30" }), VIEW)).toBe(true)
  })
})

describe("buildUpdate", () => {
  it("KHÔNG gửi cặp giờ ca khi ca không đổi", () => {
    // Gửi kèm một ca không đổi sẽ chạm guard "còn lượt khách đang ngồi" của
    // backend và chặn luôn một thao tác chỉ sửa mốc cảnh báo.
    const update = buildUpdate(values({ noShowMinutes: "45" }), VIEW)
    expect(update).toEqual({ quickTimes: VIEW.quickTimes, upcomingMinutes: 10, noShowMinutes: 45 })
    expect("businessDayStartLocal" in update).toBe(false)
  })

  it("gửi cặp giờ ca dạng HH:mm:ss khi ca đổi", () => {
    expect(shiftMoved(values({ startLocal: "16:00" }), VIEW)).toBe(true)
    expect(buildUpdate(values({ startLocal: "16:00" }), VIEW)).toEqual({
      quickTimes: VIEW.quickTimes,
      upcomingMinutes: 10,
      noShowMinutes: 30,
      businessDayStartLocal: "16:00:00",
      businessDayCutoffLocal: "05:00:00",
    })
  })

  it("chỉ gõ lại cùng giờ ca thì không coi là đổi", () => {
    expect(shiftMoved(values({ startLocal: "17:00", cutoffLocal: "05:00" }), VIEW)).toBe(false)
  })
})
