import { FIXTURES, PHONE_FIT, WALL_BOUNDS } from "@/domain/venue-layout"
import { BAR_SEAT_SIZE, stretchPlanY } from "@/domain/venue-layout/types"

/**
 * a Hưng 05/12/2026 (yêu cầu cứng, cơ sở 1): viền sơ đồ cách mép màn hình điện thoại 3 mm trên mọi máy.
 * 18 px CSS ≈ 2,8–3 mm trên iPhone/Android phổ biến (~6 px/mm). Đo từ VIỀN TƯỜNG của sơ đồ.
 * 15/12/2026: MID9 và Blank căng sát hơn, 6 px (`VenueLayout.phoneFit`).
 */
export const PHONE_EDGE_PX = PHONE_FIT.edgePx

/**
 * Mép dưới của bản vẽ. Cơ sở 1 có chữ "Lối vào" nằm dưới tường nên phải chừa chỗ cho nó; cơ sở có
 * cửa trên tường bên (`gap`) thì hết ở viền tường dưới — trước 15/12/2026 vẫn chừa 28 đơn vị trống.
 */
export const PLAN_BOTTOM = (() => {
  const entrance = FIXTURES.find((f) => f.kind === "entrance" && !f.gap)
  return entrance?.labelAt ? entrance.labelAt.y + 1.5 : WALL_BOUNDS.y + WALL_BOUNDS.h
})()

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
 * Máy thấp: `stretchY` = 1, không đổi gì. Riêng cơ sở có `minStretchY` < 1 (MID9, Blank) thì nén dọc
 * tới mức đó để viền vẫn chạm hai mép bên; máy quá thấp thì dừng ở mức ấy và căn giữa ngang.
 */
export function phonePlanFit(
  width: number,
  height: number,
  planBottom: number = PLAN_BOTTOM,
  { edgePx: edge, minStretchY }: { edgePx: number; minStretchY: number } = PHONE_FIT,
) {
  const natural = planBottom - WALL_BOUNDS.y
  const kWidth = (width - edge * 2) / WALL_BOUNDS.w
  const kHeight = (height - edge * 2) / natural
  const tall = kWidth <= kHeight
  const stretchY = Math.max(minStretchY, kHeight / kWidth)
  const k = kHeight / stretchY
  return {
    k,
    tall,
    /**
     * Hệ số nhân RIÊNG CHIỀU DỌC của bản vẽ, neo ở viền tường trên (y = 2).
     * 1 = đúng bản vẽ gốc (máy thấp); > 1 trên máy cao;
     * < 1 khi máy thấp được nén dọc.
     */
    stretchY,
    x: (width - WALL_BOUNDS.w * k) / 2 - WALL_BOUNDS.x * k,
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
/**
 * Hệ số để co các nút nổi theo khung sơ đồ đang vẽ. Khung nén dọc thì chỗ trống theo chiều dọc ít hơn
 * bề ngang, nên lấy chiều chật hơn.
 */
export function planRectScale(rect: { width: number; height: number }): number {
  return Math.min(rect.width / WALL_BOUNDS.w, rect.height / WALL_BOUNDS.h)
}
/** Không co cột nút dưới mức này: nút 36px còn 24px, đúng ngưỡng chạm tối thiểu. */
export const PLAN_UI_MIN_FIT_SCALE = 24 / 36

/**
 * 13/12/2026 — cột nút bên phải (ⓘ, ngày, Chờ, kính lúp, Xuất Text, + −) cao ~330px nhưng chỉ co
 * theo BỀ NGANG sơ đồ, còn dải ghế quầy bar phía dưới lại dời theo CHIỀU CAO màn hình. Android mở
 * trong Chrome (thanh địa chỉ chiếm chỗ) giãn dọc ít hơn nên nút − đè lên cụm G13.
 *
 * Trả về số px từ viền tường trên tới mép trên của ô bàn/ghế đầu tiên nằm dưới cột (đã trừ chỗ cho
 * nhãn cụm G.. vẽ phía trên ô), để cột tự co lại vừa khoảng đó. `rect` là khung viền tường đang vẽ.
 *
 * `obstacles`: khung khác cũng nằm dưới cột (toạ độ sơ đồ chưa giãn). 15/12/2026 MID9: khung
 * "Khách quầy bar" bắt đầu ngay đầu quầy và kéo tới tường phải, nút − đè lên mép trên khung.
 */
export function rightColumnRoomPx(
  tables: readonly { x: number; y: number; w: number; h: number }[],
  rect: { width: number; height: number },
  columnWidthPx: number,
  insetPx = 6,
  obstacles: readonly { x: number; y: number; width: number; height: number }[] = [],
): number {
  const k = rect.width / WALL_BOUNDS.w
  if (!(k > 0) || (!tables.length && !obstacles.length)) return Infinity
  const stretch = rect.height / (WALL_BOUNDS.h * k) || 1
  const columnLeft = WALL_BOUNDS.x + WALL_BOUNDS.w - (columnWidthPx + insetPx) / k
  // Nhãn cụm (G13…) nằm ngay trên ô, cao ~14 đơn vị sơ đồ; chừa thêm chút hở.
  const badgeClearance = 20
  let top = Infinity
  for (const t of tables) {
    if (t.x + t.w / 2 <= columnLeft) continue
    const h = Math.max(t.h, BAR_SEAT_SIZE) * stretch
    const y = stretchPlanY(t.y, stretch)
    top = Math.min(top, y - h / 2 - badgeClearance)
  }
  for (const o of obstacles) {
    if (o.x + o.width <= columnLeft) continue
    top = Math.min(top, stretchPlanY(o.y, stretch))
  }
  return top === Infinity ? Infinity : (top - WALL_BOUNDS.y) * k
}

/** Số pixel màn hình trên 1 đơn vị sơ đồ dùng cho khung danh sách (đã chia cho tỷ lệ co). */
export function barGuestListPixelScale(mapScale: number | undefined): number {
  const fitScale = Math.max(0.1, mapScale || 1)
  return fitScale / planUiScale(mapScale)
}
