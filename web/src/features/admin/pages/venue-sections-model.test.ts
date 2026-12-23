import { describe, expect, it } from "vitest"
import {
  orderingForm,
  orderingIssues,
  orderingUpdate,
  parseVatPercent,
  paymentAccountForm,
  paymentAccountIssues,
  paymentAccountUpdate,
  vatExample,
  vatPercentText,
} from "./venue-sections-model"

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

describe("402 — tài khoản nhận tiền", () => {
  const empty = {
    bankBin: null,
    accountNumberMasked: null,
    accountName: null,
    venueShortName: null,
    defaultShortName: "MID9",
    isDemo: true,
  }
  const saved = {
    ...empty,
    bankBin: "970407",
    accountNumberMasked: "•••2223",
    accountName: "CONG TY THU",
    venueShortName: "MID9",
  }

  it("chưa khai thì ô số tài khoản trống và bắt nhập, tên viết tắt gợi ý theo quán", () => {
    const form = paymentAccountForm(empty)
    expect(form).toMatchObject({ accountNumber: "", venueShortName: "MID9", isDemo: true })
    expect(Object.keys(paymentAccountIssues(form, empty)).sort()).toEqual(["accountName", "accountNumber", "bankBin"])
  })
  it("đã khai thì để trống số tài khoản là giữ số cũ; đổi ngân hàng thì phải nhập lại", () => {
    const form = paymentAccountForm(saved)
    expect(paymentAccountIssues(form, saved)).toEqual({})
    expect(paymentAccountUpdate(form)).not.toHaveProperty("accountNumber")
    expect(paymentAccountIssues({ ...form, bankBin: "970415" }, saved)).toHaveProperty("accountNumber")
  })
  it("bỏ khoảng trắng đầu cuối và viết hoa tên viết tắt", () => {
    const form = { ...paymentAccountForm(saved), accountNumber: " 1111000022223 ", venueShortName: "mid9" }
    expect(paymentAccountUpdate(form)).toMatchObject({ accountNumber: "1111000022223", venueShortName: "MID9" })
    expect(paymentAccountIssues({ ...form, venueShortName: "Mid 9" }, saved)).toHaveProperty("venueShortName")
  })
})

describe("207 — gọi món", () => {
  const unset = { defaultCategoryCode: null, quickNotes: null }
  it("chưa cấu hình thì hiện bộ mặc định, và lưu lại y nguyên vẫn là chưa cấu hình", () => {
    const form = orderingForm(unset)
    expect(form.bar).toBe("Ít đá\nKhông đá\nÍt ngọt\nThêm chanh")
    expect(orderingUpdate(form)).toEqual(unset)
  })
  it("mỗi dòng một ghi chú, bỏ dòng trống; để trống hết là không có nút nào", () => {
    const form = { categoryCode: "BEER", bar: " Ly lạnh \n\nÍt đá", kitchen: "" }
    expect(orderingIssues(form)).toEqual({})
    expect(orderingUpdate(form)).toEqual({
      defaultCategoryCode: "BEER",
      quickNotes: { BAR: ["Ly lạnh", "Ít đá"], KITCHEN: [] },
    })
  })
  it("báo lỗi khi trùng, quá dài, quá nhiều hoặc có dấu ·", () => {
    const base = orderingForm(unset)
    for (const bar of [
      "Ít đá\nít đá",
      "x".repeat(31),
      "a · b",
      Array.from({ length: 13 }, (_, i) => `n${i}`).join("\n"),
    ])
      expect(orderingIssues({ ...base, bar }), bar).toHaveProperty("bar")
  })
})
