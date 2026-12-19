import { describe, expect, it } from "vitest"
import { isStandaloneApp } from "./standalone"

function fakeWindow(modes: string[], iosStandalone?: boolean): Window {
  return {
    navigator: { standalone: iosStandalone } as unknown as Navigator,
    matchMedia: (query: string) => ({ matches: modes.some((mode) => query.includes(mode)) }) as MediaQueryList,
  } as unknown as Window
}

describe("nút tải lại chỉ hiện khi mở từ Màn hình chính", () => {
  it("nhận ra Android/Chrome (display-mode) và iPhone (navigator.standalone)", () => {
    expect(isStandaloneApp(fakeWindow(["standalone"]))).toBe(true)
    expect(isStandaloneApp(fakeWindow(["fullscreen"]))).toBe(true)
    expect(isStandaloneApp(fakeWindow([], true))).toBe(true)
  })

  it("mở trong trình duyệt thường thì không hiện", () => {
    expect(isStandaloneApp(fakeWindow(["browser"]))).toBe(false)
    expect(isStandaloneApp(fakeWindow([], false))).toBe(false)
    expect(isStandaloneApp(undefined)).toBe(false)
  })
})
