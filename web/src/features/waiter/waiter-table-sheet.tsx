/**
 * Module Phục vụ 1 — panel chi tiết bàn.
 *
 * Trên điện thoại là bottom sheet, trên màn lớn là drawer bên phải; cùng một
 * nội dung, chỉ khác phía mở ra (`Sheet` của dự án nhận `side`).
 *
 * Panel này KHÔNG có đường nào dẫn tới dữ liệu khách: nó chỉ đọc những trường
 * mà phép chiếu của Phục vụ mang về, và phép chiếu đó không có tên, số điện
 * thoại, nguồn đặt hay ghi chú booking. Không có `hideGuestNames` ở đây vì
 * không có gì để ẩn.
 *
 * Thứ tự hành động theo biên bản: Gọi món → Xem đơn đã gọi → Đổi/Ghép/Tách →
 * thông tin Phiên chỉ đọc. Thứ tự này là thứ tự tay người dùng đã học, nên nó
 * được giữ nguyên trong markup, không sắp lại theo trạng thái.
 */
import {
  ArrowLeftRight,
  Clock3,
  Columns3,
  Info,
  ReceiptText,
  Scissors,
  UsersRound,
  UtensilsCrossed,
} from "lucide-react"
import { useState } from "react"
import { useInRouterContext, useNavigate } from "react-router"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import type { BillRequestView, FloorTableState, TableView } from "@/domain/models"
import { useVisitShortage } from "@/features/bottle-events/bottle-event-api"
import { PendingOrderList } from "@/features/leader/pending-order-card"
import { waitingLabel } from "@/features/leader/pending-order-model"
import { TableAssignee } from "@/features/leader/table-assignee"
import { useVisitPendingOrders } from "@/features/leader/use-leader"
import { useNow } from "@/hooks/use-data"
import { fmtTime } from "@/lib/time"
import { SplitDialog } from "../floor/floor-dialogs"
import { isPaymentAvailable } from "@/services/payment"
import { useSession } from "@/state/session"
import { isBarGuestSession } from "./waiter-invoice-model"
import { useWorkAreas } from "@/features/work-areas/use-work-areas"
import {
  WAITER_PHASE_LABEL,
  waiterPaymentPath,
  waiterServedDuration,
  waiterTableCapability,
  type WaiterTableCapability,
} from "./waiter-access"
import { BillRequestControl, canRequestBill } from "./bill-request-control"
import { WaiterBillSheet } from "./waiter-bill-sheet"
import { useVisitItems, WaiterOrderedItems } from "./waiter-ordered-items"
import {
  PENDING_LEADER_TONE,
  BILL_REQUEST_TONE,
  showsBillRequest,
  WAITER_PHASE_TONE,
  type WaiterPhaseTone,
} from "./waiter-phase"
import { waiterCurrentTables } from "./waiter-rearrange"

export interface WaiterSheetView {
  /** "A1" hoặc "Cụm G01" — tên mà Phục vụ gọi trên sàn. */
  title: string
  /** "A1 + A2" hoặc "Social · Nam": tên chỗ ngồi trong các dòng báo. */
  place: string
  /** Mã các ô bàn thuộc Phiên, luôn hiện riêng từng ô theo quy tắc sơ đồ. */
  tableCodes: string[]
  zoneName: string
  capability: WaiterTableCapability
  guestCount: number | null
  openedAtLabel: string | null
  servedLabel: string | null
  /** Lượt khách thứ mấy của bàn trong ngày kinh doanh này. */
  turnCount: number | null
  /** Bàn đang thuộc cụm ghép nào, để Tách bàn có định danh cụm. */
  groupId: number | null
  visitVersion: number | null
  currentTableIds: number[]
  /** Bàn đã báo tính tiền; `null` khi chưa, hoặc khi báo không còn nghĩa (đã trả). */
  billRequest: BillRequestView | null
  /** Đợt 4: số đơn chờ leader, giờ gửi của đơn cũ nhất, và phục vụ phụ trách bàn. */
  pendingOrderCount: number
  oldestPendingAt: Date | null
  assignee: FloorTableState["assignee"]
}

/**
 * Dựng nội dung panel từ trạng thái đã chiếu. Hàm thuần, nên "bàn ghép mở đúng
 * một Phiên chung" kiểm được bằng một assert.
 */
export function buildWaiterSheetView(input: {
  tableId: number
  state: FloorTableState | undefined
  byId: Map<number, TableView>
  zoneName: string
  serverNow: Date | null
  canOrder: boolean
  canRearrange: boolean
}): WaiterSheetView {
  const { tableId, state, byId, zoneName, serverNow } = input
  const capability = waiterTableCapability(state, {
    canOrder: input.canOrder,
    canRearrange: input.canRearrange,
  })
  const currentTableIds = waiterCurrentTables(state)
  const claim = state?.claim ?? null
  const groupCode = claim?.groupDisplayCode ?? null
  const ownCode = byId.get(tableId)?.code ?? `#${tableId}`
  const startsAt = capability.phase === "serving" || capability.phase === "payment" ? (claim?.startsAt ?? null) : null
  const tableCodes = currentTableIds.map((id) => byId.get(id)?.code ?? `#${id}`)
  return {
    title: groupCode && currentTableIds.length > 1 ? `Cụm ${groupCode}` : ownCode,
    place: tableCodes.join(" + ") || ownCode,
    tableCodes,
    zoneName,
    capability,
    guestCount: claim && capability.phase !== "empty" ? claim.partySize : null,
    openedAtLabel: startsAt ? fmtTime(startsAt) : null,
    servedLabel: startsAt && serverNow ? waiterServedDuration(startsAt, serverNow) : null,
    turnCount: state?.seatedTurnCount ?? null,
    groupId: currentTableIds.length > 1 ? (claim?.groupId ?? null) : null,
    visitVersion: claim?.version ?? null,
    currentTableIds,
    billRequest:
      capability.phase === "serving" && state && showsBillRequest(state) ? (state.billRequest ?? null) : null,
    pendingOrderCount: capability.visitId === null ? 0 : (state?.pendingOrderCount ?? 0),
    oldestPendingAt: state?.oldestPendingAt ?? null,
    assignee: state?.assignee,
  }
}

function ToneChip({ tone }: { tone: WaiterPhaseTone }) {
  return (
    <span
      className="rounded-full border px-2.5 py-1 text-xs font-semibold"
      style={{ borderColor: tone.color, background: tone.tint, color: tone.ink }}
    >
      {tone.label}
    </span>
  )
}

export interface WaiterTableSheetBodyProps {
  view: WaiterSheetView
  tables: TableView[]
  byId: Map<number, TableView>
  canMove: boolean
  canCombine: boolean
  canSplit: boolean
  isBarRole?: boolean
  pending: boolean
  onOrder: () => void
  onViewOrders: () => void
  onMove(): void
  onMerge(): void
  onSplit(keepTableIds: number[]): Promise<unknown>
  /** Vừa báo tính tiền xong. */
  onHandedOff?: () => void
}

/**
 * Thân panel, tách khỏi `Sheet` để test render được ở môi trường Node (dự án
 * chưa có jsdom; xem web/src/features/waiter/waiter-ui.test.ts).
 */
export function WaiterTableSheetBody({
  view,
  tables,
  byId,
  canMove,
  canCombine,
  canSplit,
  isBarRole: isBarRoleProp,
  pending,
  onOrder,
  onViewOrders,
  onMove,
  onMerge,
  onSplit,
  onHandedOff,
}: WaiterTableSheetBodyProps) {
  const [splitOpen, setSplitOpen] = useState(false)
  const { capability } = view
  const tone = capability.visitPhase === null ? null : WAITER_PHASE_TONE[capability.visitPhase]
  const [billOpen, setBillOpen] = useState(false)
  // Bartender được tích thêm việc Phục vụ thì làm như Phục vụ, không bị giới hạn ở khách quầy.
  const coversWaiter = useWorkAreas().extra.includes("waiter")
  const storeIsBarRole = useSession((state) => state.user.role === "BAR") && !coversWaiter
  const isBarRole = isBarRoleProp ?? storeIsBarRole
  const sessionTables = view.currentTableIds.map((id) => byId.get(id)).filter((t): t is TableView => Boolean(t))
  const canOpenSessionBill =
    isPaymentAvailable &&
    capability.visitId !== null &&
    (!isBarRole || isBarGuestSession({ tables: sessionTables.length > 0 ? sessionTables : view.tableCodes }, tables))
  // Cùng khoá query với danh sách món bên dưới, nên đây không phải một request
  // thứ hai — chỉ là cùng một câu trả lời đọc ở hai chỗ.
  const visitItems = useVisitItems(capability.visitId)
  const hasOrders = (visitItems.data?.items.length ?? 0) > 0
  const shortage = useVisitShortage(capability.visitId)
  const waits = view.pendingOrderCount > 0
  const pendingOrders = useVisitPendingOrders(capability.visitId ?? 0, waits)
  const now = useNow(15_000)

  return (
    <div className="grid gap-4" data-waiter-phase={capability.phase}>
      <section className="grid gap-1">
        <div className="flex flex-wrap items-center gap-2">
          {/*
            Khối MÀU, không phải badge xám: trạng thái là thứ đầu tiên Phục vụ
            đọc khi mở bảng này, và nó phải là cùng một màu với ô bàn vừa chạm
            — hai màu khác nhau cho cùng một bàn là hai thông tin phải đối
            chiếu bằng mắt. Bàn đã báo tính tiền thì ô bàn mang màu của báo, nên
            nhãn đó đứng trước.
          */}
          {waits ? (
            <ToneChip tone={{ ...PENDING_LEADER_TONE, label: waitingLabel(view.oldestPendingAt ?? now, now) }} />
          ) : null}
          {view.billRequest ? <ToneChip tone={BILL_REQUEST_TONE} /> : null}
          {tone ? <ToneChip tone={tone} /> : <Badge variant="secondary">{WAITER_PHASE_LABEL[capability.phase]}</Badge>}
        </div>
        {/*
          MỘT dòng thông tin, theo mockup P5. Bản cũ nói cùng những con số này
          hai lần: một lần ở đây và một lần nữa trong bảng "Khu vực / Bàn / Số
          khách / Mở Phiên / Đã phục vụ" ở dưới. Hai chỗ cùng nói một điều là
          hai chỗ phải đọc để tin một điều.
        */}
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          {/*
            Chuỗi ghép trong JS, không nội suy giữa chữ. `{n} khách` làm React
            chèn comment node vào giữa, nên "4 khách" không còn là một đoạn
            text liền — khó đọc với trình đọc màn hình và khó khớp trong test.
          */}
          {view.guestCount === null ? null : (
            <span className="inline-flex items-center gap-1">
              <UsersRound className="size-3.5" aria-hidden />
              {`${view.guestCount} khách`}
            </span>
          )}
          {view.openedAtLabel ? (
            <span className="inline-flex items-center gap-1">
              <Clock3 className="size-3.5" aria-hidden />
              {`Vào ${view.openedAtLabel}${view.servedLabel ? ` · ${view.servedLabel}` : ""}`}
            </span>
          ) : null}
          <span>{view.zoneName}</span>
          {view.tableCodes.length > 1 ? <span>{view.tableCodes.join(" + ")}</span> : null}
        </p>
        {/* Máy chủ chỉ gửi trường này khi quán bật leader duyệt đơn. */}
        {view.assignee === undefined ? null : <TableAssignee tables={sessionTables} assignee={view.assignee} />}
      </section>

      {waits ? <PendingOrderList orders={pendingOrders.data ?? []} now={now} /> : null}

      {capability.notice ? (
        <p className="flex gap-2 rounded-lg border border-border bg-surface-2 p-3 text-sm leading-relaxed" role="note">
          <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>{capability.notice}</span>
        </p>
      ) : null}

      {/* Thứ tự hành động theo biên bản, giữ nguyên trong markup. */}
      <section className="grid gap-2">
        <Button
          type="button"
          className="h-12 w-full justify-center text-base"
          disabled={!capability.canOrder || pending}
          onClick={onOrder}
        >
          <UtensilsCrossed className="size-5" aria-hidden="true" /> Gọi món
        </Button>

        {canRequestBill(view, hasOrders) && capability.visitId !== null ? (
          <BillRequestControl
            visitId={capability.visitId}
            place={view.place}
            request={view.billRequest}
            shortage={shortage}
            disabled={pending}
            onRequested={onHandedOff}
          />
        ) : null}

        {/*
          PV-18: chỉ hiện khi bàn ĐÃ CÓ ĐƠN. Một nút "In bill tạm tính" trên
          bàn chưa gọi gì in ra tờ giấy 0đ — và nó chiếm chỗ của nút duy nhất
          cần bấm lúc đó.
        */}
        {hasOrders ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full justify-center"
            disabled={pending}
            onClick={() => setBillOpen(true)}
          >
            <ReceiptText className="size-4" aria-hidden="true" /> In bill tạm tính
          </Button>
        ) : null}
        {canOpenSessionBill && capability.visitId !== null ? (
          <WaiterPaymentLinkButton visitId={capability.visitId} pending={pending} />
        ) : null}
        {capability.canRearrange && !isBarRole && (
          <div className="flex flex-wrap gap-2">
            {canMove && (
              <Button variant="secondary" className="h-11 flex-1" disabled={pending} onClick={onMove}>
                <ArrowLeftRight />
                Đổi bàn
              </Button>
            )}
            {canCombine && (
              <Button variant="secondary" className="h-11 flex-1" disabled={pending} onClick={onMerge}>
                <Columns3 />
                Ghép bàn
              </Button>
            )}
            {canSplit && view.groupId !== null && view.currentTableIds.length > 1 && (
              <>
                <Button
                  variant="secondary"
                  className="h-11 flex-1"
                  disabled={pending}
                  onClick={() => setSplitOpen(true)}
                >
                  <Scissors />
                  Tách bàn
                </Button>
                <SplitDialog
                  open={splitOpen}
                  onOpenChange={setSplitOpen}
                  tables={view.currentTableIds.map((id, i) => ({ id, label: view.tableCodes[i] }))}
                  onConfirm={onSplit}
                />
              </>
            )}
          </div>
        )}
      </section>

      {/* Món đã gọi + nút "+" (PV-06). Chỉ có Phiên thì mới có đơn để liệt kê. */}
      {capability.visitId === null ? null : (
        <WaiterOrderedItems
          visitId={capability.visitId}
          place={view.place}
          canOrder={capability.canOrder}
          onOpenOrders={onViewOrders}
          onSubmitted={onHandedOff}
        />
      )}

      <WaiterBillSheet visitId={capability.visitId} open={billOpen} onClose={() => setBillOpen(false)} />
    </div>
  )
}

function WaiterPaymentRouterButton({ visitId, pending }: { visitId: number; pending: boolean }) {
  const navigate = useNavigate()
  return (
    <Button
      type="button"
      variant="outline"
      className="h-11 w-full justify-center"
      disabled={pending}
      onClick={() => navigate(waiterPaymentPath(visitId))}
    >
      <ReceiptText className="size-4" aria-hidden="true" /> Xem tạm tính &amp; xuất hóa đơn
    </Button>
  )
}

function WaiterPaymentLinkButton({ visitId, pending }: { visitId: number; pending: boolean }) {
  const inRouter = useInRouterContext()
  if (!inRouter) {
    return (
      <Button type="button" variant="outline" className="h-11 w-full justify-center" disabled={pending}>
        <ReceiptText className="size-4" aria-hidden="true" /> Xem tạm tính &amp; xuất hóa đơn
      </Button>
    )
  }
  return <WaiterPaymentRouterButton visitId={visitId} pending={pending} />
}

export interface WaiterTableSheetProps extends WaiterTableSheetBodyProps {
  open: boolean
  onClose: () => void
  /** Điện thoại: mở từ dưới lên. Màn lớn: drawer bên phải. */
  side: "bottom" | "right"
}

export function WaiterTableSheet({ open, onClose, side, ...body }: WaiterTableSheetProps) {
  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <SheetContent side={side} className={side === "bottom" ? "max-h-[85dvh] overflow-y-auto" : "overflow-y-auto"}>
        <SheetHeader>
          <SheetTitle>{body.view.title}</SheetTitle>
          {/* sr-only: Radix cần mô tả cho hộp thoại, nhưng câu này không còn
              chỗ trên màn — mọi thứ nó nói đã nằm ở dòng thông tin phía dưới. */}
          <SheetDescription className="sr-only">
            Thông tin phục vụ của bàn. Không hiển thị thông tin khách.
          </SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-6">
          <WaiterTableSheetBody onHandedOff={onClose} {...body} />
        </div>
      </SheetContent>
    </Sheet>
  )
}
