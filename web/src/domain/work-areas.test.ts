import { describe, expect, it } from "vitest"
import { PERMISSION_MATRIX, roleCan, type Permission } from "./access"
import type { AuthPortal } from "./auth-portal"
import type { RoleCode } from "./enums"
import {
  COVER_JOBS,
  coverJobStates,
  switchableAreas,
  toggleCoverJobs,
  workAreaAccess,
  workAreaOfPath,
} from "./work-areas"

const STAFF: [RoleCode, AuthPortal][] = [
  ["RECEPTIONIST", "receptionist"],
  ["CUSTOMER_CARE", "customer-care"],
  ["CASHIER", "cashier"],
  ["WAITER", "waiter"],
  ["BAR", "preparation"],
  ["BAR", "waiter"],
  ["KITCHEN", "preparation"],
  ["WAREHOUSE", "warehouse"],
  ["ACCOUNTANT", "accountant"],
]
const ALL = COVER_JOBS.map((job) => job.key)
const codesOf = (key: string) => COVER_JOBS.find((job) => job.key === key)!.codes

function viewsFor(role: RoleCode) {
  const extra = ["preparation.ready.read", "preparation.ready.acknowledge"]
  return [...Object.keys(PERMISSION_MATRIX), ...extra].map((code) => {
    const on = extra.includes(code) ? role === "WAITER" || role === "CASHIER" : roleCan(role, code as Permission)
    const grantable = code !== "venue.configure" && code !== "customer.anonymize"
    return { code, grantedByRole: on, enabled: on, grantable, editable: grantable && code !== "user.read" }
  })
}

describe("khu vực của người thay ca", () => {
  it.each(STAFF)("%s ở cổng %s không mọc thêm khu vực khi chưa tích gì", (role, portal) => {
    const access = workAreaAccess(role, portal, (code) => roleCan(role, code))
    expect(access.extra).toEqual([])
    expect(switchableAreas(access, access.home)).toEqual([])
  })

  it.each(STAFF)("%s ở cổng %s mở được mọi khu vực khi tích đủ quyền trong ca", (role, portal) => {
    const draft = toggleCoverJobs(viewsFor(role), {}, ALL, true)
    const access = workAreaAccess(role, portal, (code) => draft[code] ?? roleCan(role, code))
    expect(new Set([access.home, ...access.extra]).size + (role === "BAR" && portal === "waiter" ? 1 : 0)).toBe(
      // Bốn khu vực trong ca, cộng khu vực riêng của Thủ kho và Kế toán.
      role === "WAREHOUSE" || role === "ACCOUNTANT" ? 5 : 4,
    )
  })

  it("tích quyền Kho hoặc Kế toán thì mở đúng khu vực đó cho vai khác", () => {
    const extraWith = (...codes: string[]) =>
      workAreaAccess("CASHIER", "cashier", (code) => codes.includes(code) || roleCan("CASHIER", code)).extra
    expect(extraWith("accounting.read")).toEqual(["accounting"])
    expect(extraWith("stock.read")).toEqual([])
    expect(extraWith("stock.read", "stock.write")).toEqual(["stock"])
    expect(workAreaOfPath("/kho")).toBe("stock")
    expect(workAreaOfPath("/ketoan")).toBe("accounting")
  })

  it("Chủ quán và Admin giữ cách điều hướng cũ", () => {
    expect(workAreaAccess("OWNER", "admin", () => true)).toEqual({ home: null, extra: [] })
    expect(workAreaAccess("ADMIN", "admin", () => true)).toEqual({ home: null, extra: [] })
  })

  it("trang cấu hình, báo cáo và trang chủ không thuộc khu vực nào", () => {
    for (const path of ["/", "/settings", "/reports", "/admin", "/paymentx"]) expect(workAreaOfPath(path)).toBeNull()
    expect(workAreaOfPath("/payment/12/cash")).toBe("payment")
    expect(workAreaOfPath("/reservations")).toBe("floor")
  })
})

describe("tích quyền làm thay", () => {
  it("đủ quyền trong ca không kèm quyền quản trị, VAT và tài khoản nhận tiền", () => {
    const codes = new Set(COVER_JOBS.flatMap((job) => job.codes))
    for (const code of [
      "user.manage",
      "user.read",
      "venue.settings.manage",
      "venue.configure",
      "report.read",
      "audit.read",
      "accounting.read",
      "ipos.import",
      "spending.read",
      "spending.amount.edit",
      "spending.people.manage",
      "stock.vat.manage",
      "stock.recipe.manage",
    ])
      expect(codes.has(code), code).toBe(false)
  })

  it("việc của chính vai hiện là có sẵn và không sửa được", () => {
    const waiter = coverJobStates(viewsFor("WAITER"), {}).find((state) => state.job.key === "waiter")!
    expect(waiter).toMatchObject({ checked: true, native: true, editable: false })
  })

  it("bật rồi tắt trả bản nháp về rỗng", () => {
    const views = viewsFor("RECEPTIONIST")
    const on = toggleCoverJobs(views, {}, ["cashier"], true)
    expect(on["payment.collect"]).toBe(true)
    expect(toggleCoverJobs(views, on, ["cashier"], false)).toEqual({})
  })

  it("tắt một việc không lấy mất quyền gốc và quyền của việc khác đang bật", () => {
    const views = viewsFor("RECEPTIONIST").map((view) =>
      [...codesOf("waiter"), ...codesOf("cashier")].includes(view.code) ? { ...view, enabled: true } : view,
    )
    const draft = toggleCoverJobs(views, {}, ["cashier"], false)
    expect(draft["payment.collect"]).toBe(false)
    expect(draft).not.toHaveProperty("order.read")
    expect(draft).not.toHaveProperty("visit.end")
    expect(coverJobStates(views, draft).find((state) => state.job.key === "waiter")!.checked).toBe(true)
  })
})
