import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { TableView } from "@/domain/models"
import { getVenueLayout } from "@/domain/venue-layout"
import { CapacityWarning } from "./capacity-warning"

const byId = (capacity: number) => new Map([[1, { id: 1, capacity } as TableView]])
const show = (tableIds: number[], capacity: number, party: number | null) =>
  renderToStaticMarkup(<CapacityWarning tableIds={tableIds} byId={byId(capacity)} party={party} />)

describe("đầu việc 113: cảnh báo vượt sức chứa", () => {
  it("7 khách bàn 5 chỗ thì báo, đủ chỗ hoặc chưa chọn bàn thì không", () => {
    expect(show([1], 5, 7)).toContain("Vượt sức chứa: 5 chỗ cho 7 khách")
    expect(show([1], 7, 7)).toBe("")
    expect(show([], 5, 7)).toBe("")
    expect(show([1], 5, null)).toBe("")
  })

  it("số ghế theo sơ đồ từng quán", () => {
    const seats = (venue: 11 | 12, code: string) => getVenueLayout(venue).tables.find((t) => t.code === code)!.capacity
    expect(show([1], seats(11, "V1"), 6)).toContain("5 chỗ cho 6 khách")
    expect(show([1], seats(12, "B1"), 6)).toBe("")
    expect(show([1], seats(12, "B1"), 7)).toContain("6 chỗ cho 7 khách")
  })
})
