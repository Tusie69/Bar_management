/**
 * TU-39 — Page registry của Trang Quản trị.
 *
 * Đây là NGUỒN DUY NHẤT quyết định sidebar, header và route của `/admin`.
 * Thêm một màn hình admin nghĩa là thêm một dòng ở đây rồi nối component vào
 * `admin-routes.tsx`; không ai phải sửa layout. Xem `docs/frontend.md`.
 *
 * Registry cố ý không import React hay icon: nó là dữ liệu thuần, nhờ đó test
 * chạy được mà không cần DOM, và thứ tự menu kiểm tra được bằng một assert.
 *
 * 31/12/2026 (Hưng): sidebar gom theo module nghiệp vụ (`ADMIN_MODULES`) thay cho một danh sách phẳng 15 mục.
 * Mỗi trang thuộc đúng một module; thứ tự trong `ADMIN_PAGES` là thứ tự trong module. Đường dẫn không đổi.
 */
import type { Permission } from "@/domain/access"

/**
 * - `integrated`: màn đã có nội dung nghiệp vụ thật.
 * - `pending`: đã có điểm cắm, đang chờ task của người khác (NA-33, TU-34…).
 * - `phase2`: đợt 2 theo biên bản, chưa có task và chưa có dữ liệu backend.
 */
export type AdminPageStatus = "integrated" | "pending" | "phase2"

/** Module lớn trên sidebar, đúng thứ tự hiện. `home` không có tiêu đề nhóm: Tổng quan luôn đứng một mình trên cùng. */
export const ADMIN_MODULES = [
  { id: "home", label: "Tổng quan" },
  { id: "operations", label: "Vận hành" },
  { id: "finance", label: "Tài chính" },
  { id: "stock", label: "Kho hàng" },
  { id: "customers", label: "Khách hàng" },
  { id: "setup", label: "Thiết lập" },
  { id: "monitoring", label: "Giám sát hệ thống" },
] as const

export type AdminModuleId = (typeof ADMIN_MODULES)[number]["id"]

export interface AdminPage {
  /** Đường dẫn con, nối sau `/admin/`. Không có dấu `/` ở đầu. */
  readonly path: string
  readonly module: AdminModuleId
  /** Nhãn trong sidebar. Theo Figma, ngắn gọn. */
  readonly label: string
  /** Tiêu đề hiện ở header. Mặc định trùng `label`, dài hơn khi cần rõ nghĩa. */
  readonly title: string
  /**
   * Permission ĐỌC của trang, lấy từ `PERMISSION_MATRIX` thật của backend.
   * `undefined` = không có permission đọc riêng; trang chỉ cần quyền vào
   * `/admin`. Không tự bịa permission mới cho màn chưa có endpoint.
   */
  readonly permission?: Permission
  readonly status: AdminPageStatus
  /** Mã task sở hữu nội dung nghiệp vụ, hiện trên trang placeholder. */
  readonly owner?: string
  /** Câu mô tả ngắn cho trang placeholder, để người dùng biết sẽ có gì. */
  readonly note?: string
}

export const ADMIN_BASE_PATH = "/admin"

export const ADMIN_PAGES: readonly AdminPage[] = [
  {
    path: "overview",
    module: "home",
    label: "Tổng quan",
    title: "Tổng quan",
    // Chưa có permission đọc riêng cho bảng điều hành ca: `report.read` là báo
    // cáo kinh doanh, không phải tình trạng bàn. Trang này do đó chỉ chặn ở
    // cửa `/admin`. Xem mục "Điểm còn thiếu" trong docs/frontend.md.
    status: "integrated",
    owner: "NA-33",
    note: "Chỉ số ca, sơ đồ bàn chỉ xem, cảnh báo điều hành và tỷ lệ lấp bàn theo khu.",
  },
  {
    path: "reports",
    module: "operations",
    label: "Báo cáo",
    title: "Báo cáo kinh doanh",
    permission: "report.read",
    status: "integrated",
    note: "Doanh thu đã thu, bill trung bình, lượt sử dụng bàn và chất lượng từng nguồn đặt.",
  },
  {
    // Q35 (25/12/2026): yêu cầu hủy món đã làm xong. Nằm ở đây để mở được cả từ trang quản trị chung ba quán.
    path: "cancellations",
    module: "operations",
    label: "Duyệt hủy món",
    title: "Duyệt hủy món",
    permission: "order.cancel.approve",
    status: "integrated",
    note: "Yêu cầu hủy món đang chờ duyệt, ai xin, ai duyệt và lý do.",
  },
  {
    // Đợt 4 (migration 0107): leader nào giữ khu nào, theo tuần và theo ngày.
    path: "service-teams",
    module: "operations",
    label: "Nhóm và khu",
    title: "Nhóm phục vụ và lịch khu",
    permission: "service_team.manage",
    status: "integrated",
    note: "Nhóm, leader, người trong nhóm, lịch xoay khu theo tuần và người giữ khu thay trong ngày.",
  },
  {
    path: "reconciliation",
    module: "finance",
    label: "Đối soát",
    title: "Đối soát cuối ngày",
    permission: "report.read",
    status: "integrated",
    // Giảm giá chưa có trong hệ thống (chờ HU-43), nên nó không nằm trong mô
    // tả này nữa. Phần dựng được là đối chiếu tiền mặt / chuyển khoản và bill
    // còn treo.
    note: "Đối chiếu tiền phải thu với tiền đã thu, theo hình thức và theo người thu.",
  },
  {
    // Mã 406: Kế toán mở cùng nội dung ở /ketoan. Quán chưa khai cửa hàng iPOS thì trang nói rõ là chưa có.
    path: "ipos",
    module: "finance",
    label: "Đối chiếu iPOS",
    title: "Đối chiếu iPOS",
    permission: "accounting.read",
    status: "integrated",
    note: "Bill từ iPOS theo từng đêm, so với bill thu trên app. Đặt ngày bắt đầu lấy doanh thu từ app ở đây.",
  },
  {
    // Đợt 3: huỷ bill đã thu, két tiền mặt, công nợ. Thu ngân mở cùng các mục này ở /payment/desk.
    path: "cashier",
    module: "finance",
    label: "Thu ngân",
    title: "Sổ thu ngân",
    permission: "report.read",
    status: "integrated",
    note: "Bill đã thu và huỷ bill, két tiền mặt, công nợ khách. Từng mục bật ở trang Cấu hình.",
  },
  {
    // Đợt 4: đề xuất chi gửi trong nhóm Telegram của quán. Kế toán mở cùng trang này ở /ketoan.
    path: "spending",
    module: "finance",
    label: "Đề xuất chi",
    title: "Đề xuất chi",
    permission: "spending.read",
    status: "integrated",
    note: "Ai xin chi gì, ai duyệt, ảnh chuyển khoản, và người được duyệt trong nhóm Telegram.",
  },
  {
    // Việc 505: xem gộp tồn kho các quán. Từng quán vẫn giữ sổ riêng ở /kho.
    path: "inventory",
    module: "stock",
    label: "Tổng kho",
    title: "Tổng kho",
    permission: "stock.variance.read",
    status: "integrated",
    note: "Tồn kho từng quán, hàng sắp hết và những lần đếm bị lệch.",
  },
  {
    path: "customers",
    module: "customers",
    label: "Hồ sơ khách",
    title: "Khách hàng",
    permission: "customer.view_masked",
    status: "integrated",
    note: "Danh sách khách và hồ sơ riêng từng khách: lượt ghé, booking, ghi chú phục vụ.",
  },
  {
    path: "visits",
    module: "customers",
    label: "Sổ lượt",
    title: "Sổ lượt tới quán",
    permission: "customer.view_masked",
    status: "integrated",
    owner: "NA-34",
    note: "Mọi lượt khách ngồi bàn, gán lượt khuyết danh và gợi ý gộp hồ sơ trùng.",
  },
  {
    // 20/12/2026 (Hưng chốt): danh sách nhân viên từng quán — tag phụ "Tên - Vai" của nguồn Nhân sự.
    path: "staff",
    module: "setup",
    label: "Nhân viên",
    title: "Nhân viên & cổ đông",
    permission: "customer.view_masked",
    status: "integrated",
    note: "Danh sách cổ đông và nhân viên riêng của từng quán, dùng làm tag phụ của nguồn đặt bàn.",
  },
  {
    path: "accounts",
    module: "setup",
    label: "Tài khoản",
    title: "Tài khoản & phân quyền",
    permission: "user.read",
    status: "integrated",
    note: "Danh sách tài khoản theo cổng đăng nhập, tạo tài khoản và đổi cấp truy cập.",
  },
  {
    path: "settings",
    module: "setup",
    label: "Cấu hình",
    title: "Cấu hình vận hành",
    // Chủ sở hữu và Admin Edit. Phần ca vận hành, giờ nhanh và mốc cảnh báo trong trang vẫn chỉ `venue.configure`
    // (Chủ sở hữu) sửa được; Admin thấy chúng dạng chỉ đọc.
    permission: "venue.settings.manage",
    status: "integrated",
    // Phạm vi là đúng những gì `PUT /settings` nhận. Danh mục nguồn đặt và mẫu
    // text Zalo chưa có endpoint, nên trang nói rõ là chưa cấu hình được thay
    // vì dựng một biểu mẫu không lưu được.
    note: "Ca vận hành, giờ nhanh đặt bàn, mốc cảnh báo, VAT, tài khoản nhận tiền, bill và màn gọi món.",
  },
  {
    path: "audit",
    module: "monitoring",
    label: "Nhật ký",
    title: "Nhật ký thao tác",
    permission: "audit.read",
    status: "integrated",
    note: "Lưu vết thao tác nhạy cảm: hủy booking, xem SĐT đầy đủ, giảm giá, đổi quyền.",
  },
  {
    path: "incidents",
    module: "monitoring",
    label: "Sự cố",
    title: "Nhật ký sự cố",
    permission: "audit.read",
    status: "integrated",
    note: "Nhân viên đã bấm gì và máy báo gì trong 48 giờ qua, để tìm lại lỗi không ai mô tả được.",
  },
]

/** Màn mặc định khi mở `/admin`. Luôn là mục đầu tiên của sidebar. */
export const ADMIN_HOME_PATH = `${ADMIN_BASE_PATH}/${ADMIN_PAGES[0].path}`

export function adminPagePath(page: AdminPage): string {
  return `${ADMIN_BASE_PATH}/${page.path}`
}

/**
 * Trang ứng với một URL. Khớp cả URL con (`/admin/accounts/12`) để màn chi
 * tiết của Nam vẫn giữ đúng mục sidebar đang sáng và đúng tiêu đề header.
 */
export function adminPageForPath(pathname: string): AdminPage | undefined {
  const normalized = pathname.replace(/\/+$/, "")
  return ADMIN_PAGES.find((page) => {
    const full = adminPagePath(page)
    return normalized === full || normalized.startsWith(`${full}/`)
  })
}
