/**
 * Blank — sơ đồ người dùng gửi ngày 12/12/2026 (ảnh ngang 1125 x 613).
 * Toạ độ là TÂM ô bàn, đọc thẳng từ ảnh. Không có quầy bar.
 */
import type { ImagePlan, ImageSpot } from "../portrait"

const T = (code: string, zone: string, cx: number, cy: number, w = 44, h = 54, displayName = `Bàn ${code}`): ImageSpot => ({
  code, displayName, zone, kind: "TABLE", cx, cy, w, h,
})

export const BLANK_SOURCE: ImagePlan = {
  imageW: 1125,
  imageH: 613,
  spots: [
    T("VIP", "VIP", 162, 329, 54, 54, "Bàn VIP"),
    T("B1", "B", 316, 265), T("B2", "B", 395, 265),
    T("S6", "S", 280, 394), T("S5", "S", 348, 394), T("S4", "S", 418, 394), T("S3", "S", 484, 394),
    T("S2", "S", 549, 394), T("S1", "S", 615, 394, 38), // S1 nhích phải 9px cho khỏi chạm S2
    T("A1", "A", 761, 287, 76),
    { ...T("DUNG", "DUNG", 758, 391, 138, 60, "Bàn Đứng"), label: "Đứng" },
    T("N2", "N", 933, 287), T("N4", "N", 1048, 286), T("N1", "N", 931, 384), T("N3", "N", 1049, 385),
  ],
  fixtures: [
    { id: "kitchen", kind: "block", label: "Bếp mở", x: 480, y: 238, w: 210, h: 37 },
    { id: "door", kind: "block", label: "Cửa", x: 825, y: 222, w: 40, h: 40 },
  ],
}
