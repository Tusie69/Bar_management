import { createElement } from "react"
import { renderToString } from "react-dom/server"
import { describe, expect, test } from "vitest"
import { CancelTrash, type CancelDropState } from "./cancel-drop-zone"

const at = { x: 303, y: 620, w: 64, h: 64 }
const render = (state: CancelDropState, hint: string | null, scroll = { left: 0, top: 0 }) =>
  renderToString(createElement(CancelTrash, { state, hint, at, scroll }))

describe("17/12/2026 — thùng rác khi kéo bàn", () => {
  test("đặt đúng chỗ đã chọn, cộng độ cuộn của khung", () => {
    expect(render("idle", null)).toContain("left:303px;top:620px;width:64px;height:64px")
    expect(render("idle", null, { left: 0, top: 120 })).toContain("left:303px;top:740px")
  })

  test("chưa đo xong chỗ thì ẩn", () => {
    expect(renderToString(createElement(CancelTrash, { state: "idle", hint: null, at: null }))).toContain(
      "visibility:hidden",
    )
  })

  test("chưa vào thùng thì mời thả, vào thùng thì ghi việc sẽ làm", () => {
    const hint = "Thả để huỷ booking Minh"
    expect(render("idle", hint)).toContain("Thả vào thùng rác để huỷ")
    const armed = render("armed", hint)
    expect(armed).toContain(hint)
    expect(armed).toContain('data-cancel-zone="armed"')
    expect(render("blocked", "B1 không có gì để huỷ")).toContain("B1 không có gì để huỷ")
  })
})
