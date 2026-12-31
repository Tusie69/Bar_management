/**
 * RBAC matrix from database/08-security-and-rbac.md §3.
 * Roles are TECH_PROPOSED; assignment is still pending PO approval.
 * The backend is the authority. The UI only uses this to disable controls
 * and explain why; the mock server enforces the same matrix.
 */
import type { RoleCode } from "./enums"

export type Permission =
  | "reservation.create"
  | "reservation.update"
  | "reservation.cancel"
  | "reservation.mark_no_show"
  | "table.assign"
  | "table.assign_override"
  | "table.spare.configure"
  | "table.service_status"
  | "visit.checkin"
  | "visit.walkin"
  | "visit.move"
  | "visit.combine"
  | "visit.split"
  | "table.group.manage"
  | "table.group.service"
  | "visit.end"
  | "visit.mark_paid"
  | "waitlist.create"
  | "waitlist.cancel"
  | "waitlist.claim"
  | "waitlist.record_contact"
  | "waitlist.accept_offer"
  | "hold.set_deadline"
  | "hold.release"
  | "customer.view_masked"
  | "customer.phone.reveal"
  // NA-52: tra cứu khách của Lễ tân (tên + SĐT đầy đủ + lịch sử đặt/đến, mọi
  // ngày). Từ 13/12/2026 (migration 0061) Lễ tân cũng có "customer.phone.reveal"
  // và "booking.phone.reveal" để xem đủ SĐT và xuất text có SĐT.
  | "customer.directory.lookup"
  // 12/12/2026: Lễ tân sửa hồ sơ khách cũ (tên, SĐT, cổ đông) ở màn Tìm khách.
  | "customer.profile.update"
  // 20/12/2026 (migration 0068): thêm/sửa danh sách cổ đông và nhân viên làm tag phụ của nguồn đặt.
  | "booking.referrer.manage"
  | "booking.shareholder.manage"
  // 22/12/2026 (migration 0074): xóa hẳn booking hoặc lượt khách nhập nhầm, không khôi phục được.
  | "booking.purge"
  // 21/12/2026 (migration 0071): bật/tắt tự đếm từng số của cửa sổ Đếm khách.
  | "guest_count.auto.configure"
  | "venue.social.configure"
  | "booking.phone.call"
  | "booking.phone.reveal"
  | "customer.anonymize"
  | "audit.read"
  | "report.read"
  | "venue.configure"
  // 24/12/2026 (migration 0082): cấu hình đợt 2 — VAT, tài khoản nhận tiền, bill, gọi món, tính năng.
  | "venue.settings.manage"
  | "user.read"
  | "user.manage"
  | "operation.undo"
  // TU-32: gian giao phan quyen cho module order. Chua co endpoint nao dung,
  // nen UI cung chua co control nao doc chung; chung o day de bang role x
  // permission phan anh dung sau cap va de route guard tuong lai co cho neo.
  | "order.create"
  | "order.read"
  | "payment.collect"
  // Đợt 3 (migration 0095): huỷ bill đã thu và hoàn tiền; tích riêng cho từng người trong ca.
  | "payment.void"
  // Đợt 3 (migration 0096): tiền đầu ca, chi từ két, đếm két, nhận bàn giao.
  | "cash_drawer.manage"
  // Đợt 3 (migration 0097): định mức nợ của từng nhân viên.
  | "debt.limit.manage"
  | "preparation.bar.read"
  | "preparation.bar.transition"
  | "preparation.kitchen.read"
  | "preparation.kitchen.transition"
  | "preparation.print.retry"
  // Module Phuc vu 5. Phuc vu sua so luong va GUI yeu cau huy; quyen phe duyet
  // va quyen ghi hao thuoc nguoi khac — do la ca diem cua viec phe duyet.
  | "order.line.adjust"
  | "order.cancel.request"
  | "order.cancel.approve"
  | "order.cancel.ready"
  // Việc 505 (migration 0088): kho từng quán. Số lệch và tồn ước tính chỉ Admin thấy, máy chủ không gửi cho thủ kho.
  | "stock.read"
  | "stock.write"
  | "stock.item.manage"
  | "stock.variance.read"
  // Migration 0100: khai mức VAT cho hàng và món; tách khỏi quyền sửa mặt hàng của thủ kho.
  | "stock.vat.manage"
  | "stock.recipe.manage"
  // Q47 (migration 0101): Kế toán xem và xuất số liệu của quán mình.
  | "accounting.read"
  // Mã 406 (migration 0114): nhập file bán hàng iPOS để đối chiếu.
  | "ipos.import"
  // Đợt 4 (migration 0107): nhóm phục vụ, leader và lịch khu.
  | "service_team.manage"
  // Đợt 4 (migration 0108): đề xuất chi gửi trong nhóm Telegram.
  | "spending.read"
  | "spending.amount.edit"
  | "spending.people.manage"

const O: RoleCode = "OWNER"
const A: RoleCode = "ADMIN"
const M: RoleCode[] = [O, A]
const R: RoleCode = "RECEPTIONIST"
const CC: RoleCode = "CUSTOMER_CARE"
const C: RoleCode = "CASHIER"
const W: RoleCode = "WAITER"
const B: RoleCode = "BAR"
const K: RoleCode = "KITCHEN"
const S: RoleCode = "WAREHOUSE"
const AC: RoleCode = "ACCOUNTANT"

export const PERMISSION_MATRIX: Record<Permission, RoleCode[]> = {
  "reservation.create": [...M, R],
  "reservation.update": [...M, R],
  "reservation.cancel": [...M, R],
  "reservation.mark_no_show": [...M, R],
  "table.assign": [...M, R],
  "table.assign_override": M,
  "table.spare.configure": [...M, R],
  // Chốt 05/12/2026: Lễ tân mở lại phục vụ một bàn được, nhưng vẫn KHÔNG có
  // `venue.configure` (cấu hình cả quán). Xem migration 0053.
  "table.service_status": [...M, R],
  "visit.checkin": [...M, R],
  "visit.walkin": [...M, R],
  // Module Phục vụ 1 (migration 0032): Phục vụ dọn chỗ cho khách ĐANG NGỒI.
  // Ba quyền này đều gắn vào một Visit đang mở, nên chúng không mở ra việc xếp
  // mặt bằng — việc đó đi qua hai quyền cụm bàn ở dưới.
  "visit.move": [...M, R, W],
  "visit.combine": [...M, R, W],
  "visit.split": [...M, R, W],
  // C1: a layout cluster is managed without touching a guest, so it has its own
  // permission; the server grants it to Lễ tân and the management roles.
  "table.group.manage": [...M, R],
  // 21/12/2026 (migration 0070): quyền hẹp của Phục vụ, chỉ cụm trống và chỉ hôm nay.
  // Lễ tân không cần vì đã có quyền rộng hơn; Bartender không có.
  "table.group.service": [...M, W],
  "visit.end": [...M, R, C],
  "visit.mark_paid": [...M, C],
  "waitlist.create": [...M, R, CC],
  "waitlist.cancel": [...M, R, CC],
  "waitlist.claim": [...M, R, CC],
  "waitlist.record_contact": [...M, R, CC],
  "waitlist.accept_offer": [...M, R, CC],
  "hold.set_deadline": [...M, R, CC],
  "hold.release": [...M, R],
  "customer.view_masked": [...M, R, CC, C],
  "customer.phone.reveal": [...M, R],
  "customer.directory.lookup": [...M, R],
  "customer.profile.update": [...M, R],
  "booking.referrer.manage": [...M, R],
  // 22/12/2026 (migration 0072, 0077): danh sách cổ đông — Chủ quán, Admin và Lễ tân sửa.
  "booking.shareholder.manage": [...M, R],
  "booking.purge": [...M, R],
  "guest_count.auto.configure": [...M, R],
  // 22/12/2026 (migration 0076): khu Social cho khách đứng.
  "venue.social.configure": [...M, R],
  "booking.phone.call": [...M, R],
  "booking.phone.reveal": [...M, R],
  "customer.anonymize": [O],
  "audit.read": M,
  "report.read": M,
  "venue.configure": [O],
  "venue.settings.manage": M,
  "user.read": M,
  "user.manage": M,
  // Máy chủ chỉ cho hoàn tác thao tác của chính phiên đăng nhập đó.
  "operation.undo": [...M, R, W],
  // Phuc vu goi mon va xem trang thai cho thanh toan; Bartender xem hoa don quay bar
  // de in/chot bill nhung KHONG co quyen thu tien; Thu ngan co ca thu tien.
  "order.create": [...M, C, W],
  "order.read": [...M, C, W, B],
  "payment.collect": [...M, C],
  "payment.void": M,
  "cash_drawer.manage": [...M, C],
  "debt.limit.manage": M,
  "preparation.bar.read": [...M, B],
  "preparation.bar.transition": [...M, B],
  "preparation.kitchen.read": [...M, K],
  "preparation.kitchen.transition": [...M, K],
  "preparation.print.retry": [...M, B, K],
  "order.line.adjust": [...M, C, W],
  "order.cancel.request": [...M, C, W],
  // Phuc vu KHONG duyet huy mon cua chinh minh.
  "order.cancel.approve": [...M, C],
  // Bo mot ly da pha la quyet dinh cua quan ly.
  "order.cancel.ready": M,
  "stock.read": [...M, S, AC],
  "stock.write": [...M, S],
  "stock.item.manage": [...M, S],
  "stock.variance.read": M,
  "stock.vat.manage": M,
  "stock.recipe.manage": M,
  "accounting.read": [...M, AC],
  "ipos.import": [...M, AC],
  "service_team.manage": M,
  "spending.read": [...M, AC],
  "spending.amount.edit": [O, AC],
  "spending.people.manage": [O],
}

export const PERMISSION_LABEL: Record<Permission, string> = {
  "reservation.create": "Tạo booking",
  "reservation.update": "Sửa booking",
  "reservation.cancel": "Hủy booking",
  "reservation.mark_no_show": "Xác nhận không tới",
  "table.assign": "Phân bàn",
  "table.assign_override": "Phân bàn vượt quy tắc (sơ cua, quá sức chứa)",
  "table.spare.configure": "Đặt hoặc bỏ bàn sơ cua",
  "table.service_status": "Ngưng phục vụ hoặc mở lại phục vụ một bàn",
  "visit.checkin": "Check-in",
  "visit.walkin": "Nhận Walk-in",
  "visit.move": "Đổi bàn",
  "visit.combine": "Ghép bàn",
  "visit.split": "Tách bàn",
  "table.group.manage": "Ghép / tách cụm bàn",
  "table.group.service": "Ghép / tách cụm bàn trống của hôm nay",
  "visit.end": "Nhả bàn khi khách rời",
  "visit.mark_paid": "Đánh dấu đã thanh toán",
  "waitlist.create": "Thêm vào danh sách chờ",
  "waitlist.cancel": "Hủy mục chờ",
  "waitlist.claim": "Nhận liên hệ mục chờ",
  "waitlist.record_contact": "Ghi kết quả liên hệ",
  "waitlist.accept_offer": "Xác nhận khách nhận bàn",
  "hold.set_deadline": "Gia hạn giữ bàn",
  "hold.release": "Nhả giữ bàn",
  "customer.view_masked": "Xem khách (SĐT che)",
  "customer.phone.reveal": "Xem SĐT đầy đủ",
  "customer.directory.lookup": "Tra cứu khách (SĐT đầy đủ + lịch sử)",
  "customer.profile.update": "Sửa hồ sơ khách (tên, SĐT, cổ đông)",
  "booking.referrer.manage": "Sửa danh sách nhân viên (tag phụ nguồn đặt)",
  "booking.shareholder.manage": "Sửa danh sách cổ đông (tag phụ nguồn đặt)",
  "booking.purge": "Xóa hẳn lượt nhập nhầm",
  "guest_count.auto.configure": "Bật, tắt tự đếm khách và bàn",
  "venue.social.configure": "Bật, tắt khu Social",
  "booking.phone.call": "Gọi khách qua trình gọi điện",
  "booking.phone.reveal": "Xem SĐT đầy đủ của booking",
  "customer.anonymize": "Ẩn danh khách",
  "audit.read": "Xem nhật ký",
  "report.read": "Xem báo cáo",
  "venue.configure": "Cấu hình quán",
  "venue.settings.manage": "Sửa VAT, tài khoản nhận tiền, bill, gọi món",
  "user.read": "Xem danh sách tài khoản",
  "user.manage": "Quản lý tài khoản",
  "operation.undo": "Hoàn tác / Làm lại",
  "order.create": "Gọi món, lên đơn",
  "order.read": "Xem đơn và trạng thái chờ thanh toán",
  "payment.collect": "Thu tiền, in bill",
  "payment.void": "Huỷ bill đã thu, hoàn tiền",
  "cash_drawer.manage": "Mở két, chi từ két, đếm két",
  "debt.limit.manage": "Khai định mức nợ nhân viên",
  "preparation.bar.read": "Xem hàng đợi Bar",
  "preparation.bar.transition": "Xử lý phiếu Bar",
  "preparation.kitchen.read": "Xem hàng đợi Bếp",
  "preparation.kitchen.transition": "Xử lý phiếu Bếp",
  "preparation.print.retry": "Yêu cầu in lại phiếu chế biến",
  "order.line.adjust": "Sửa số lượng món khi quầy chưa nhận phiếu",
  "order.cancel.request": "Gửi yêu cầu hủy món",
  "order.cancel.approve": "Phê duyệt hoặc từ chối yêu cầu hủy món",
  "order.cancel.ready": "Hủy và duyệt hủy món đã làm xong (ghi hao)",
  "stock.read": "Xem kho",
  "stock.write": "Nhập hàng, ghi hao, đếm hàng",
  "stock.item.manage": "Thêm, sửa mặt hàng trong kho",
  "stock.variance.read": "Xem tồn ước tính và số lệch",
  "stock.vat.manage": "Khai mức VAT cho hàng và món",
  "stock.recipe.manage": "Khai công thức món, bật trừ hàng đã bán",
  "accounting.read": "Xem và xuất số liệu kế toán",
  "ipos.import": "Nhập file iPOS để đối chiếu",
  "service_team.manage": "Khai nhóm phục vụ, leader và lịch khu",
  "spending.read": "Xem và xuất đề xuất chi",
  "spending.amount.edit": "Sửa số tiền của đề xuất chi",
  "spending.people.manage": "Chọn người duyệt chi trong nhóm Telegram",
}

export function roleCan(role: RoleCode, permission: Permission): boolean {
  return PERMISSION_MATRIX[permission].includes(role)
}

export const PERMISSION_GROUPS: { title: string; items: Permission[] }[] = [
  {
    title: "Đặt bàn",
    items: [
      "reservation.create",
      "reservation.update",
      "reservation.cancel",
      "booking.purge",
      "reservation.mark_no_show",
      "table.assign",
      "table.assign_override",
      "table.spare.configure",
      "table.service_status",
    ],
  },
  {
    title: "Vận hành sàn",
    items: [
      "visit.checkin",
      "visit.walkin",
      "visit.move",
      "visit.combine",
      "visit.split",
      "table.group.manage",
      "table.group.service",
      "visit.end",
      "visit.mark_paid",
    ],
  },
  {
    title: "Danh sách chờ",
    items: [
      "waitlist.create",
      "waitlist.cancel",
      "waitlist.claim",
      "waitlist.record_contact",
      "waitlist.accept_offer",
      "hold.set_deadline",
      "hold.release",
    ],
  },
  {
    title: "Khách & dữ liệu",
    items: [
      "customer.view_masked",
      "customer.phone.reveal",
      "customer.directory.lookup",
      "customer.profile.update",
      "booking.referrer.manage",
      "booking.shareholder.manage",
      "guest_count.auto.configure",
      "venue.social.configure",
      "booking.phone.call",
      "booking.phone.reveal",
      "customer.anonymize",
      "audit.read",
      "report.read",
    ],
  },
  {
    title: "Quản trị",
    items: [
      "venue.configure",
      "venue.settings.manage",
      "service_team.manage",
      "user.read",
      "user.manage",
      "operation.undo",
    ],
  },
  // Nhóm này hiện chỉ để đối chiếu phân quyền sáu cấp. Chưa có màn hình nào
  // trong web đọc ba permission đó vì module order chưa tồn tại.
  {
    title: "Gọi món & thanh toán",
    items: ["order.create", "order.read", "payment.collect", "payment.void", "cash_drawer.manage", "debt.limit.manage"],
  },
  {
    title: "Chế biến",
    items: [
      "preparation.bar.read",
      "preparation.bar.transition",
      "preparation.kitchen.read",
      "preparation.kitchen.transition",
      "preparation.print.retry",
    ],
  },
  {
    title: "Kho",
    items: [
      "stock.read",
      "stock.write",
      "stock.item.manage",
      "stock.variance.read",
      "stock.vat.manage",
      "stock.recipe.manage",
    ],
  },
  { title: "Kế toán", items: ["accounting.read", "ipos.import", "spending.read", "spending.amount.edit", "spending.people.manage"] },
]
