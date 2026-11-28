import { describe, expect, it } from "vitest"
import {
  count,
  isReportRange,
  money,
  moneyOrDash,
  percent,
  rangeOf,
  reconciliationHealth,
  signedMoney,
} from "./reports-model"

describe("rangeOf", () => {
  it("ca hôm nay là một ngày", () => {
    expect(rangeOf("today", "2026-11-28")).toEqual({ from: "2026-11-28", to: "2026-11-28" })
  })

  it("7 ngày là bảy ca ĐÃ XONG, không gồm ca hôm nay", () => {
    // Trộn một ca vừa mở vào trung bình tuần làm mọi con số tụt mỗi đầu buổi tối.
    expect(rangeOf("7", "2026-11-28")).toEqual({ from: "2026-11-21", to: "2026-11-27" })
  })

  it("30 ngày cũng kết thúc ở ca hôm qua", () => {
    expect(rangeOf("30", "2026-11-28")).toEqual({ from: "2026-10-29", to: "2026-11-27" })
  })

  it("bắc qua mốc tháng và năm", () => {
    expect(rangeOf("7", "2027-01-03")).toEqual({ from: "2026-12-27", to: "2027-01-02" })
  })
})

describe("isReportRange", () => {
  it.each([
    ["today", true],
    ["7", true],
    ["30", true],
    ["90", false],
    [null, false],
  ])("%s → %s", (value, expected) => {
    expect(isReportRange(value as string | null)).toBe(expected)
  })
})

describe("định dạng tiền", () => {
  it("tiền luôn có đơn vị và dấu chấm nghìn", () => {
    expect(money(1_234_000)).toBe("1.234.000đ")
    expect(money(0)).toBe("0đ")
  })

  it("số lệch mang dấu, kể cả dấu cộng", () => {
    // "0" và "+0" đọc khác nhau khi người ta đang dò xem thừa hay thiếu.
    expect(signedMoney(0)).toBe("0đ")
    expect(signedMoney(50_000)).toBe("+50.000đ")
    expect(signedMoney(-50_000)).toBe("−50.000đ")
  })

  it("thiếu mẫu số thì hiện gạch ngang, không phải 0", () => {
    expect(moneyOrDash(null)).toBe("—")
    expect(moneyOrDash(0)).toBe("0đ")
  })

  it("số đếm theo kiểu Việt Nam", () => {
    expect(count(1234)).toBe("1.234")
  })
})

describe("percent", () => {
  it.each([
    [null, "—"],
    [0, "0%"],
    [1, "100%"],
    [0.667, "66.7%"],
    [0.6666, "66.7%"],
  ])("%s → %s", (ratio, expected) => {
    expect(percent(ratio as number | null)).toBe(expected)
  })
})

describe("reconciliationHealth", () => {
  it("chỉ 0 mới là khớp; thu thiếu và thu thừa đều phải tìm ra", () => {
    expect(reconciliationHealth(0)).toBe("balanced")
    expect(reconciliationHealth(-1000)).toBe("short")
    expect(reconciliationHealth(1000)).toBe("over")
  })
})
