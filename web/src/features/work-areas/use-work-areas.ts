import { useMemo } from "react"
import { useLocation } from "react-router"
import { roleCan } from "@/domain/access"
import {
  switchableAreas,
  workAreaAccess,
  workAreaOfPath,
  type WorkArea,
  type WorkAreaAccess,
} from "@/domain/work-areas"
import { api } from "@/services"
import { isPaymentAvailable } from "@/services/payment"
import { useSession } from "@/state/session"

/** Khu vực mà phiên hiện tại mở được, theo quyền thật của máy chủ (hoặc ma trận vai ở bản mô phỏng). */
export function useWorkAreas(): WorkAreaAccess {
  const role = useSession((state) => state.user.role)
  const portal = useSession((state) => state.portal)
  const permissions = useSession((state) => state.permissions)
  return useMemo(() => {
    const access = workAreaAccess(role, portal, (permission) =>
      api.mode === "http" ? permissions.includes(permission) : roleCan(role, permission),
    )
    return isPaymentAvailable ? access : { ...access, extra: access.extra.filter((area) => area !== "payment") }
  }, [permissions, portal, role])
}

export function useSwitchableAreas(): WorkArea[] {
  const access = useWorkAreas()
  const { pathname } = useLocation()
  return switchableAreas(access, workAreaOfPath(pathname))
}
