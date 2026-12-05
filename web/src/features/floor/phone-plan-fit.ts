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
 * `stretchY` — PO 05/12/2026: "toàn bộ màn hình phải là sơ đồ quán, không thanh điều hướng".
 *
 * Sơ đồ (370 x 717,5 ≈ 1:1,94) gầy hơn điện thoại đời mới (iPhone 16 là 1:2,17), mà nội dung đã
 * chạm cả hai mép ngang — nhãn KHU B / KHU C còn thò ra ngoài viền tường — nên KHÔNG thể phóng to
 * ĐỀU cả hai chiều để lấp chiều dọc: phóng nữa là tràn ngang, phải vuốt.
 *
 * Nên trên máy cao, sơ đồ được KÉO GIÃN RIÊNG CHIỀU DỌC: ngang giữ hệ số k khớp bề ngang, dọc nhân
 * thêm `stretchY` (iPhone 16: 1,179). Bàn cao thêm, khoảng cách giữa các hàng giãn ra, cả sơ đồ
 * lấp kín màn hình — hết mảng trắng ở đầu (bản trước 05/12) lẫn ở đáy (bản nối dải sàn).
 *
 * Chữ KHÔNG bị kéo theo: bản vẽ dịch TOẠ ĐỘ và CHIỀU CAO Ô chứ không scale cả nhóm, nên chữ trong
 * ô bàn và nhãn khu giữ đúng tỷ lệ. Đổi lại ghế quầy bar từ tròn thành hơi bầu dục (20 x 23,6) —
 * a Luân chốt chấp nhận 05/12/2026.
 *
 * Máy thấp: `stretchY` = 1, không đổi gì.
 */
export function phonePlanFit(width: number, height: number, planBottom: number) {
  const edge = PHONE_EDGE_PX
  const natural = planBottom - WALL_BOUNDS.y
  const kWidth = (width - edge * 2) / WALL_BOUNDS.w
  const kHeight = (height - edge * 2) / natural
  const tall = kWidth <= kHeight
  const k = tall ? kWidth : kHeight
  return {
    k,
    tall,
    /**
     * Hệ số nhân RIÊNG CHIỀU DỌC của bản vẽ, neo ở viền tường trên (y = 2).
     * 1 = đúng bản vẽ gốc (máy thấp); > 1 trên máy cao.
     */
    stretchY: tall ? kHeight / kWidth : 1,
    x: tall ? edge - WALL_BOUNDS.x * k : (width - WALL_BOUNDS.w * k) / 2 - WALL_BOUNDS.x * k,
    // Sau khi giãn, sơ đồ luôn cao đúng (height - 2·18) nên mép trên cách đúng 18 px ở mọi máy.
    y: edge - WALL_BOUNDS.y * k,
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
