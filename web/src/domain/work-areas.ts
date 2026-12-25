/**
 * Người thay ca (chốt 25/12/2026): ai vắng thì Chủ quán tích đủ quyền cho người
 * thay, không khoá cứng theo vai trò.
 *
 * File này trả lời hai câu bằng dữ liệu thuần, để test được mà không cần DOM:
 * tích những mã nào thì làm thay được một việc, và có những mã nào thì mở được
 * khu vực nào trên web. Máy chủ vẫn kiểm từng quyền trên từng API; ở đây chỉ mở
 * đúng cửa cho người đã được cấp quyền.
 */
import { PERMISSION_MATRIX, type Permission } from "./access"
import type { AuthPortal } from "./auth-portal"
import type { RoleCode } from "./enums"

export type WorkArea = "floor" | "waiter" | "preparation" | "payment" | "stock" | "accounting"

export const WORK_AREA: Readonly<Record<WorkArea, { label: string; path: string }>> = {
  floor: { label: "Lễ tân", path: "/floor" },
  waiter: { label: "Phục vụ", path: "/phucvu" },
  preparation: { label: "Pha chế, bếp", path: "/chebien" },
  payment: { label: "Thu tiền", path: "/payment" },
  stock: { label: "Kho", path: "/kho" },
  accounting: { label: "Kế toán", path: "/ketoan" },
}
const AREAS = Object.keys(WORK_AREA) as WorkArea[]

/** Khu vực vốn có của từng vai nhân viên; phần tử đầu là nhà. Vai quản trị không dùng cơ chế này. */
function nativeAreas(role: RoleCode, portal: AuthPortal | null): readonly WorkArea[] {
  switch (role) {
    case "RECEPTIONIST":
    case "CUSTOMER_CARE":
      return ["floor"]
    case "WAITER":
      return ["waiter"]
    case "BAR":
      return portal === "waiter" ? ["waiter", "preparation"] : ["preparation"]
    case "KITCHEN":
      return ["preparation"]
    case "CASHIER":
      return ["payment"]
    case "WAREHOUSE":
      return ["stock"]
    case "ACCOUNTANT":
      return ["accounting"]
    default:
      return []
  }
}

/**
 * Bộ quyền đủ để LÀM VIỆC trong khu vực, không phải chỉ để đọc. Thu ngân và
 * Bartender vốn có `order.create`, nên khu Phục vụ đòi thêm `visit.move`: thiếu
 * nó thì hai vai này tự nhiên mọc thêm một khu vực dù chưa ai tích gì.
 */
function areaUnlocked(area: WorkArea, can: (permission: Permission) => boolean): boolean {
  switch (area) {
    case "floor":
      return can("customer.view_masked") && can("reservation.create") && can("visit.checkin")
    case "waiter":
      return can("order.read") && can("order.create") && can("visit.move")
    case "preparation":
      return can("preparation.bar.read") || can("preparation.kitchen.read")
    case "payment":
      return can("payment.collect")
    // Kế toán vốn có `stock.read` để xem mức VAT, nên khu Kho đòi quyền ghi phiếu.
    case "stock":
      return can("stock.read") && can("stock.write")
    case "accounting":
      return can("accounting.read")
  }
}

export interface WorkAreaAccess {
  /** Khu vực gốc của vai; null với Chủ quán và Admin. */
  home: WorkArea | null
  /** Khu vực có thêm nhờ quyền được tích. Rỗng với mọi vai khi chưa tích gì. */
  extra: readonly WorkArea[]
}

export function workAreaAccess(
  role: RoleCode,
  portal: AuthPortal | null,
  can: (permission: Permission) => boolean,
): WorkAreaAccess {
  const native = nativeAreas(role, portal)
  if (!native.length) return { home: null, extra: [] }
  return { home: native[0], extra: AREAS.filter((area) => !native.includes(area) && areaUnlocked(area, can)) }
}

/** Các khu vực khác để chuyển sang; rỗng khi tài khoản chỉ có khu vực của mình. */
export function switchableAreas(access: WorkAreaAccess, current: WorkArea | null): WorkArea[] {
  if (!access.home || !access.extra.length) return []
  return [access.home, ...access.extra].filter((area) => area !== current)
}

/** Màn của Lễ tân mà người thay ca mở được. Cấu hình quán và báo cáo không nằm ở đây. */
const FLOOR_PATHS: ReadonlySet<string> = new Set([
  "/floor",
  "/home",
  "/reservations",
  "/waitlist",
  "/guests",
  "/shareholders",
])

export function workAreaOfPath(pathname: string): WorkArea | null {
  const under = (base: string) => pathname === base || pathname.startsWith(`${base}/`)
  if (under("/payment")) return "payment"
  if (under("/phucvu")) return "waiter"
  if (under("/chebien")) return "preparation"
  if (under("/kho")) return "stock"
  if (under("/ketoan")) return "accounting"
  return FLOOR_PATHS.has(pathname) ? "floor" : null
}

/* ---------- Bảng phân quyền: việc làm thay ---------- */

export interface CoverJob {
  key: string
  label: string
  codes: readonly string[]
}

const permissionsOf = (role: RoleCode): string[] =>
  (Object.keys(PERMISSION_MATRIX) as Permission[]).filter((code) => PERMISSION_MATRIX[code].includes(role))

/**
 * Mỗi việc là đúng bộ quyền mặc định của vai tương ứng, lấy từ ma trận vai để
 * hai nơi không lệch nhau. Không vai nào trong năm vai này có quyền quản lý tài
 * khoản hay sửa VAT, tài khoản nhận tiền, nên "đủ quyền trong ca" cũng không
 * kéo theo chúng.
 */
export const COVER_JOBS: readonly CoverJob[] = [
  { key: "reception", label: "Lễ tân: đặt bàn, nhận khách, xếp bàn", codes: permissionsOf("RECEPTIONIST") },
  {
    key: "waiter",
    label: "Phục vụ: gọi món, đổi và ghép bàn",
    // Hai mã báo món xong chỉ có ở máy chủ (migration 0039), ma trận web không khai.
    codes: [...permissionsOf("WAITER"), "preparation.ready.read", "preparation.ready.acknowledge"],
  },
  { key: "bar", label: "Pha chế: nhận và làm phiếu quầy", codes: permissionsOf("BAR") },
  { key: "kitchen", label: "Bếp: nhận và làm phiếu bếp", codes: permissionsOf("KITCHEN") },
  { key: "cashier", label: "Thu ngân: xuất bill và thu tiền", codes: permissionsOf("CASHIER") },
  // Tách riêng vì không phải Thu ngân nào cũng được huỷ bill đã thu (Q38).
  { key: "payment-void", label: "Huỷ bill đã thu, hoàn tiền", codes: ["payment.void"] },
]

export interface CoverPermission {
  code: string
  grantedByRole: boolean
  enabled: boolean
  editable: boolean
  grantable: boolean
}

export interface CoverJobState {
  job: CoverJob
  checked: boolean
  /** Vai trò đã có sẵn toàn bộ việc này: hiện dấu tích nhưng không cần bấm. */
  native: boolean
  editable: boolean
}

type Draft = Readonly<Record<string, boolean>>

const viewsOf = (job: CoverJob, permissions: readonly CoverPermission[]) =>
  permissions.filter((permission) => job.codes.includes(permission.code) && permission.grantable)

export function coverJobStates(permissions: readonly CoverPermission[], draft: Draft): CoverJobState[] {
  return COVER_JOBS.map((job) => {
    const views = viewsOf(job, permissions)
    const native = views.length > 0 && views.every((view) => view.grantedByRole && view.enabled)
    return {
      job,
      checked: views.length > 0 && views.every((view) => draft[view.code] ?? view.enabled),
      native,
      editable: !native && views.some((view) => view.editable),
    }
  })
}

/**
 * Bản nháp mới sau khi bật hoặc tắt vài việc.
 *
 * Các việc dùng chung mã (`order.read` có ở Phục vụ, Pha chế và Thu ngân), nên
 * khi tắt một việc phải chừa lại quyền gốc của vai và quyền mà việc khác còn
 * đang bật cần tới. Mã nào quay về đúng giá trị đang lưu thì bỏ khỏi nháp, để
 * "Chưa lưu" chỉ hiện khi thật sự có thay đổi.
 */
export function toggleCoverJobs(
  permissions: readonly CoverPermission[],
  draft: Draft,
  keys: readonly string[],
  enabled: boolean,
): Record<string, boolean> {
  const next: Record<string, boolean> = { ...draft }
  const kept = new Set(
    coverJobStates(permissions, draft)
      .filter((state) => state.checked && !keys.includes(state.job.key))
      .flatMap((state) => state.job.codes),
  )
  for (const job of COVER_JOBS.filter((item) => keys.includes(item.key))) {
    for (const view of viewsOf(job, permissions)) {
      if (!view.editable) continue
      if (!enabled && (view.grantedByRole || kept.has(view.code))) continue
      if (view.enabled === enabled) delete next[view.code]
      else next[view.code] = enabled
    }
  }
  return next
}
