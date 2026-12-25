import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { PurgedEntryView } from "@/services/contracts"
import { PurgedEntryCard } from "./purged-entries"

const can = vi.hoisted(() => ({ value: true }))
vi.mock("@/state/session", () => ({ useCan: () => can.value, useSession: () => null }))

const entry: PurgedEntryView = {
  id: 4,
  kind: "BOOKING",
  reservationId: 91,
  visitId: null,
  purgedAt: "2026-12-25T15:00:00.000Z",
  purgedBy: "Lễ tân 1",
  businessDate: "2026-12-25",
  tableCodes: ["A1", "A2"],
  guestName: "Khách Thử",
  phoneLast3: "321",
  partySize: 4,
  expectedAt: "2026-12-25T14:00:00.000Z",
  sessionNo: 1,
  status: "BOOKED",
  source: "Hotline",
  note: "Gần sân khấu",
  createdAt: "2026-12-25T10:00:00.000Z",
  createdBy: "Lễ tân 2",
  arrivedAt: null,
  phoneAccess: [{ at: "2026-12-25T11:00:00.000Z", actor: "Quản lý", actionLabel: "Gọi khách", afterPurge: false }],
}
const html = (extra: Partial<PurgedEntryView> = {}) =>
  renderToStaticMarkup(<PurgedEntryCard entry={{ ...entry, ...extra }} onReveal={async () => ""} />)

describe("Q42 — booking đã xóa hẳn trong Nhật ký", () => {
  it("hiện ai xóa, lúc nào theo giờ quán, nội dung booking và ai đã mở số; số vẫn che", () => {
    const output = html()
    for (const text of [
      "Lễ tân 1 xóa lúc 25/12 22:00",
      "Booking #91",
      "A1 + A2",
      "Đã đặt",
      "Gần sân khấu",
      "•••• ••• 321",
    ])
      expect(output).toContain(text)
    expect(output).toContain("Quản lý: Gọi khách")
    expect(output).toContain("Xem số")
  })

  it("thiếu quyền mở số thì không có nút; chưa ai mở thì nói rõ", () => {
    can.value = false
    const output = html({ phoneAccess: [] })
    expect(output).not.toContain("Xem số")
    expect(output).toContain("Chưa ai mở số.")
  })
})
