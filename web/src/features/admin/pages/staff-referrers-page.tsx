/**
 * Admin · Cổ đông & nhân viên (`/admin/staff`).
 *
 * Danh sách của quán đang xem trên Admin tổng (đổi quán bằng ô chọn quán ở thanh trên): cổ đông cho nguồn Cổ đông,
 * nhân viên "Tên - Vai" cho nguồn Nhân sự. 21/12/2026: cổ đông mỗi quán một khác và sửa được như nhân viên. Lễ tân
 * sửa cổ đông ngay trong form đặt bàn ("Sửa danh sách") và nhân sự trong Cài đặt.
 *
 * Quyền: xem cần `customer.view_masked`; thêm/sửa/ẩn cần `booking.referrer.manage` (Chủ quán, Admin, Lễ tân).
 */
import { ReferrerManager } from "@/components/referrer-picker"
import { useCatalog } from "@/hooks/use-data"

export default function StaffReferrersPage() {
  const catalog = useCatalog()
  const venueName = catalog.data?.venue.name
  const suffix = venueName ? ` · ${venueName}` : ""
  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
      <section className="adm-card grid min-w-0 gap-3 p-4 sm:p-6" aria-labelledby="adm-shareholder-heading">
        <h2 id="adm-shareholder-heading" className="adm-h2">{`Cổ đông${suffix}`}</h2>
        <ReferrerManager kind="SHAREHOLDER" />
      </section>
      <section className="adm-card grid min-w-0 gap-3 p-4 sm:p-6" aria-labelledby="adm-staff-heading">
        <h2 id="adm-staff-heading" className="adm-h2">{`Nhân viên${suffix}`}</h2>
        <ReferrerManager kind="STAFF" />
      </section>
    </div>
  )
}
