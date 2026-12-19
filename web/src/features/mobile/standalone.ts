/** iOS Safari đánh dấu bằng `navigator.standalone`; Android/Chrome bằng media query `display-mode`. */
export function isStandaloneApp(win: Window | undefined = typeof window === "undefined" ? undefined : window): boolean {
  if (!win) return false
  if ((win.navigator as Navigator & { standalone?: boolean }).standalone === true) return true
  return ["standalone", "fullscreen", "minimal-ui"].some(
    (mode) => typeof win.matchMedia === "function" && win.matchMedia(`(display-mode: ${mode})`).matches,
  )
}
