/**
 * Đợt 3 — Sổ thu ngân: các việc tiền ngoài lúc thu ở bàn. Thu ngân mở từ màn Thu tiền; Chủ quán và Admin mở ở Trang Quản trị.
 * Mục nào quán chưa bật thì không hiện.
 */
import type { ComponentType } from "react"
import { useNavigate, useParams } from "react-router"
import { Button } from "@/components/ui/button"
import { CashDrawer } from "./cash-drawer"
import { Debts } from "./debts"
import { GroupCollect } from "./group-collect"
import { Notice, Panel } from "./parts"
import { SettledBills } from "./settled-bills"
import type { CashierTool } from "./tools"
import { useCashierTools } from "./use-cashier-tools"

const COMPONENTS: Record<CashierTool["key"], ComponentType> = {
  group: GroupCollect,
  bills: SettledBills,
  drawer: CashDrawer,
  debts: Debts,
}

export function CashierToolsPage({ basePath, backTo }: { basePath: string; backTo?: string }) {
  const navigate = useNavigate()
  const params = useParams()
  const requested = params.tool ?? params["*"]
  const tools = useCashierTools()
  const current = tools.find((tool) => tool.key === requested) ?? tools[0]
  const Tool = current ? COMPONENTS[current.key] : null
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {backTo ? (
          <Button type="button" variant="ghost" className="h-11" onClick={() => navigate(backTo)}>
            Về màn Thu tiền
          </Button>
        ) : null}
        <nav aria-label="Sổ thu ngân" className="flex flex-wrap gap-2">
          {tools.map((tool) => (
            <Button
              key={tool.key}
              type="button"
              className="h-11"
              variant={tool === current ? "default" : "outline"}
              aria-current={tool === current ? "page" : undefined}
              onClick={() => navigate(`${basePath}/${tool.key}`)}
            >
              {tool.label}
            </Button>
          ))}
        </nav>
      </div>
      {Tool ? (
        <Tool />
      ) : (
        <Panel title="Sổ thu ngân">
          <Notice>
            Quán chưa bật tính năng nào, hoặc tài khoản này chưa có quyền. Bật ở Quản trị, trang Cấu hình.
          </Notice>
        </Panel>
      )}
    </div>
  )
}

export default function AdminCashierPage() {
  return <CashierToolsPage basePath="/admin/cashier" />
}
