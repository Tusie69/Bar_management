import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { normalizeIconKey, resolveCellCornerIcons } from "./floor-visual-rules"
import { extractBarGuestIcons } from "./bar-guest-rows"
import { TableIcons } from "./table-icons"

describe("TableIcons", () => {
  it("renders nothing for empty, null, or undefined input", () => {
    expect(renderToString(createElement(TableIcons, {}))).toBe("")
    expect(renderToString(createElement(TableIcons, { iconKeys: null }))).toBe("")
    expect(renderToString(createElement(TableIcons, { iconKeys: [] }))).toBe("")
    expect(renderToString(createElement(TableIcons, { icons: null }))).toBe("")
    expect(renderToString(createElement(TableIcons, { icons: [] }))).toBe("")
    expect(renderToString(createElement(TableIcons, { iconKeys: ["unknown", "invalid"] }))).toBe("")
  })

  it("normalizes icon keys correctly", () => {
    expect(normalizeIconKey("star")).toBe("star")
    expect(normalizeIconKey("VIP")).toBe("star")
    expect(normalizeIconKey("boss")).toBe("star")
    expect(normalizeIconKey("fire")).toBe("fire")
    expect(normalizeIconKey("RETURNING")).toBe("fire")
    expect(normalizeIconKey("pin")).toBe("pin")
    expect(normalizeIconKey("DESIGNATED")).toBe("pin")
    expect(normalizeIconKey("cake")).toBe("cake")
    expect(normalizeIconKey("BIRTHDAY")).toBe("cake")
    expect(normalizeIconKey("is_birthday")).toBe("cake")
    expect(normalizeIconKey("other")).toBeNull()
  })

  it("renders single star icon (Sếp đặt)", () => {
    const html = renderToString(createElement(TableIcons, { iconKeys: ["star"] }))
    expect(html).toContain("⭐")
    expect(html).toContain('data-icon="star"')
    expect(html).toContain("Sếp đặt")
  })

  it("renders single fire icon (Đã từng đặt bàn)", () => {
    const html = renderToString(createElement(TableIcons, { iconKeys: ["fire"] }))
    expect(html).toContain('data-icon="fire"')
    expect(html).toContain('data-icon="fire"')
    expect(html).toContain("Đã từng đặt bàn")
  })

  it("renders single pin icon (Chỉ định)", () => {
    const html = renderToString(createElement(TableIcons, { iconKeys: ["pin"] }))
    expect(html).toContain("📌")
    expect(html).toContain('data-icon="pin"')
    expect(html).toContain("Chỉ định")
  })

  it("renders single cake icon (Sinh nhật)", () => {
    const html = renderToString(createElement(TableIcons, { iconKeys: ["cake"] }))
    expect(html).toContain("🎂")
    expect(html).toContain('data-icon="cake"')
    expect(html).toContain("Sinh nhật")
  })

  it("renders several icons together in one small row without covering table code", () => {
    // 3 icons together
    const html = renderToString(
      createElement(TableIcons, {
        iconKeys: ["star", "fire", "cake"],
        x: 20,
        y: -15,
      }),
    )
    expect(html).toContain("⭐")
    expect(html).toContain('data-icon="fire"')
    expect(html).toContain("🎂")
    expect(html).toContain('transform="translate(20 -15)"')
    // Icons expand leftward (-12, -24) along top edge
    expect(html).toContain('transform="translate(0 0)"')
    expect(html).toContain('transform="translate(-12 0)"')
    expect(html).toContain('transform="translate(-24 0)"')
    expect(html).toContain("Sếp đặt, Đã từng đặt bàn, Sinh nhật")
  })

  it("deduplicates identical icon keys", () => {
    const html = renderToString(
      createElement(TableIcons, {
        iconKeys: ["star", "VIP", "boss", "star"],
      }),
    )
    // Only one star rendered
    const starMatches = html.match(/data-icon="star"/g)
    expect(starMatches?.length).toBe(1)
  })

  it("renders all four icons when all four are specified", () => {
    const html = renderToString(
      createElement(TableIcons, {
        iconKeys: ["star", "fire", "pin", "cake"],
      }),
    )
    expect(html).toContain("⭐")
    expect(html).toContain('data-icon="fire"')
    expect(html).toContain("📌")
    expect(html).toContain("🎂")
    expect(html).toContain("Sếp đặt, Đã từng đặt bàn, Chỉ định, Sinh nhật")
  })

  it("supports custom step and increased default icon radius", () => {
    const htmlDefault = renderToString(createElement(TableIcons, { iconKeys: ["pin"] }))
    expect(htmlDefault).toContain('r="5.5"')

    const htmlCustomStep = renderToString(
      createElement(TableIcons, {
        iconKeys: ["star", "pin", "cake"],
        x: 15.8,
        y: 12.9,
        step: 10.5,
        radius: 5.5,
      }),
    )
    expect(htmlCustomStep).toContain('transform="translate(0 0)"')
    expect(htmlCustomStep).toContain('transform="translate(-10.5 0)"')
    expect(htmlCustomStep).toContain('transform="translate(-21 0)"')
  })

  it("supports HTML rendering mode", () => {
    const html = renderToString(
      createElement(TableIcons, {
        icons: ["star", "cake"],
        as: "html",
      }),
    )
    expect(html).toContain("table-icons-container")
    expect(html).toContain("⭐")
    expect(html).toContain("🎂")
    expect(html).toContain("Sếp đặt, Sinh nhật")
  })
})

describe("12/12/2026 — 💎 Cổ đông", () => {
  it("ô bàn hiện 💎 ngay sau ⭐ và có nhãn Cổ đông", () => {
    const html = renderToString(
      createElement("svg", null, createElement(TableIcons, { iconKeys: ["pin", "shareholder", "star"] })),
    )
    expect(html).toContain('aria-label="Sếp đặt, Khách cổ đông, Chỉ định"')
    expect(resolveCellCornerIcons({ iconKeys: ["shareholder", "star"] }).bottomRight).toEqual(["star", "shareholder"])
  })

  it("danh sách quầy bar nhận cờ Cổ đông", () => {
    expect(extractBarGuestIcons({ iconKeys: ["shareholder"] } as never)).toEqual({ shareholder: true })
  })
})

describe("12/12/2026 — Khách sự kiện", () => {
  it("ô bàn vẽ sticker (ảnh) đứng cuối góc dưới phải, nhãn Khách sự kiện", () => {
    const html = renderToString(createElement("svg", null, createElement(TableIcons, { iconKeys: ["event", "star"] })))
    expect(html).toContain('aria-label="Sếp đặt, Khách sự kiện"')
    expect(html).toMatch(/data-icon="event"[^]*<image/)
    expect(resolveCellCornerIcons({ iconKeys: ["event", "pin", "star"], flags: ["BIRTHDAY"] }).bottomRight).toEqual([
      "star",
      "pin",
      "cake",
      "event",
    ])
  })

  it("danh sách quầy bar nhận cờ Khách sự kiện", () => {
    expect(extractBarGuestIcons({ iconKeys: ["event"] } as never)).toEqual({ event: true })
  })
})
