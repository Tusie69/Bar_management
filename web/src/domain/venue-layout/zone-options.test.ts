import { describe, expect, test } from "vitest"
import { type VenueLayout, getVenueLayout, stretchRectPath, zoneOptions } from "@/domain/venue-layout"

describe("zoneOptions", () => {
  test("venue 1 giữ đúng thứ tự và nhãn cũ", () => {
    expect(zoneOptions(getVenueLayout(1), "Bar")).toEqual([
      { code: "A", label: "Khu A" },
      { code: "B", label: "Khu B" },
      { code: "C", label: "Khu C" },
      { code: "BAR", label: "Bar" },
    ])
  })

  test("không truyền nhãn bar thì dùng tên khu", () => {
    expect(zoneOptions(getVenueLayout(1)).at(-1)).toEqual({ code: "BAR", label: "Quầy Bar" })
  })

  test("layout không khai displayOrder thì theo thứ tự zones", () => {
    const base = getVenueLayout(1)
    const layout: VenueLayout = {
      ...base,
      displayOrder: undefined,
      zones: [
        { ...base.zones[0]!, code: "V", name: "Khu V" },
        { ...base.zones[0]!, code: "D", name: "Khu D" },
      ],
    }
    expect(zoneOptions(layout).map((o) => o.code)).toEqual(["V", "D"])
  })
})

describe("stretchRectPath", () => {
  test("giãn dọc khối chữ nhật quanh mép tường trên, không đổi chiều ngang", () => {
    expect(stretchRectPath("M10 102 H20 V202 H10 Z", 2)).toBe("M10 202 H20 V402 H10 Z")
  })
  test("s = 1 giữ nguyên", () => {
    expect(stretchRectPath("M10 102 H20 V202 H10 Z", 1)).toBe("M10 102 H20 V202 H10 Z")
  })
})
