import { describe, expect, it } from "vitest"
import { keyboardViewportMetrics } from "./keyboard-viewport"

describe("keyboardViewportMetrics (iPhone 11/12/2026: form bị đẩy lên khi gõ)", () => {
  it("bàn phím đóng: không can thiệp", () => {
    expect(keyboardViewportMetrics(812, { height: 812, offsetTop: 0, scale: 1 })).toEqual({
      height: null,
      top: 0,
      inset: 0,
    })
  })

  it("Safari cuộn khung nhìn lên khi mở bàn phím: khung app dời xuống theo, đáy sát bàn phím", () => {
    // iPhone X: cao 635, bàn phím chiếm 291, Safari đã cuộn 120 px để lộ ô SĐT.
    const m = keyboardViewportMetrics(635, { height: 344, offsetTop: 120, scale: 1 })
    expect(m).toEqual({ height: 344, top: 120, inset: 171 })
    // Đáy khung app (top + height) trùng mép trên bàn phím (innerHeight - inset): không còn khoảng xám.
    expect(m.top + m.height!).toBe(635 - m.inset)
  })

  it("trình duyệt co trang thật (Android): không cuộn thì giữ top 0", () => {
    expect(keyboardViewportMetrics(800, { height: 500, offsetTop: 0, scale: 1 })).toEqual({
      height: 500,
      top: 0,
      inset: 300,
    })
  })

  it("đang phóng to bằng hai ngón: không coi là bàn phím", () => {
    expect(keyboardViewportMetrics(800, { height: 400, offsetTop: 50, scale: 2 }).height).toBeNull()
  })
})
