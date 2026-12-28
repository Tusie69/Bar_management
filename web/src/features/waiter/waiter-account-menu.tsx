/** Menu tài khoản của khu Phục vụ: nút ☰ trên sơ đồ, nút người trên thanh trên của các màn còn lại. */
import { LogOut } from "lucide-react"
import type { ReactNode } from "react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { WorkAreaMenuItems } from "@/features/work-areas/work-area-menu"
import { api } from "@/services"
import { useSession } from "@/state/session"
import { waiterRoleLabel } from "./waiter-access"
import { useWaiterCatalogQuery } from "./use-waiter-floor"
import { useWaiterSession } from "./use-waiter-session"

export function WaiterAccountMenu({ align = "end", children }: { align?: "start" | "end"; children: ReactNode }) {
  const venueName = useWaiterCatalogQuery().data?.venue.name.trim()
  const { displayName } = useWaiterSession()
  const role = useSession((state) => state.user.role)
  const logout = useSession((state) => state.logout)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-56">
        <DropdownMenuLabel className="grid">
          <span className="truncate">{displayName}</span>
          <span className="truncate text-xs font-normal text-muted-foreground">
            {[waiterRoleLabel(role), venueName].filter(Boolean).join(" · ")}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <WorkAreaMenuItems />
        <DropdownMenuItem className="h-11" disabled={api.mode !== "http"} onSelect={() => void logout()}>
          <LogOut className="size-4" aria-hidden="true" /> Đăng xuất
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
