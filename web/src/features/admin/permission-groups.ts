/**
 * TU-34/NA-34 - Các nhóm quyền, ánh xạ sang permission thật.
 *
 * Prototype nói bằng ngôn ngữ của quán ("Duyệt giảm giá, hủy món"), backend
 * nói bằng mã permission. Một dòng chữ có thể ứng với nhiều mã (sửa và hủy
 * booking là hai permission riêng), nên ánh xạ là 1-nhiều và nằm đúng một chỗ.
 *
 * Nhóm không có mã nào (`codes` rỗng) là tính năng CHƯA có trong hệ thống.
 * Nó vẫn hiện để bảng khớp biên bản, nhưng ở trạng thái "chưa hỗ trợ" và
 * không gửi gì lên server — tạo một permission giả để checkbox bấm được sẽ là
 * một lời hứa sai với người quản trị.
 */
import type { AccountPermissionView } from "@/services/contracts"

export interface PermissionGroup {
  key: string
  label: string
  /** Permission thật; rỗng = chưa triển khai. */
  codes: readonly string[]
  /** Mã bị gỡ khi bỏ tích, nếu không phải cả nhóm: mã còn lại là quyền gốc của một vai khác. */
  revokeCodes?: readonly string[]
  /** Giải thích khi nhóm chưa dùng được. */
  unsupportedNote?: string
}

export const PERMISSION_GROUPS: readonly PermissionGroup[] = [
  { key: "report", label: "Xem báo cáo doanh thu", codes: ["report.read"] },
  {
    key: "phone",
    label: "Xem số điện thoại đầy đủ",
    // Hai mã: một cho hồ sơ khách, một cho booking. Biên bản coi đây là một
    // quyết định duy nhất, nên chúng bật tắt cùng nhau.
    codes: ["customer.phone.reveal", "booking.phone.reveal"],
  },
  { key: "booking", label: "Sửa / hủy booking", codes: ["reservation.update", "reservation.cancel"] },
  {
    key: "customer-history",
    label: "Gán lượt khuyết danh / xử lý hồ sơ trùng",
    codes: ["customer.history.manage"],
  },
  {
    key: "discount",
    label: "Duyệt giảm giá",
    codes: [],
    unsupportedNote: "Luật giảm giá chưa chốt.",
  },
  {
    // Q35 (25/12/2026). Người duyệt cần cả hai quyền của migration 0040. Thu ngân vốn có quyền thứ nhất, nên bỏ tích chỉ
    // gỡ quyền thứ hai. Không nằm trong "Tích đủ quyền trong ca": đây là quyết định của quản lý.
    key: "ready-cancel",
    label: "Duyệt hủy món đã làm xong",
    codes: ["order.cancel.approve", "order.cancel.ready"],
    revokeCodes: ["order.cancel.ready"],
  },
  { key: "accounts", label: "Quản lý tài khoản nhân viên", codes: ["user.manage"] },
  { key: "venue", label: "Cấu hình vận hành", codes: ["venue.configure"] },
  { key: "venue-settings", label: "Sửa VAT, tài khoản nhận tiền, bill, gọi món", codes: ["venue.settings.manage"] },
  { key: "service-teams", label: "Khai nhóm phục vụ, leader và lịch khu", codes: ["service_team.manage"] },
  { key: "payment-void", label: "Huỷ bill đã thu, hoàn tiền", codes: ["payment.void"] },
  { key: "cash-drawer", label: "Mở két, chi từ két, đếm két", codes: ["cash_drawer.manage"] },
  { key: "debt-limit", label: "Khai định mức nợ nhân viên", codes: ["debt.limit.manage"] },
  { key: "audit", label: "Xem nhật ký thao tác", codes: ["audit.read"] },
  { key: "stock-variance", label: "Xem Tổng kho và số lệch", codes: ["stock.variance.read"] },
  { key: "stock-read", label: "Xem kho và mức VAT", codes: ["stock.read"] },
  { key: "stock-write", label: "Ghi phiếu kho và sửa mặt hàng", codes: ["stock.write", "stock.item.manage"] },
  { key: "stock-vat", label: "Khai VAT hàng và món", codes: ["stock.vat.manage"] },
  { key: "stock-recipe", label: "Khai công thức món, trừ hàng đã bán", codes: ["stock.recipe.manage"] },
  { key: "accounting", label: "Xem khu Kế toán", codes: ["accounting.read"] },
  { key: "ipos-import", label: "Nhập file iPOS", codes: ["ipos.import"] },
  { key: "spending", label: "Xem đề xuất chi", codes: ["spending.read"] },
  { key: "spending-amount", label: "Sửa số tiền đề xuất chi", codes: ["spending.amount.edit"] },
  { key: "spending-people", label: "Chọn người duyệt chi", codes: ["spending.people.manage"] },
]

export interface GroupState {
  group: PermissionGroup
  /** Các mã SuperAdmin tick được cho tài khoản này (nằm trong trần). */
  availableCodes: string[]
  checked: boolean
  editable: boolean
  /** Nhóm chưa có permission tương ứng trong backend. */
  unsupported: boolean
  /** Nhóm nằm ngoài trần của tài khoản: không cấp được, không phải "chưa làm". */
  outOfCeiling: boolean
}

/**
 * Trạng thái checkbox của một nhóm.
 *
 * `checked` chỉ đúng khi MỌI mã cấp được trong nhóm đều đang bật: nửa bật nửa
 * tắt mà hiện dấu tick sẽ nói dối về quyền thực tế.
 *
 * Từ TU-32 (quyết định 16/11), một quyền ngoài vai trò vẫn tick được miễn là
 * nằm trong trần của tài khoản — backend trả `grantable` cho đúng việc đó.
 */
export function groupStates(permissions: readonly AccountPermissionView[]): GroupState[] {
  const byCode = new Map(permissions.map((permission) => [permission.code, permission]))
  return PERMISSION_GROUPS.map((group) => {
    const views = group.codes.map((code) => byCode.get(code)).filter((view) => view !== undefined)
    const grantable = views.filter((view) => view.grantable)
    return {
      group,
      availableCodes: views.filter((view) => view.editable).map((view) => view.code),
      checked: grantable.length > 0 && grantable.every((view) => view.enabled),
      editable: views.some((view) => view.editable),
      unsupported: group.codes.length === 0,
      outOfCeiling: group.codes.length > 0 && grantable.length === 0,
    }
  })
}

/** Payload gửi lên server khi bấm một nhóm: chỉ các mã nằm trong trần vai trò. */
export function groupPayload(state: GroupState, enabled: boolean): Record<string, boolean> {
  const revoke = state.group.revokeCodes
  const codes = enabled || !revoke ? state.availableCodes : state.availableCodes.filter((code) => revoke.includes(code))
  return Object.fromEntries(codes.map((code) => [code, enabled]))
}
