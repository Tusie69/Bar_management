/**
 * Admin · Nhân viên (`/admin/staff`) — Hưng chốt 20/12/2026.
 *
 * Danh sách nhân viên của quán đang xem trên Admin tổng (đổi quán bằng ô chọn quán ở thanh trên), dùng làm tag phụ
 * "Tên - Vai" của nguồn Nhân sự khi đặt bàn, cùng sáu cổ đông cố định của nguồn Cổ đông. Lễ tân sửa được cùng
 * danh sách này ngay trong form đặt bàn ("Sửa danh sách").
 *
 * Quyền: xem cần `customer.view_masked`; thêm/sửa/ẩn cần `booking.referrer.manage` (Chủ quán, Admin, Lễ tân).
 */
import { StaffReferrerManager } from "@/components/referrer-picker"
import { useCatalog } from "@/hooks/use-data"

export default function StaffReferrersPage() {
  const catalog = useCatalog()
  const venueName = catalog.data?.venue.name
  return (
    <section className="adm-card grid max-w-xl min-w-0 gap-3 p-4 sm:p-6" aria-labelledby="adm-staff-heading">
      <div className="grid gap-1">
        <h2 id="adm-staff-heading" className="adm-h2">
          Nhân viên{venueName ? ` · ${venueName}` : ""}
        </h2>
        <p className="adm-body text-[var(--adm-text-muted)]">
          Khi Lễ tân chọn nguồn <b>Nhân sự</b>, booking ghi tên nhân viên dạng “Tên - Vai” (vd. “Bằng - PV”). Nhân viên nghỉ
          thì bấm <b>Ẩn</b>: không chọn mới được nữa, booking cũ vẫn giữ tên.
        </p>
      </div>
      <StaffReferrerManager />
    </section>
  )
}
