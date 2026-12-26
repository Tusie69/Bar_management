/**
 * Module Phục vụ 1 — trang chủ `/phucvu`.
 *
 * Nội dung: ngày kinh doanh / ca hiện tại, sơ đồ chung của quán (Khu A, B, C
 * và Quầy Bar), và panel chi tiết bàn khi chạm vào một ô.
 *
 * Mọi hành động đi theo `visitId` của Phiên, không theo `tableId`: chạm vào ô
 * nào của một cụm ghép cũng mở đúng một Phiên chung, nên không thể sinh ra hai
 * đơn cho cùng một đoàn khách.
 */
import { AlertTriangle, ListOrdered, LoaderCircle } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useAction } from "@/hooks/use-action"
import { useNow } from "@/hooks/use-data"
import { useIsMobile } from "@/hooks/use-mobile"
import { fmtBusinessDate, fmtBusinessShift } from "@/lib/time"
import { api } from "@/services"
import { outstandingPreparationCount } from "@/features/preparation/preparation-layout"
import { usePreparationQueue } from "@/features/preparation/preparation-queue-data"
import { useWaiterBusinessShift, useWaiterFloor } from "./use-waiter-floor"
import { useWaiterSession } from "./use-waiter-session"
import { canOrderByDoubleTap, WAITER_QUEUE_ABSOLUTE_PATH, waiterOrderPath, waiterOrdersViewPath } from "./waiter-access"
import { useUi } from "@/state/ui"
import { LayoutMergeControls } from "../floor/layout-merge-controls"
import {
  layoutMembers,
  removedFromEditGroup,
  startLayoutMerge,
  toggleLayoutTable,
  togglePickGroup,
} from "../floor/layout-merge"
import { useOrderOutbox } from "@/features/waiter-menu/order-outbox-store"
import { unsentVisitIds } from "@/features/waiter-menu/order-outbox-text"
import { beginFloorAction } from "../floor/floor-undo-toast"
import { useFloorQuickActions } from "../floor/use-floor-quick-actions"
import { useLayoutSweep } from "../floor/use-layout-sweep"
import { UndoRedoButtons } from "../operations/undo-redo-buttons"
import { initWaiterFloor, waiterActionModel, waiterCapabilities, waiterFloorOps } from "./waiter-floor-actions"
import { WaiterFloor } from "./waiter-floor"
import { waiterCellTones } from "./waiter-phase"
import { waiterGestureRows } from "./waiter-gestures"
import { WaiterStatusLegend } from "./waiter-status-legend"
import { movePickState, type WaiterMovePick } from "./waiter-move-pick"
import { buildWaiterSheetView, WaiterTableSheet } from "./waiter-table-sheet"
import { ShortTables, visitPlaces } from "../bottle-events/short-tables"
import { SocialTableButton } from "../social/social-table-button"
import { buildSocialSheetView, WaiterSocialSheet } from "./waiter-social"
import {
  WAITER_TOOLBAR_ACTION_CLASS,
  WAITER_TOOLBAR_CLASS,
  WAITER_TOOLBAR_TEXT_CLASS,
  WAITER_TOOLBAR_TEXT_ITEM_CLASS,
} from "./waiter-toolbar-layout"

export function WaiterQueueButton({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="outline"
      className="relative min-h-11 shrink-0 px-3"
      aria-label={`Hàng đợi Bar: ${count} phiếu chưa hoàn tất`}
      onClick={onClick}
    >
      <ListOrdered className="size-4" aria-hidden="true" /> Hàng đợi
      {count > 0 ? (
        <span
          className="tnum absolute -top-1 -right-1 grid min-w-5 place-items-center rounded-full bg-primary px-1 text-[11px] leading-5 font-semibold text-primary-foreground"
          aria-hidden="true"
        >
          {count}
        </span>
      ) : null}
    </Button>
  )
}

export function WaiterPage() {
  const session = useWaiterSession()
  const model = useWaiterFloor()
  const shift = useWaiterBusinessShift()
  const clientNow = useNow(30_000)
  const mobile = useIsMobile()
  const navigate = useNavigate()
  const canReadBarQueue = session.can("preparation.bar.read")
  // Chỉ badge poll. Khi mở màn hàng đợi, observer này unmount và màn đó dùng
  // SSE trên cùng query key, nên không có hai vòng tải lại cạnh tranh nhau.
  const barQueue = usePreparationQueue("BAR", canReadBarQueue, true)
  const barQueueCount = outstandingPreparationCount(barQueue.data?.tickets)
  const [selectedTableId, setSelectedTableId] = useState<number | null>(null)
  const [socialOpen, setSocialOpen] = useState(false)
  const [socialVisitId, setSocialVisitId] = useState<number | null>(null)
  const { run, pending } = useAction()
  const [move, setMove] = useState<WaiterMovePick | null>(null)
  const [targets, setTargets] = useState<number[]>([])

  useEffect(() => {
    initWaiterFloor()
    return () => useUi.getState().cancelPick()
  }, [])
  const actions = waiterActionModel(model)
  const capabilities = waiterCapabilities(session.can)
  const quick = useFloorQuickActions(actions, {
    today: model.businessDate,
    closeSheet: () => setSelectedTableId(null),
    fallbackMove: () => {},
    capabilities,
    ops: waiterFloorOps,
  })
  const pick = useUi((s) => s.pick)
  const selection = useUi((s) => s.pickSelection)
  const flashIds = useUi((s) => s.flashTableIds)
  const layout = pick?.intent === "layout"
  const sweep = useLayoutSweep(actions, layout)
  const moving = move && movePickState(actions, move, targets)
  const stale = !!move && !moving && !model.loading && !model.error && !pending
  useEffect(() => {
    if (stale) {
      setMove(null)
      toast.info("Lượt khách vừa thay đổi. Kiểm tra lại sơ đồ.")
    }
  }, [stale])
  // Bắt đầu đổi hay ghép bàn thì đơn đang chờ 5 giây gửi luôn. Thao tác kéo thả đã tự làm việc này.
  const rearranging = layout || move !== null
  useEffect(() => {
    if (rearranging) beginFloorAction()
  }, [rearranging])
  const dragEnabled =
    !move && !layout && (capabilities.canMoveVisit || capabilities.canGroup || capabilities.canCombine)
  // Chạm đúp bàn có khách là vào Gọi món, kể cả vai không được đổi hay ghép bàn (Bartender).
  const orderVisit = (tableId: number) => canOrderByDoubleTap(model.states.get(tableId), session.canCreateOrders)
  const doubleTap = {
    accepts: (tableId: number) => orderVisit(tableId) !== null || (dragEnabled && quick.acceptsDoubleTap(tableId)),
    run: (tableId: number) => {
      const visitId = orderVisit(tableId)
      if (visitId !== null) void navigate(waiterOrderPath(visitId))
      else if (dragEnabled) quick.onDoubleTap(tableId)
    },
  }
  const gestures = waiterGestureRows({
    canOrder: session.canCreateOrders,
    canMove: capabilities.canMoveVisit,
    canGroup: capabilities.canGroup,
    canCombine: capabilities.canCombine,
  })
  const mergeControls = (
    <LayoutMergeControls
      model={actions}
      overlay
      groupPermission="table.group.service"
      allowBooking={false}
      ops={waiterFloorOps}
    />
  )

  // Mốc của máy chủ khi đã có: "đã phục vụ 40 phút" phải giống nhau trên mọi
  // máy, kể cả máy đặt sai giờ.
  const now = model.serverNow ?? clientNow

  // Tông màu sáu trạng thái, dựng một lần cho cả sơ đồ. Tính trong render của
  // từng ô bàn thì mỗi lần chạm vào sơ đồ lại dựng lại cả bảng màu.
  const pendingOrders = useOrderOutbox()
  const cellTones = useMemo(
    () => waiterCellTones(model.states, unsentVisitIds(pendingOrders)),
    [model.states, pendingOrders],
  )

  const state = selectedTableId === null ? undefined : model.states.get(selectedTableId)
  const view = useMemo(() => {
    if (selectedTableId === null) return null
    const table = model.byId.get(selectedTableId)
    const zone = model.zones.find((candidate) => candidate.id === table?.zoneId)
    return buildWaiterSheetView({
      tableId: selectedTableId,
      state,
      byId: model.byId,
      zoneName: zone?.name ?? "—",
      serverNow: now,
      canOrder: session.canCreateOrders,
      canRearrange: session.canRearrange,
    })
  }, [model.byId, model.zones, now, selectedTableId, session.canCreateOrders, session.canRearrange, state])

  const social = model.floor?.social ?? null
  const socialGroup = social?.groups.find((group) => group.visitId === socialVisitId)

  const places = visitPlaces(model.states.values(), actions.label)
  function openVisit(visitId: number) {
    const seated = [...model.states.values()].find((entry) => entry.claim?.visitId === visitId)
    if (seated) setSelectedTableId(seated.tableId)
  }

  function tap(id: number) {
    if (layout) return toggleLayoutTable(actions, id)
    if (!moving) return setSelectedTableId(id)
    if (pending) return
    if (!targets.includes(id) && !moving.canPick(id)) {
      toast.info("Chỉ chọn bàn trống đang phục vụ.")
      return
    }
    const result = togglePickGroup({
      selection: targets,
      tappedId: id,
      members: layoutMembers(actions, id),
      canAdd: moving.canPick,
    })
    setTargets(result.selection)
    if (result.skipped.length) toast.info("Chỉ chọn bàn trống đang phục vụ.")
  }
  async function confirmMove() {
    if (!move || !moving || !targets.length || !targets.every(moving.canPick)) return
    const result = await run((_o, c) =>
      waiterFloorOps.moveVisit({
        visitId: move.visitId,
        version: moving.claim.version,
        currentTableIds: moving.claim.tableIds,
        tableIds: targets,
        ...c,
      }),
    )
    if (result) setMove(null)
  }

  if (model.loading) {
    return (
      <div className="grid gap-3 p-4" role="status" aria-live="polite" aria-label="Đang tải sơ đồ bàn">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-[60dvh]" />
      </div>
    )
  }

  if (model.error) {
    return (
      <section className="mx-auto grid max-w-md gap-3 p-6 text-center">
        <AlertTriangle className="mx-auto size-8 text-amber-500" aria-hidden="true" />
        <h1 className="text-lg font-semibold">Không tải được sơ đồ bàn</h1>
        <p className="text-sm text-muted-foreground">
          Kiểm tra kết nối rồi thử lại. Sơ đồ luôn lấy từ máy chủ, nên không có bản cũ nào để hiện tạm.
        </p>
        <Button type="button" onClick={model.refetch}>
          <LoaderCircle className="size-4" aria-hidden="true" /> Thử lại
        </Button>
      </section>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <h1 className="sr-only">Sơ đồ bàn phục vụ</h1>
      {/*
        Ngày kinh doanh, ca, và chú giải trạng thái gói trong MỘT dòng cao 44px.
        Chú giải dùng biến thể `badge` (nút tròn ⓘ, số đếm nằm trong popover)
        thay vì thẻ đầy đủ: trên điện thoại thẻ đó ăn ~130px chiều cao và cắt
        mất hàng bàn dưới cùng của sơ đồ.
      */}
      <div className={WAITER_TOOLBAR_CLASS}>
        <div className={WAITER_TOOLBAR_TEXT_CLASS}>
          <p className={`${WAITER_TOOLBAR_TEXT_ITEM_CLASS} text-sm font-semibold`}>
            {fmtBusinessDate(model.businessDate, "short")}
          </p>
          <p className={`${WAITER_TOOLBAR_TEXT_ITEM_CLASS} text-xs text-muted-foreground tabular-nums`}>
            Ca {fmtBusinessShift(shift)}
          </p>
        </div>
        {canReadBarQueue ? (
          <WaiterQueueButton count={barQueueCount} onClick={() => navigate(WAITER_QUEUE_ABSOLUTE_PATH)} />
        ) : null}
        <WaiterStatusLegend
          states={model.states}
          gestures={gestures}
          className={`ml-auto ${WAITER_TOOLBAR_ACTION_CLASS}`}
        />
      </div>
      {!move && !layout ? <ShortTables places={places} onOpen={openVisit} /> : null}
      {!move && !layout && (
        <div className="flex shrink-0 items-center justify-between gap-2 px-3">
          {capabilities.canGroup && mergeControls}
          {session.can("operation.undo") && (
            <div className="ml-auto flex gap-1">
              <UndoRedoButtons square />
            </div>
          )}
        </div>
      )}
      <div className="min-h-0 flex-1">
        <WaiterFloor
          tables={model.tables}
          zones={model.zones}
          states={model.states}
          groups={model.groups}
          now={now}
          selectedIds={moving ? targets : layout ? selection : selectedTableId === null ? [] : [selectedTableId]}
          onTableClick={tap}
          followSelection={!layout && !moving}
          tableDrag={
            dragEnabled
              ? {
                  canStart: quick.canStart,
                  onDrop: quick.onDrop,
                  previewDrop: quick.previewDrop,
                  onDropOutside: quick.onDropOutside,
                }
              : undefined
          }
          onTableDoubleTap={move || layout ? undefined : doubleTap.run}
          tableAcceptsDoubleTap={move || layout ? undefined : doubleTap.accepts}
          onTableSweep={sweep}
          flashIds={flashIds}
          removedIds={removedFromEditGroup(model.groups, layout ? pick.editGroupId : undefined, selection)}
          cellTones={cellTones}
          className="h-full"
        />
      </div>

      {social && !move && !layout ? (
        <div className="shrink-0 p-2">
          <SocialTableButton social={social} onOpen={() => setSocialOpen(true)} />
        </div>
      ) : null}
      {social ? (
        <WaiterSocialSheet
          social={social}
          open={socialOpen}
          side={mobile ? "bottom" : "right"}
          onClose={() => setSocialOpen(false)}
          onPick={(visitId) => {
            setSocialOpen(false)
            setSocialVisitId(visitId)
          }}
          onOrder={session.canCreateOrders ? (visitId) => navigate(waiterOrderPath(visitId)) : undefined}
        />
      ) : null}
      {socialGroup ? (
        <WaiterTableSheet
          key={`social:${socialGroup.visitId}`}
          open
          onClose={() => setSocialVisitId(null)}
          side={mobile ? "bottom" : "right"}
          view={buildSocialSheetView(socialGroup, now, session.canCreateOrders)}
          tables={model.tables}
          byId={model.byId}
          canMove={false}
          canCombine={false}
          canSplit={false}
          pending={pending}
          onOrder={() => navigate(waiterOrderPath(socialGroup.visitId))}
          onViewOrders={() => navigate(waiterOrdersViewPath(socialGroup.visitId))}
          onMove={() => {}}
          onMerge={() => {}}
          onSplit={async () => undefined}
        />
      ) : null}
      {layout && mergeControls}
      {moving && (
        <section className="grid shrink-0 gap-1 p-2 text-sm" aria-label="Chọn bàn đích">
          <strong>{targets.map(actions.label).join(" + ")}</strong>
          <p aria-live="polite">{moving.hint}</p>
          <div className="flex gap-2">
            <Button className="h-11" variant="outline" disabled={pending} onClick={() => setMove(null)}>
              Hủy
            </Button>
            <Button
              className="h-11 flex-1"
              disabled={pending || !targets.length || !targets.every(moving.canPick)}
              onClick={confirmMove}
            >
              Đổi bàn
            </Button>
          </div>
        </section>
      )}
      {view ? (
        <WaiterTableSheet
          key={JSON.stringify([view.capability.visitId, view.groupId, view.currentTableIds])}
          open={selectedTableId !== null}
          onClose={() => setSelectedTableId(null)}
          side={mobile ? "bottom" : "right"}
          view={view}
          tables={model.tables}
          byId={model.byId}
          canMove={session.canMove}
          canCombine={session.canCombine}
          canSplit={session.canSplit}
          pending={pending}
          onOrder={() => view.capability.visitId !== null && navigate(waiterOrderPath(view.capability.visitId))}
          onViewOrders={() =>
            view.capability.visitId !== null && navigate(waiterOrdersViewPath(view.capability.visitId))
          }
          onMove={() => {
            if (!state?.claim?.visitId) return
            setSelectedTableId(null)
            setTargets([])
            setMove({
              visitId: state.claim.visitId,
              version: state.claim.version,
              partySize: state.claim.partySize,
              sourceIds: state.claim.tableIds,
            })
          }}
          onMerge={() => {
            if (selectedTableId === null) return
            startLayoutMerge(actions, selectedTableId)
            setSelectedTableId(null)
          }}
          onSplit={async (keepTableIds) => {
            const {
              groupId,
              capability: { visitId },
            } = view
            if (!groupId || !visitId) return
            beginFloorAction()
            const result = await run(() =>
              api.splitGroup({
                groupId,
                keepTableIds,
                expectedTableIds: view.currentTableIds,
                owner: { kind: "VISIT", id: visitId },
              }),
            )
            if (result) setSelectedTableId(null)
            return result
          }}
        />
      ) : null}
    </div>
  )
}

export default WaiterPage
