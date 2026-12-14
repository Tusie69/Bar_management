import { describe, expect, it } from "vitest"
import { bookingExportLine } from "./booking-export-line"

const base = {
  name: "Nam",
  honorific: null,
  party: 8,
  time: "22:45",
  source: "HOTLINE",
  platform: "",
  classification: "UNCLASSIFIED",
  iconKeys: [],
  isBirthday: false,
  sessionNo: 1,
} as const

describe("dòng xác nhận theo định dạng Xuất Text", () => {
  it("giống dòng booking của text Zalo: tên, số khách, giờ, nguồn; phiên 1 không có ký hiệu", () => {
    expect(bookingExportLine(base)).toBe("Nam 8p 22h45 (hotline)")
  })
  it("đủ danh xưng và icon theo đúng thứ tự của text", () => {
    expect(
      bookingExportLine({
        ...base,
        honorific: "MR",
        classification: "RETURNING",
        iconKeys: ["event", "pin", "star", "shareholder"],
        isBirthday: true,
        sessionNo: 2,
      }),
    ).toBe("Mr Nam 8p 22h45 (hotline) ⭐️ 💎 O 📌 🎂 📝 2️⃣")
    expect(bookingExportLine({ ...base, honorific: "MS", classification: "NEW", sessionNo: 3 })).toBe(
      "Ms Nam 8p 22h45 (hotline) N 3️⃣",
    )
    expect(bookingExportLine({ ...base, sessionNo: 4 })).toBe("Nam 8p 22h45 (hotline) 4️⃣")
    expect(bookingExportLine({ ...base, sessionNo: 5 })).toBe("Nam 8p 22h45 (hotline) 5️⃣")
  })
  it("nguồn đọc như text: Social in tên nền tảng, các nguồn khác viết tắt", () => {
    expect(bookingExportLine({ ...base, source: "SOCIAL", platform: "IG" })).toContain("(IG)")
    expect(bookingExportLine({ ...base, source: "SOCIAL", platform: "" })).toContain("(Social)")
    expect(bookingExportLine({ ...base, source: "SHAREHOLDER" })).toContain("(CĐ)")
    expect(bookingExportLine({ ...base, source: "STAFF" })).toContain("(NV)")
  })
  it("chưa nhập tên thì bỏ tên; số điện thoại lọt vào tên được ẩn như text", () => {
    expect(bookingExportLine({ ...base, name: "  " })).toBe("8p 22h45 (hotline)")
    expect(bookingExportLine({ ...base, name: "Nam 0912345678" })).toBe("Nam [đã ẩn SĐT] 8p 22h45 (hotline)")
  })
  it("chưa có số khách hợp lệ thì để trống phần số khách", () => {
    expect(bookingExportLine({ ...base, party: null })).toBe("Nam 22h45 (hotline)")
  })
})
