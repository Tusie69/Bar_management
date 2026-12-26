// @vitest-environment node
/**
 * P1-02 / P2-03: ở bản nối máy chủ thật, không để lối vào nào dẫn tới dữ liệu chưa có.
 * "Lịch bàn" từng vẽ mọi hàng trống dù bàn đang có booking, nên người xem tưởng bàn còn trống cả tối.
 */
import { describe, expect, it, vi } from "vitest"

vi.hoisted(() => {
  vi.stubEnv("VITE_API_MODE", "http")
  vi.stubEnv("VITE_API_BASE_URL", "/api")
})

import { NAV, navVisible } from "./nav"
import { floorToolbar, paidReceipt, phoneList, reservations, tableDetail } from "./unconnected-screens.fixture"

describe("bản nối máy chủ: ẩn các màn chưa có dữ liệu thật", () => {
  it("Đặt bàn không còn chế độ Lịch bàn", () => {
    const out = reservations()
    expect(out).toContain("Đặt bàn mới")
    expect(out).not.toContain("Kiểu xem")
  })

  it("Danh sách trên điện thoại không còn chế độ Thời gian", () => {
    const out = phoneList()
    expect(out).toContain("Tìm booking")
    expect(out).not.toContain("Thời gian")
  })

  it("sơ đồ máy tính không còn tab Thời gian, vẫn có Danh sách và Sơ đồ", () => {
    const out = floorToolbar()
    expect(out).not.toContain("Thời gian")
    expect(out).toContain("Danh sách")
    expect(out).toContain("Sơ đồ")
  })

  it("chi tiết bàn không khẳng định bàn chưa có lượt nào", () => {
    const out = tableDetail()
    expect(out).toContain("B7")
    expect(out).not.toContain("Lịch sử tối nay")
    expect(out).not.toContain("Chưa có lượt nào")
  })

  it("sau khi thu tiền không hướng dẫn gửi yêu cầu huỷ", () => {
    const out = paidReceipt()
    expect(out).toContain("In biên nhận")
    expect(out).not.toContain("yêu cầu huỷ")
  })

  it("Báo cáo trỏ thẳng tới báo cáo thật, chỉ cho người vào được trang quản trị", () => {
    const reports = NAV.find((n) => n.label === "Báo cáo")!
    const can = () => true
    expect(reports.to).toBe("/admin/reports")
    expect(navVisible(reports, { role: "ADMIN", portal: "admin", can })).toBe(true)
    // Người được tích thêm quyền xem báo cáo vẫn không qua được cửa /admin.
    expect(navVisible(reports, { role: "WAITER", portal: "waiter", can })).toBe(false)
    expect(navVisible(reports, { role: "ADMIN", portal: "admin", can: () => false })).toBe(false)
  })

  it("menu không còn Duyệt huỷ thanh toán, các mục khác giữ nguyên", () => {
    const shown = NAV.filter((n) => navVisible(n, { role: "ADMIN", portal: "admin", can: () => true }))
    expect(shown.map((n) => n.label)).toEqual([
      "Điều phối",
      "Thu tiền",
      "Đặt bàn",
      "Chờ",
      "Khách",
      "Báo cáo",
      "Cài đặt",
    ])
  })
})
