import { describe, expect, it } from "vitest"
import { parseVatPercent, vatExample, vatPercentText } from "./venue-sections-model"

describe("404 — ô VAT", () => {
  it("đọc phần trăm người dùng gõ thành điểm cơ bản", () => {
    expect(["8", "8,5", "8.25", " 10 ", "0"].map(parseVatPercent)).toEqual([800, 850, 825, 1000, 0])
  })
  it("từ chối ô trống, chữ, số âm, quá hai số lẻ và mức quá 20%", () => {
    expect(["", "tám", "-1", "8,255", "80", "20,01", "8%"].map(parseVatPercent)).toEqual(Array(7).fill(null))
  })
  it("mức đang lưu hiện lại đúng cách người Việt viết", () => {
    expect([800, 850, 1000].map(vatPercentText)).toEqual(["8", "8,5", "10"])
  })
  it("ví dụ khớp cách máy chủ tính, kể cả làm tròn lên nghìn", () => {
    expect(vatExample(800)).toBe("Món 100.000đ: VAT 8% là 8.000đ, khách trả 108.000đ.")
    expect(vatExample(850)).toBe("Món 100.000đ: VAT 8,5% là 8.500đ, khách trả 109.000đ (đã làm tròn lên nghìn).")
  })
})
