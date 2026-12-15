import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { describe, expect, test } from "vitest"
import { CancelZoneOverlay, type CancelDropState } from "./cancel-drop-zone"

const zone = { x: 223, y: 195, width: 96, height: 192 }
const render = (state: CancelDropState, hint: string | null, stretchY = 1) =>
  renderToString(createElement(CancelZoneOverlay, { state, hint, zone, view: { x: 10, y: 20, k: 2 }, stretchY }))

describe("ô kéo để hủy riêng của cơ sở", () => {
  test("phủ đúng khối trên sơ đồ theo khung nhìn", () => {
    expect(render("idle", null)).toContain("left:456px;top:410px;width:192px;height:384px")
  })

  test("máy cao: giãn dọc cùng sơ đồ, neo ở tường trên", () => {
    // y = 2 + (195 - 2) * 1.5 = 291.5; cao = 192 * 1.5
    expect(render("idle", null, 1.5)).toContain("left:456px;top:603px;width:192px;height:576px")
  })

  test("chưa vào ô thì mời thả, vào ô thì ghi việc sẽ làm", () => {
    const hint = "Thả để huỷ booking Minh"
    expect(render("idle", hint)).toContain("Thả vào đây để huỷ")
    const armed = render("armed", hint)
    expect(armed).toContain(hint)
    // Nhãn bám ngón tay đã ghi lời nhắc này, ô hẹp không in lại.
    expect(armed).toMatch(/sr-only[^>]*>Thả để huỷ booking Minh/)
    expect(armed).toContain('data-cancel-zone="armed"')
    expect(render("blocked", "B1 không có gì để huỷ")).toContain("B1 không có gì để huỷ")
  })
})
