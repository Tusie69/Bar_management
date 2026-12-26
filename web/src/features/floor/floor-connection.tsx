import type { ReactNode } from "react"
import { AlertCircle, RotateCcw, WifiOff } from "lucide-react"
import { EmptyState } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { fmtTime } from "@/lib/time"
import { cn } from "@/lib/utils"
import type { FloorModel } from "./use-floor-model"

type ConnectionModel = Pick<FloorModel, "health" | "error" | "floor" | "refetch">

/** Thay cho sơ đồ khi chưa có trạng thái bàn nào: vẽ sơ đồ lúc này thì mọi bàn hiện "Trống". */
export function FloorPlanState({ model, menu }: { model: ConnectionModel; menu?: ReactNode }) {
  return (
    <div className="relative grid h-full place-items-center p-6">
      {menu ? <div className="absolute top-1.5 left-1.5">{menu}</div> : null}
      {model.health === "loading" ? (
        <div role="status" aria-label="Đang tải sơ đồ bàn" className="grid h-full w-full place-items-center">
          <Skeleton className="aspect-[589/754] h-full max-h-[640px] max-w-full" />
        </div>
      ) : (
        <div role="alert">
          <EmptyState title="Lỗi tải dữ liệu sơ đồ bàn" icon={<AlertCircle className="size-6 text-destructive" />}>
            <p>{model.error instanceof Error ? model.error.message : "Không thể tải sơ đồ bàn"}</p>
            <Button type="button" variant="outline" className="mt-3 min-h-11" onClick={model.refetch}>
              <RotateCcw className="size-4" aria-hidden /> Thử lại
            </Button>
          </EmptyState>
        </div>
      )}
    </div>
  )
}

/** Sơ đồ đang hiện số liệu lần tải thành công gần nhất. */
export function FloorStaleBanner({ model, className }: { model: ConnectionModel; className?: string }) {
  if (model.health !== "stale") return null
  return (
    <div
      role="status"
      data-testid="floor-stale-banner"
      className={cn(
        "flex shrink-0 items-center gap-2 bg-st-late-tint py-0.5 pr-1 pl-3 text-[13px] font-semibold text-st-late-ink",
        className,
      )}
    >
      <WifiOff className="size-4 shrink-0" aria-hidden />
      <span className="tnum min-w-0 flex-1">Mất kết nối · số liệu lúc {fmtTime(model.floor?.at)}</span>
      <button type="button" onClick={model.refetch} className="min-h-11 shrink-0 rounded-lg px-3 underline">
        Thử lại
      </button>
    </div>
  )
}
