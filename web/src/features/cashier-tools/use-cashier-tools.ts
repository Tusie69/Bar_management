import { roleCan, type Permission } from "@/domain/access"
import { useLeaderOrdersOn } from "@/features/leader/use-leader"
import { usePaymentFeatures } from "@/features/payment/use-payment-features"
import { api } from "@/services"
import { useSession } from "@/state/session"
import { availableTools, type CashierTool } from "./tools"

export function useCashierTools(): CashierTool[] {
  const features = usePaymentFeatures()
  const role = useSession((state) => state.user.role)
  const permissions = useSession((state) => state.permissions)
  const leaderOrders = useLeaderOrdersOn()
  return availableTools(
    features,
    (permission: Permission) => (api.mode === "http" ? permissions.includes(permission) : roleCan(role, permission)),
    leaderOrders,
  )
}
