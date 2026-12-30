import type { Permission } from "@/domain/access"
import type { PaymentFeatures } from "@/services/payment"

export interface CashierTool {
  key: "bills" | "drawer" | "debts" | "group"
  label: string
  feature: keyof PaymentFeatures
  /** Có một trong các quyền này thì mở được. Máy chủ vẫn kiểm từng thao tác. */
  permissions: readonly Permission[]
}

export const CASHIER_TOOLS: readonly CashierTool[] = [
  { key: "group", label: "Thu chung", feature: "groupCollect", permissions: ["payment.collect"] },
  {
    key: "bills",
    label: "Bill đã thu",
    feature: "voidPaid",
    permissions: ["payment.collect", "payment.void", "report.read"],
  },
  {
    key: "drawer",
    label: "Két tiền mặt",
    feature: "cashDrawer",
    permissions: ["cash_drawer.manage", "report.read"],
  },
  {
    key: "debts",
    label: "Công nợ",
    feature: "credit",
    permissions: ["payment.collect", "debt.limit.manage", "report.read"],
  },
]

/**
 * Các mục người này mở được ở quán này: quán đã bật tính năng và có quyền.
 *
 * Hoàn tiền từng món đi theo "Leader duyệt đơn" chứ không theo "Huỷ bill đã thu", nên quán chỉ bật leader vẫn mở được "Bill
 * đã thu" cho người có quyền hoàn.
 */
export function availableTools(
  features: PaymentFeatures,
  can: (permission: Permission) => boolean,
  leaderOrders = false,
): CashierTool[] {
  return CASHIER_TOOLS.filter(
    (tool) =>
      (features[tool.feature] && tool.permissions.some(can)) ||
      (tool.key === "bills" && leaderOrders && can("payment.void")),
  )
}
