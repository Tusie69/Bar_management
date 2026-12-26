import {
  CalendarClock,
  ChartColumn,
  CircleDollarSign,
  FileX2,
  LayoutDashboard,
  ListOrdered,
  Settings,
  Users,
  type LucideIcon,
} from "lucide-react"
import type { Permission } from "@/domain/access"
import type { AuthPortal } from "@/domain/auth-portal"
import type { RoleCode } from "@/domain/enums"
import { canEnterAdmin } from "@/features/admin/admin-access"
import { legacyReportsConnected, paymentCancelFlowConnected } from "@/services/connected"
import { isPaymentAvailable } from "@/services/payment"

export interface NavItem {
  to: string
  label: string
  short: string
  icon: LucideIcon
  permission?: Permission
  available?: boolean
  /** Trang nằm trong /admin: phải qua được cửa quản trị, có quyền thôi chưa đủ. */
  admin?: boolean
  mobile: boolean
}

/** Báo cáo thật nằm ở trang quản trị; `/reports` cũ chỉ còn dữ liệu ở bản mô phỏng. */
export const REPORTS_PATH = legacyReportsConnected ? "/reports" : "/admin/reports"

// v2 nav: "Điều phối" (floor) is the home screen. /overview still routes, just not listed.
export const NAV: NavItem[] = [
  { to: "/floor", label: "Điều phối", short: "Điều phối", icon: LayoutDashboard, mobile: true },
  {
    to: "/payment",
    label: "Thu tiền",
    short: "Thu tiền",
    icon: CircleDollarSign,
    permission: "payment.collect",
    available: isPaymentAvailable,
    mobile: true,
  },
  {
    to: "/cancel-payment",
    label: "Duyệt huỷ thanh toán",
    short: "Duyệt huỷ",
    icon: FileX2,
    permission: "audit.read",
    available: isPaymentAvailable && paymentCancelFlowConnected,
    mobile: false,
  },
  { to: "/reservations", label: "Đặt bàn", short: "Đặt bàn", icon: CalendarClock, mobile: true },
  { to: "/waitlist", label: "Chờ", short: "Chờ", icon: ListOrdered, mobile: true },
  { to: "/guests", label: "Khách", short: "Khách", icon: Users, mobile: true },
  {
    to: REPORTS_PATH,
    label: "Báo cáo",
    short: "Báo cáo",
    icon: ChartColumn,
    permission: "report.read",
    admin: !legacyReportsConnected,
    mobile: false,
  },
  { to: "/settings", label: "Cài đặt", short: "Cài đặt", icon: Settings, mobile: false },
]

export interface NavViewer {
  role: RoleCode
  portal: AuthPortal | null
  can: (permission: Permission) => boolean
}

/** Mục này có mở được với người đang đăng nhập không. */
export function navVisible(item: NavItem, { role, portal, can }: NavViewer): boolean {
  if (item.available === false) return false
  if (item.permission && !can(item.permission)) return false
  return !item.admin || canEnterAdmin(role, portal)
}
