/** Nhật ký sự cố — đổi một dòng kỹ thuật thành câu người quản lý đọc được. Hàm thuần. */
import type { IncidentEntryView } from "@/services/contracts"

const SCREENS: readonly [string, string][] = [
  ["/floor", "Sơ đồ bàn"],
  ["/home", "Trang chủ"],
  ["/overview", "Tổng quan"],
  ["/payment", "Thanh toán"],
  ["/cancel-payment", "Hủy thanh toán"],
  ["/reservations", "Đặt bàn"],
  ["/waitlist", "Danh sách chờ"],
  ["/guests", "Tra cứu khách"],
  ["/shareholders", "Cổ đông"],
  ["/reports", "Báo cáo"],
  ["/settings", "Cài đặt"],
  ["/chebien", "Chế biến"],
  ["/kho", "Kho"],
  ["/ketoan", "Kế toán"],
  ["/duyet-huy-mon", "Duyệt hủy món"],
  ["/phucvu", "Phục vụ"],
  ["/admin", "Trang quản trị"],
  ["/letan", "Lễ tân"],
]

const REQUESTS: readonly [RegExp, string][] = [
  [/^\/auth\/login/, "đăng nhập"],
  [/^\/auth\/logout/, "đăng xuất"],
  [/^\/auth/, "phiên đăng nhập"],
  [/^\/operations\/(undo|redo)/, "hoàn tác / làm lại"],
  [/^\/operations/, "nhật ký"],
  [/^\/inventory/, "kho"],
  [/^\/accounting/, "kế toán"],
  [/^\/tables\/groups/, "ghép / tách bàn"],
  [/^\/tables/, "sơ đồ bàn"],
  [/^\/bookings/, "đặt bàn"],
  [/^\/visits/, "lượt khách"],
  [/^\/waitlist/, "danh sách chờ"],
  [/^\/waiter\/menu/, "thực đơn"],
  [/^\/(waiter|orders)/, "gọi món"],
  [/^\/bills/, "hóa đơn / thanh toán"],
  [/^\/preparation/, "chế biến"],
  [/^\/reception/, "đếm khách"],
  [/^\/(customers|le-tan)/, "thông tin khách"],
  [/^\/reports/, "báo cáo"],
  [/^\/accounts/, "tài khoản"],
  [/^\/(settings|venues)/, "cấu hình quán"],
]

export function screenName(path: string): string {
  const match = SCREENS.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`))
  return match?.[1] ?? (path === "/" || path === "" ? "Trang chủ" : path)
}

const seconds = (ms: number) => `${(ms / 1_000).toFixed(1).replace(".", ",")} giây`

export function describeIncident(entry: IncidentEntryView): { title: string; detail: string } {
  const screen = `Màn: ${screenName(entry.screen)}`
  switch (entry.kind) {
    case "SCREEN":
      return { title: `Mở màn ${screenName(entry.screen)}`, detail: entry.screen }
    case "TAP":
      return { title: `Bấm “${entry.label}”`, detail: screen }
    case "NOTICE":
      return { title: `Máy báo: ${entry.message ?? entry.label}`, detail: screen }
    case "CRASH":
      return { title: entry.label, detail: [entry.message, screen].filter(Boolean).join(" · ") }
    case "FREEZE":
    case "NETWORK":
      return { title: entry.label, detail: screen }
    case "REQUEST": {
      const subject = REQUESTS.find(([pattern]) => pattern.test(entry.path ?? ""))?.[1] ?? "dữ liệu"
      const verb = entry.method === "GET" ? "Tải" : "Gửi"
      const outcome = entry.isError ? "bị lỗi" : entry.method === "GET" ? "chậm" : "thành công"
      const technical = [
        `${entry.method ?? ""} ${entry.path ?? ""}`.trim(),
        entry.status ? String(entry.status) : null,
        entry.code,
        entry.durationMs === null || entry.durationMs < 1_000 ? null : seconds(entry.durationMs),
      ].filter(Boolean)
      return {
        title: `${verb} ${subject}: ${outcome}${entry.isError && entry.message ? ` — ${entry.message}` : ""}`,
        detail: technical.join(" · "),
      }
    }
  }
}
