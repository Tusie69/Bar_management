/**
 * Nút nổi trên sơ đồ Phục vụ, cùng bố cục với Lễ tân: màn hình chỉ còn sơ đồ, nút nằm ở góc trống bên trong
 * viền tường. Quán nào có hàng bàn sát tường trên (`MENU_IN_DOCK`, `RECEPTION_TOOLS_IN_DOCK`) thì ☰ và chuông
 * dồn vào dọc nút bên phải.
 */
import { Combine, ListOrdered, Menu, UserRoundCheck } from "lucide-react"
import type { ComponentProps, CSSProperties, ReactNode } from "react"
import { Button } from "@/components/ui/button"
import type { TableView } from "@/domain/models"
import { MENU_IN_DOCK, RECEPTION_TOOLS_IN_DOCK, RELOAD_IN_DOCK } from "@/domain/venue-layout"
import { planRectScale, planUiScale } from "@/features/floor/phone-plan-fit"
import { PlanCorner, RightPlanColumn, type ReportChrome } from "@/features/floor/plan-chrome"
import { LeaderQueueButton } from "@/features/leader/leader-queue-button"
import { StandaloneReloadButton } from "@/features/mobile/reload-button"
import { UndoRedoButtons } from "@/features/operations/undo-redo-buttons"
import { cn } from "@/lib/utils"
import { WaiterAccountMenu } from "./waiter-account-menu"
import { WaiterNotificationsButton } from "./waiter-notifications"

const GLASS = "border border-border bg-surface-1/90 shadow-sm backdrop-blur-md"
/** Nút trong dọc bên phải: 44px, bằng đúng bề ngang dọc nút của Lễ tân. */
export const WAITER_DOCK_BUTTON = "relative size-11 min-h-11 min-w-11 shrink-0 rounded-xl"
const CORNER_BUTTON = cn("relative size-10 shrink-0 rounded-xl", GLASS)

export function WaiterMenuButton({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button type="button" variant="ghost" size="icon" aria-label="Tài khoản" className={className} {...props}>
      <Menu className="size-5" aria-hidden="true" />
    </Button>
  )
}

export function WaiterQueueButton({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={WAITER_DOCK_BUTTON}
      aria-label={`Hàng đợi Bar: ${count} phiếu chưa hoàn tất`}
      title="Hàng đợi Bar"
      onClick={onClick}
    >
      <ListOrdered className="size-5" aria-hidden="true" />
      {count > 0 ? (
        <span
          className="tnum absolute top-0 right-0 grid min-w-[18px] place-items-center rounded-full bg-primary px-1 text-[11px] leading-[18px] font-semibold text-primary-foreground"
          aria-hidden="true"
        >
          {count}
        </span>
      ) : null}
    </Button>
  )
}

export interface WaiterPlanOverlayProps {
  rect: { left: number; top: number; width: number; height: number }
  tables: readonly TableView[]
  onFootprint: ReportChrome
  /** Ngày kinh doanh ngắn, ví dụ "28/12". */
  day: string
  /** Câu đầy đủ cho trình đọc màn hình và tooltip: ngày + giờ ca. */
  dayLabel: string
  legend: ReactNode
  /** null = không có quyền xem hàng đợi Bar. */
  queue: { count: number; onOpen: () => void } | null
  /** Vắng = không có quyền ghép bàn. */
  onMerge?: () => void
  canUndo: boolean
  /** Vắng = chưa có bàn nào được giao cho người này. */
  myTables?: { active: boolean; onToggle: () => void }
}

export function WaiterPlanOverlay({
  rect,
  tables,
  onFootprint,
  day,
  dayLabel,
  legend,
  queue,
  onMerge,
  canUndo,
  myTables,
}: WaiterPlanOverlayProps) {
  const scale = planUiScale(planRectScale(rect))
  const menu = (className: string) => (
    <WaiterAccountMenu align={MENU_IN_DOCK ? "end" : "start"}>
      <WaiterMenuButton className={className} />
    </WaiterAccountMenu>
  )
  return (
    <div
      className="pointer-events-none absolute"
      style={{ ...rect, "--plan-ui-scale": scale } as CSSProperties}
      data-testid="waiter-plan-overlay"
    >
      {MENU_IN_DOCK ? null : (
        <PlanCorner
          corner="top-left"
          scale={scale}
          onFootprint={onFootprint}
          className="top-1.5 left-1.5 origin-top-left flex-col items-start gap-1.5"
        >
          {menu(CORNER_BUTTON)}
          {RECEPTION_TOOLS_IN_DOCK ? null : <WaiterNotificationsButton align="start" className={CORNER_BUTTON} />}
        </PlanCorner>
      )}
      <RightPlanColumn tables={tables} rect={rect} baseScale={scale} onFootprint={onFootprint}>
        <div className={cn("flex w-11 flex-col items-center rounded-2xl", GLASS, "border-0 ring-1 ring-border")}>
          {MENU_IN_DOCK ? menu(WAITER_DOCK_BUTTON) : null}
          {RECEPTION_TOOLS_IN_DOCK ? <WaiterNotificationsButton className={WAITER_DOCK_BUTTON} /> : null}
          {legend}
          <p
            className="tnum grid h-7 place-items-center text-[11.5px] font-bold tracking-tight"
            aria-label={dayLabel}
            title={dayLabel}
          >
            {day}
          </p>
          <LeaderQueueButton className={WAITER_DOCK_BUTTON} />
          {myTables ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn(WAITER_DOCK_BUTTON, myTables.active && "bg-primary text-primary-foreground")}
              aria-pressed={myTables.active}
              aria-label="Bàn của tôi"
              title="Bàn của tôi"
              onClick={myTables.onToggle}
            >
              <UserRoundCheck className="size-5" aria-hidden="true" />
            </Button>
          ) : null}
          {queue ? <WaiterQueueButton count={queue.count} onClick={queue.onOpen} /> : null}
          {onMerge ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={WAITER_DOCK_BUTTON}
              aria-label="Ghép bàn"
              title="Ghép bàn"
              onClick={onMerge}
            >
              <Combine className="size-5" aria-hidden="true" />
            </Button>
          ) : null}
          {RELOAD_IN_DOCK ? <StandaloneReloadButton dock className="size-11" /> : null}
        </div>
      </RightPlanColumn>
      {canUndo ? (
        <PlanCorner
          corner="bottom-left"
          scale={scale}
          onFootprint={onFootprint}
          className="bottom-1.5 left-1.5 origin-bottom-left gap-1.5 [&>button]:border [&>button]:border-border [&>button]:bg-surface-1/90"
        >
          <UndoRedoButtons square compact />
        </PlanCorner>
      ) : null}
      {RELOAD_IN_DOCK ? null : (
        <PlanCorner
          corner="bottom-right"
          scale={scale}
          onFootprint={onFootprint}
          className="right-1.5 bottom-1.5 origin-bottom-right"
        >
          <StandaloneReloadButton className={GLASS} />
        </PlanCorner>
      )}
    </div>
  )
}
