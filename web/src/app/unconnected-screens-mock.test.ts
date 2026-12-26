// @vitest-environment node
/** Bản mô phỏng có đủ dữ liệu nên giữ nguyên các màn mà bản nối máy chủ ẩn đi. */
import { expect, it } from "vitest"
import { NAV, navVisible } from "./nav"
import { floorToolbar, paidReceipt, phoneList, reservations, tableDetail } from "./unconnected-screens.fixture"

it("vẫn có Lịch bàn, tab Thời gian, lịch sử bàn và lời nhắn huỷ", () => {
  expect(reservations()).toContain("Kiểu xem")
  expect(phoneList()).toContain("Thời gian")
  expect(floorToolbar()).toContain("Thời gian")
  expect(tableDetail()).toContain("Lịch sử tối nay")
  expect(paidReceipt()).toContain("yêu cầu huỷ")
})

it("menu vẫn dẫn tới báo cáo và duyệt huỷ của bản mô phỏng", () => {
  const shown = NAV.filter((n) => navVisible(n, { role: "OWNER", portal: null, can: () => true })).map((n) => n.to)
  expect(shown).toContain("/reports")
  expect(shown).toContain("/cancel-payment")
})
