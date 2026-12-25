import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { ClaimView, FloorTableState } from "@/domain/models"
import { bottleEventIssue } from "@/features/admin/pages/bottle-events-section"
import type { VisitBottleStatus } from "./bottle-event-api"
import { reminderText } from "./bottle-event-reminder"
import { BottleWaiverForm } from "./bottle-waiver-form"
import { shortPlaces, visitPlaces } from "./short-tables"

const status = (visitId: number, extra: Partial<VisitBottleStatus> = {}): VisitBottleStatus => ({
  visitId,
  eventName: "Đêm nhạc",
  requiredBottles: 2,
  orderedBottles: 1,
  short: true,
  waived: false,
  ...extra,
})
const seat = (tableId: number, visitId: number | null, tableIds: number[]) =>
  ({ tableId, claim: visitId === null ? null : ({ visitId, tableIds } as ClaimView) }) as FloorTableState

describe("Q27 — ngày sự kiện phải gọi rượu chai", () => {
  it("bàn ghép là một chỗ, bàn trống không có chỗ", () => {
    const places = visitPlaces([seat(1, 7, [1, 2]), seat(2, 7, [1, 2]), seat(3, null, [])], (id) => `A${id}`)
    expect(places).toEqual([{ visitId: 7, label: "A1 + A2" }])
  })

  it("chỉ nhắc lượt còn thiếu chai, chưa ghi lý do và đang có trên sơ đồ", () => {
    const places = [1, 2, 3].map((visitId) => ({ visitId, label: `A${visitId}` }))
    const visits = [status(1), status(2, { waived: true }), status(3, { short: false }), status(4)]
    expect(shortPlaces(visits, places).map((entry) => entry.label)).toEqual(["A1"])
  })

  it("cảnh báo nói rõ số chai, tên sự kiện và không cộng tiền; chưa có lý do thì chưa bấm được", () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <BottleWaiverForm status={status(1)} />
      </QueryClientProvider>,
    )
    expect(html).toContain("1/2 chai")
    expect(html).toContain("Đêm nhạc")
    expect(html).toContain("Bill không cộng thêm tiền")
    expect(html).toMatch(/<button[^>]*disabled/)
  })

  it("lời nhắc của Lễ tân nêu số chai", () => {
    const event = {
      id: 1,
      version: 1,
      businessDate: "2026-12-31",
      name: "Đêm nhạc",
      minBottles: 3,
      categoryCodes: ["A"],
    }
    expect(reminderText(event)).toContain("ít nhất 3 chai")
    const input = { businessDate: "2026-12-31", name: "Khác", minBottles: 1, categoryCodes: ["A"] }
    expect(bottleEventIssue(input, "2026-12-26", [])).toBeNull()
    expect(bottleEventIssue(input, "2026-12-26", [event])).toMatch("đã có sự kiện")
    expect(bottleEventIssue(input, "2027-01-01", [])).toMatch("đã qua")
    expect(bottleEventIssue({ ...input, minBottles: 0 }, "2026-12-26", [])).toMatch("Số chai")
    expect(bottleEventIssue({ ...input, categoryCodes: [] }, "2026-12-26", [])).toMatch("nhóm món")
  })
})
