import { describe, expect, it } from "vitest"
import {
  axisMoney,
  count,
  isReportRange,
  money,
  moneyOrDash,
  percent,
  chartLabelEvery,
  rangeOf,
  rangeProblem,
  rangeTitle,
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

describe("rangeProblem — khoảng ngày tự chọn", () => {
  const today = "2026-11-28"

  it("xem được một ngày hoặc một khoảng đã qua từ lâu", () => {
    expect(rangeProblem({ from: "2026-08-15", to: "2026-08-15" }, today)).toBeNull()
    expect(rangeProblem({ from: "2025-03-01", to: "2025-03-31" }, today)).toBeNull()
  })

  it("báo thiếu ngày, ngược ngày và ngày tương lai", () => {
    expect(rangeProblem({ from: "", to: today }, today)).toContain("Chọn đủ")
    expect(rangeProblem({ from: "2026-11-10", to: "2026-11-09" }, today)).toContain("trước hoặc bằng")
    expect(rangeProblem({ from: today, to: "2026-11-29" }, today)).toContain("chưa tới")
  })

  it("giới hạn 366 ngày tính cả hai đầu, đúng như máy chủ", () => {
    expect(rangeProblem({ from: "2025-11-28", to: "2026-11-28" }, today)).toBeNull()
    expect(rangeProblem({ from: "2025-11-27", to: "2026-11-28" }, today)).toContain("366")
    // Đang gõ dở năm: trình duyệt phát ra "0002-…" trước khi đủ bốn số.
    expect(rangeProblem({ from: "0002-11-01", to: "2026-11-28" }, today)).toContain("366")
  })
})

describe("rangeTitle", () => {
  it("chỉ ghi năm khi khoảng không nằm trọn trong năm nay", () => {
    expect(rangeTitle({ from: "2026-11-21", to: "2026-11-27" }, "2026-11-28")).toBe("21/11 → 27/11")
    expect(rangeTitle({ from: "2025-12-30", to: "2026-01-02" }, "2026-11-28")).toBe("30/12/2025 → 02/01/2026")
    expect(rangeTitle({ from: "2025-09-01", to: "2025-09-01" }, "2026-11-28")).toBe("Thứ Hai, 01/09/2025")
  })
})

describe("chartLabelEvery", () => {
  it("giữ nhịp cũ tới 30 ngày, thưa dần khi khoảng dài hơn", () => {
    expect(chartLabelEvery(7)).toBe(1)
    expect(chartLabelEvery(30)).toBe(3)
    expect(chartLabelEvery(366)).toBe(37)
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

  it("trục biểu đồ dùng dạng rút gọn, gốc trục là 0", () => {
    expect([0, 500_000, 2_000_000, 1_500_000_000].map(axisMoney)).toEqual(["0", "500k", "2tr", "1500tr"])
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
    expect(reconciliationHealth(0, 0)).toBe("balanced")
    expect(reconciliationHealth(-1000, 1)).toBe("short")
    expect(reconciliationHealth(1000, 1)).toBe("over")
  })

  it("tổng bằng 0 nhưng còn bill lệch thì chưa phải là khớp", () => {
    expect(reconciliationHealth(0, 2)).toBe("offset")
  })
})
