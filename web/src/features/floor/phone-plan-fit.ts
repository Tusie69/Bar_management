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
 * - Máy cao  (kWidth <= kHeight): k = kWidth, trái/phải 18 px.
 * - Máy thấp (kWidth >  kHeight): k = kHeight, trên/dưới 18 px, căn giữa ngang.
 * W, H là kích thước vùng vẽ sơ đồ (toàn màn hình trừ vùng an toàn tai thỏ/thanh home).
 *
 * `stretch` — PO 05/12/2026: "toàn bộ màn hình phải là sơ đồ quán, không thanh điều hướng".
 *
 * Sơ đồ (370 x 717,5 ≈ 1:1,94) gầy hơn điện thoại đời mới (iPhone 16 là 1:2,17), mà nội dung đã
 * chạm cả hai mép ngang — nhãn KHU B / KHU C còn thò ra ngoài viền tường — nên KHÔNG thể phóng to
 * thêm để lấp chiều dọc: phóng nữa là tràn ngang, phải vuốt. Phần dư vì thế là có thật, và trước
 * đây nó đọng thành một mảng trắng 124 px phía trên trên iPhone 16.
 *
 * Nên thay vì để trống, kéo dài DẢI SÀN TRỐNG trong tường (lối đi vào cửa, dưới dãy bàn khu A)
 * xuống cho tường chạm đáy màn hình. Bàn giữ nguyên cỡ và vị trí tương đối — vẫn đúng một hệ số k
 * khớp theo bề ngang như a Hưng chốt — thứ duy nhất co giãn theo máy là chỗ vốn đã trống.
 * Máy thấp: `stretch` = 0, không đổi gì.
 */
export function phonePlanFit(width: number, height: number, planBottom: number) {
  const edge = PHONE_EDGE_PX
  const kWidth = (width - edge * 2) / WALL_BOUNDS.w
  const kHeight = (height - edge * 2) / (planBottom - WALL_BOUNDS.y)
  const tall = kWidth <= kHeight
  const k = tall ? kWidth : kHeight
  const stretch = tall ? (height - edge * 2) / k - (planBottom - WALL_BOUNDS.y) : 0
  return {
    k,
    tall,
    /** Số ĐƠN VỊ SƠ ĐỒ phải nối thêm vào đáy tường để sơ đồ cao bằng màn hình. 0 trên máy thấp. */
    stretch,
    x: tall ? edge - WALL_BOUNDS.x * k : (width - WALL_BOUNDS.w * k) / 2 - WALL_BOUNDS.x * k,
    y: height - edge - (planBottom + stretch) * k,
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
