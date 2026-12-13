/** 14/12/2026: chú giải có 2 trang — Ký hiệu (mặc định) và Thao tác. */
export type LegendPage = "symbols" | "gestures"

const LEGEND_PAGES: readonly LegendPage[] = ["symbols", "gestures"]

/** Phím trên tab chú giải (mẫu tab WAI-ARIA): mũi tên vòng qua lại, Home/End về đầu/cuối; phím khác `null`. */
export function nextLegendPage(page: LegendPage, key: string): LegendPage | null {
  const i = LEGEND_PAGES.indexOf(page)
  const n = LEGEND_PAGES.length
  if (key === "ArrowRight") return LEGEND_PAGES[(i + 1) % n]!
  if (key === "ArrowLeft") return LEGEND_PAGES[(i - 1 + n) % n]!
  if (key === "Home") return LEGEND_PAGES[0]!
  if (key === "End") return LEGEND_PAGES[n - 1]!
  return null
}
