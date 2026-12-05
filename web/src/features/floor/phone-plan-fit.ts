import { WALL_BOUNDS } from "@/domain/venue-layout"

/**
 * a Hưng 05/12/2026 (yêu cầu cứng): viền sơ đồ cách mép màn hình điện thoại 3 mm trên mọi máy.
 * 18 px CSS ≈ 2,8–3 mm trên iPhone/Android phổ biến (~6 px/mm). Đo từ VIỀN TƯỜNG của sơ đồ.
 */
export const PHONE_EDGE_PX = 18

/**
 * Khớp sơ đồ toàn quán trên điện thoại (a Hưng chốt 05/12/2026). Một hệ số k cho cả sơ đồ.
 * - kWidth  = (W - 2·18) / 370            (viền tường rộng 370 đơn vị, x = 2)
 * - kHeight = (H - 2·18) / (planBottom - 2) (từ viền tường trên y = 2 tới mép dưới chữ "Lối vào")
 * - Máy cao  (kWidth <= kHeight): k = kWidth, trái/phải 18 px, "Lối vào" cách đáy 18 px, dư dồn lên trên.
 * - Máy thấp (kWidth >  kHeight): k = kHeight, trên/dưới 18 px, căn giữa ngang.
 * W, H là kích thước vùng vẽ sơ đồ (toàn màn hình trừ vùng an toàn tai thỏ/thanh home).
 */
export function phonePlanFit(width: number, height: number, planBottom: number) {
  const edge = PHONE_EDGE_PX
  const kWidth = (width - edge * 2) / WALL_BOUNDS.w
  const kHeight = (height - edge * 2) / (planBottom - WALL_BOUNDS.y)
  const tall = kWidth <= kHeight
  const k = tall ? kWidth : kHeight
  return {
    k,
    tall,
    x: tall ? edge - WALL_BOUNDS.x * k : (width - WALL_BOUNDS.w * k) / 2 - WALL_BOUNDS.x * k,
    y: height - edge - planBottom * k,
  }
}

/** Mốc 100% của nút nổi và danh sách quầy bar: sơ đồ rộng 357 px trên iPhone 393 px (k = 357/370). */
export const PLAN_UI_BASE_K = 357 / 370
/** Tỷ lệ co của nút nổi/danh sách theo k sơ đồ: tối đa 100%, tối thiểu 75%. */
export function planUiScale(mapScale: number | undefined): number {
  const fitScale = Math.max(0.1, mapScale || 1)
  return Math.max(0.75, Math.min(1, fitScale / PLAN_UI_BASE_K))
}
/** Số pixel màn hình trên 1 đơn vị sơ đồ dùng cho khung danh sách (đã chia cho tỷ lệ co). */
export function barGuestListPixelScale(mapScale: number | undefined): number {
  const fitScale = Math.max(0.1, mapScale || 1)
  return fitScale / planUiScale(mapScale)
}
