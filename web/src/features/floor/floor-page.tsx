import { Check, Eye, Radio, Search, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { Stepper } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet"
import { type ZoneCode, zoneOptions } from "@/domain/venue-layout"
import { useAvailability, useBusinessShift, useNow, useWaitlist } from "@/hooks/use-data"
import { useReceptionSearch } from "@/hooks/use-reception-search"
import { useMediaQuery } from "@/hooks/use-media"
import { atBusinessTime, businessDateOf, fmtBusinessDate, MS, shiftHour } from "@/lib/time"
import { cn } from "@/lib/utils"
import { OverlayMotionMount, useAwaitingMotionController, usePresenceController, useStableNodeRef } from "@/lib/motion"
import { useUi } from "@/state/ui"
import { useSession } from "@/state/session"
import { useAction } from "@/hooks/use-action"
import { ZaloBookingExport } from "../reservations/zalo-booking-export"
import WaitlistPage from "../waitlist/waitlist-page"
import { AvailabilityPanel } from "./availability-panel"
import { BookingList, BookingTable, LIST_TABS, useBookingItems, type ListTab } from "./booking-list"
import { INITIAL_BOTTOM_PANEL_STATE, nextBottomPanelState } from "./bottom-panel-snapshot"
import { FloorCanvas, type TableDragHandlers } from "./floor-canvas"
import { SESSION_NUMBERS } from "./floor-visual-rules"
import { LayoutMergeControls } from "./layout-merge-controls"
import { useLayoutSweep } from "./use-layout-sweep"
import {
  independentLayoutEnabled,
  layoutMembers,
  toggleLayoutTable,
  togglePickGroup,
  removedFromEditGroup,
} from "./layout-merge"
import { NoteDialog } from "./note-dialog"
import { OptionalTablesButton } from "./optional-tables-button"
import { StatusLegend } from "./status-legend"
import { ShareholderStarButton } from "./shareholder-star"
import { useShareholderSpotlight } from "./use-shareholder-spotlight"
import { FloorPlanState, FloorStaleBanner } from "./floor-connection"
import { FloorTimeline } from "./floor-timeline"
import { FloorToolbar, TimeField } from "./floor-toolbar"
import { QuickForm } from "./quick-form"
import { useBookingDraft } from "./use-booking-draft"
import { ShiftPanel } from "./shift-panel"
import { startClaimMovePick } from "./claim-move-pick"
import { useFloorQuickActions } from "./use-floor-quick-actions"
import { DropCancelDialog } from "./drop-cancel-dialog"
import { CapacityWarning } from "./capacity-warning"
import { TableDetail } from "./table-detail"
import { useFloorModel } from "./use-floor-model"
import { ReceptionControls } from "./reception-controls"
import { isWaitingForTable } from "./reception-rules"
import { ReceptionSocial } from "../social/social-sheet"

const ZONE_TABS: { value: ZoneCode | "ALL"; label: string }[] = [
  { value: "ALL", label: "Tất cả" },
  ...zoneOptions(undefined, "Bar").map((z) => ({ value: z.code, label: z.label })),
]

function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: string; count?: number }[]
  label: string
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex gap-0.5 rounded-lg border border-border-subtle bg-surface-2 p-0.5"
    >
      {options.map((o) => {
        const on = o.value === value
        return (
          <button
            key={o.value}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(o.value)}
            className={cn(
              "flex min-h-11 items-center gap-1.5 rounded-md px-2.5 text-xs whitespace-nowrap transition-[background-color,color,box-shadow,transform] duration-150 focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none active:scale-[0.98] sm:text-sm xl:h-9 xl:min-h-9",
              on
                ? "bg-surface-1 font-semibold text-foreground shadow-xs"
                : "font-medium text-tx-2 hover:text-foreground",
            )}
          >
            {o.label}
            {o.count !== undefined ? <span className="tnum text-xs text-tx-3">{o.count}</span> : null}
          </button>
        )
      })}
    </div>
  )
}

/** Điều phối (v2): toolbar · booking list | workspace (list / timeline / map) | shift or table panel. */
export function FloorPage() {
  const ui = useUi()
  const now = useNow(1000)
  // TU-38: mốc cắt ca lấy từ cấu hình địa điểm, không mặc định 05:00.
  const shiftCutoff = shiftHour(useBusinessShift().cutoffLocal)
  const receptionist = useSession((state) => state.user.role === "RECEPTIONIST")
  const currentDate = businessDateOf(now, shiftCutoff)
  const selectedDate = receptionist && ui.floorMode !== "live" ? ui.availDate : currentDate
  const model = useFloorModel(receptionist ? selectedDate : undefined, { keepLastKnown: true })
  const planReady = model.health === "ready" || model.health === "stale"
  // 20/12/2026: nút ⭐ Cổ đông — đếm và làm sáng bàn có cổ đông.
  const starSpotlight = useShareholderSpotlight(model.states, model.floor?.groups)
  const search = useReceptionSearch(selectedDate, receptionist)
  const waitlist = useWaitlist(receptionist ? selectedDate : "")
  const [waitOpen, setWaitOpen] = useState(false)
  const [standingOpen, setStandingOpen] = useState(false)
  const [noteTableId, setNoteTableId] = useState<number | null>(null)
  const wide = useMediaQuery("(min-width: 1024px)")
  const xl = useMediaQuery("(min-width: 1280px)")
  const [listOpen, setListOpen] = useState(false)
  const [tab, setTab] = useState<ListTab>("attn")
  // Leaving Điều phối drops the inline draft so the shell sheets do not pop open elsewhere.
  useEffect(
    () => () => {
      const s = useUi.getState()
      if (s.draft) (s.draft.kind === "booking" ? s.closeBooking : s.closeWalkIn)()
    },
    [],
  )
  const availKey = `${ui.availDate}|${ui.availTime}|${ui.floorMode}`
  const [availSelState, setAvailSelState] = useState<{ key: string; ids: number[] }>({ key: "", ids: [] })
  const availSel = availSelState.key === availKey ? availSelState.ids : []
  const setAvailSel = (next: number[] | ((prev: number[]) => number[])) =>
    setAvailSelState((s) => {
      const prev = s.key === availKey ? s.ids : []
      return { key: availKey, ids: typeof next === "function" ? next(prev) : next }
    })

  const live = receptionist || ui.floorMode === "live"
  const today = model.floor?.businessDate ?? businessDateOf(now, shiftCutoff)
  const date = receptionist ? selectedDate : live ? today : ui.availDate
  const draft = ui.draft
  const view = receptionist || ui.pick || draft ? "map" : ui.view
  const feed = useBookingItems(model, date, live, Math.floor(now.getTime() / MS.MIN))

  const availAt = useMemo(() => atBusinessTime(ui.availDate, ui.availTime), [ui.availDate, ui.availTime])
  const availability = useAvailability(live ? null : availAt, ui.availParty, ui.availSession)
  const availMap = useMemo(
    () => new Map((availability.data?.tables ?? []).map((t) => [t.tableId, t])),
    [availability.data],
  )
  const {
    availability: draftAvail,
    availabilityMap: draftAvailMap,
    status: draftAvailStatus,
    pickable: draftBookingPickable,
    onTableClick: onDraftTableClick,
  } = useBookingDraft(model)

  const isPickAssign = ui.pick?.intent === "assign" && !!ui.pick.targetExpectedAt
  const pickAvail = useAvailability(isPickAssign ? ui.pick!.targetExpectedAt! : null, ui.pick?.targetParty ?? 2)
  const pickSnapshot = pickAvail.isPlaceholderData || pickAvail.isError ? undefined : pickAvail.data
  const pickAvailMap = useMemo(() => new Map((pickSnapshot?.tables ?? []).map((t) => [t.tableId, t])), [pickSnapshot])

  const pickable = useMemo(() => {
    if (!ui.pick || ui.pick.intent === "layout") return null
    if (ui.pick.intent === "assign" && ui.pick.targetExpectedAt) {
      const availTables = pickSnapshot?.tables ?? []
      const pickableSet = new Set<number>()
      for (const t of availTables) {
        if (t.status === "available" || t.status === "too_small") {
          pickableSet.add(t.tableId)
        }
      }
      // Allow booking's own retained tables on reassignment
      for (const id of [...(ui.pick.preselected ?? []), ...(ui.pick.allowIds ?? [])]) {
        pickableSet.add(id)
      }
      if (ui.pick.excludeIds) {
        for (const id of ui.pick.excludeIds) {
          pickableSet.delete(id)
        }
      }
      return pickableSet
    }
    const set = new Set([...model.freeIds, ...(ui.pick.allowIds ?? [])])
    ui.pick.excludeIds?.forEach((id) => set.delete(id))
    return set
  }, [ui.pick, model.freeIds, pickSnapshot])

  const selectedIds = draft
    ? draft.tableIds
    : ui.pick
      ? ui.pickSelection
      : !live
        ? availSel
        : ui.selectedTableId
          ? [ui.selectedTableId]
          : []

  /**
   * 13/12/2026: thao tác nhanh trên sơ đồ. Kéo khách/booking sang bàn khác là đổi luôn, kéo bàn trống
   * sang bàn trống là ghép; chạm đúp bàn trống bật Ghép bàn, chạm đúp booking hôm nay là check-in.
   * Mọi thao tác kèm Hoàn tác. Booking giữ từ Bàn chờ vẫn đi luồng Đổi bàn cũ.
   */
  const { run: runDrop } = useAction()
  const quick = useFloorQuickActions(model, {
    today: currentDate,
    fallbackMove: (plan) => startClaimMovePick(plan.claim, model, runDrop, plan.target),
    closeSheet: () => ui.selectTable(null),
  })
  const quickEnabled = live && !ui.pick && !draft
  const tableDrag: TableDragHandlers | undefined = quickEnabled
    ? {
        canStart: quick.canStart,
        onDrop: quick.onDrop,
        previewDrop: quick.previewDrop,
        onDropOutside: quick.onDropOutside,
        // 13/12/2026: vùng kéo-để-huỷ trên khung danh sách khách quầy bar.
        cancelZone: quick.cancelZone,
        onDropCancel: quick.onDropCancel,
      }
    : undefined
  const flashIds = useUi((s) => s.flashTableIds)
  // 13/12/2026: Sửa cụm — bàn của cụm đang bị bỏ chọn sẽ tách ra, vẽ viền đỏ đứt.
  const editGroupId = useUi((s) => (s.pick?.intent === "layout" ? s.pick.editGroupId : undefined))
  const removedFromGroup = useMemo(
    () => removedFromEditGroup(model.floor?.groups, editGroupId, ui.pickSelection),
    [model.floor?.groups, editGroupId, ui.pickSelection],
  )
  const pendingCheckInIds = useUi((s) => s.pendingCheckInTables)

  // 16/12/2026: chế độ Ghép bàn — chạm vào bàn rồi rê để chọn/bỏ nhiều bàn một lượt.
  const onTableSweep = useLayoutSweep(model, ui.pick?.intent === "layout" && !draft)

  const onTableClick = (id: number) => {
    if (draft) return onDraftTableClick(id)
    if (ui.pick?.intent === "layout") return toggleLayoutTable(model, id)
    if (ui.pick) {
      if (pickable && !pickable.has(id) && !ui.pickSelection.includes(id)) {
        return toast.info(`${model.label(id)}: không khả dụng vào giờ đã chọn`)
      }
      const { selection, skipped } = togglePickGroup({
        selection: ui.pickSelection,
        tappedId: id,
        members: layoutMembers(model, id),
        canAdd: (memberId) => !pickable || pickable.has(memberId),
        single: !ui.pick.multi,
      })
      useUi.setState({ pickSelection: selection })
      if (skipped.length) {
        toast.info(
          `Chỉ chọn ${model.label(id)}: ${skipped.map((i) => model.label(i)).join(", ")} trong nhóm không trống`,
        )
      }
      return
    }
    if (!live) {
      const status = availMap.get(id)?.status
      if (status !== "available" && status !== "spare" && status !== "too_small") return
      setAvailSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
      return
    }
    ui.selectTable(ui.selectedTableId === id ? null : id)
  }

  const panel = draft ? (
    <QuickForm
      model={model}
      availability={draftAvailStatus === "ready" ? draftAvail.data : undefined}
      availabilityStatus={draftAvailStatus}
      availabilityError={draftAvail.error}
      onRetryAvailability={() => void draftAvail.refetch()}
      compact={!wide}
    />
  ) : !live ? (
    <AvailabilityPanel
      model={model}
      result={availability.data}
      loading={availability.isFetching}
      selection={availSel}
      setSelection={setAvailSel}
    />
  ) : ui.selectedTableId ? (
    <TableDetail tableId={ui.selectedTableId} model={model} onBack={() => ui.selectTable(null)} />
  ) : (
    <ShiftPanel model={model} />
  )

  // v2: the timeline gets the full width until a row is picked.
  const showRight = wide && (!!draft || view !== "timeline" || !live || !!ui.selectedTableId)
  const bottomOpen = !wide && (!!draft || (live && !!ui.selectedTableId && !ui.pick) || (!live && availSel.length > 0))
  const bottomPresence = usePresenceController({ open: bottomOpen })
  const { awaitingMotion: bottomAwaitingMotion, fallbackShown: bottomFallback } = useAwaitingMotionController(
    bottomPresence.present,
    bottomOpen,
  )
  const [bottomPanelEl, setBottomPanelRef] = useStableNodeRef<HTMLElement>()
  const [bottomOverlayEl, setBottomOverlayRef] = useStableNodeRef<HTMLSpanElement>()
  const [bottomState, setBottomState] = useState(INITIAL_BOTTOM_PANEL_STATE)
  const nextBottom = nextBottomPanelState(bottomState, {
    open: bottomOpen,
    present: bottomPresence.present,
    live,
    draft,
    draftAvailability: draftAvailStatus === "ready" ? draftAvail.data : undefined,
    draftAvailabilityStatus: draftAvailStatus,
    selectedTableId: ui.selectedTableId,
    availSelection: availSel,
  })
  if (nextBottom !== bottomState) {
    setBottomState(nextBottom)
  }
  const bottomSnapshot = nextBottom.snapshot
  const bottomIsDraft = bottomPresence.present && bottomSnapshot?.kind === "draft"
  const bottomPanel =
    bottomSnapshot?.kind === "draft" ? (
      <QuickForm
        key={bottomSnapshot.sessionId}
        draft={bottomSnapshot.draft}
        model={model}
        availability={bottomSnapshot.availability}
        availabilityStatus={bottomSnapshot.availabilityStatus}
        availabilityError={draftAvail.error}
        onRetryAvailability={() => void draftAvail.refetch()}
        compact={!wide}
      />
    ) : bottomSnapshot?.kind === "availability" ? (
      <AvailabilityPanel
        model={model}
        result={availability.data}
        loading={availability.isFetching}
        selection={bottomSnapshot.selection}
        setSelection={setAvailSel}
      />
    ) : bottomSnapshot?.kind === "table" ? (
      <TableDetail tableId={bottomSnapshot.tableId} model={model} onBack={() => ui.selectTable(null)} />
    ) : (
      panel
    )
  const bookingDraft = draft?.kind === "booking" ? draft : null

  const counts = model.counts
  const summary =
    view === "list"
      ? `${feed[tab].length} mục`
      : bookingDraft
        ? `Khả dụng ${bookingDraft.time} · ${fmtBusinessDate(bookingDraft.date, "short")} ${bookingDraft.party ? ` · ${bookingDraft.party} khách` : ""}`
        : isPickAssign
          ? `Phân bàn lúc ${ui.pick?.targetTime} · ${fmtBusinessDate(ui.pick?.targetDate ?? today, "short")} · ${ui.pick?.targetParty ?? 2} khách`
          : live
            ? !planReady
              ? "Chưa có số liệu bàn"
              : `${model.tables.length} vị trí · ${counts.seated ?? 0} đang dùng · ${counts.free ?? 0} trống`
            : `Xem trước ${ui.availTime} · ${ui.availParty} khách`

  const list = <BookingList feed={feed} tab={tab} setTab={setTab} model={model} live={live} />

  return (
    <div className="flex h-full min-h-0 flex-col">
      <DropCancelDialog
        request={quick.cancelRequest}
        onClose={quick.closeCancelRequest}
        label={model.label}
        businessDate={model.floor?.businessDate}
      />
      {!receptionist ? <FloorToolbar onOpenList={xl ? undefined : () => setListOpen(true)} /> : null}
      {receptionist ? (
        <div className="shrink-0 border-b border-border-subtle bg-background px-4 py-2">
          <ZaloBookingExport businessDate={date}>
            {({ copy, loading }) => (
              <ReceptionControls
                businessDate={date}
                search={search}
                onExport={() => void copy()}
                exportLoading={loading}
                photoDisabled={model.health !== "ready"}
                onOpenBooking={ui.openReservation}
                onDateChange={() => ui.selectTable(null)}
              />
            )}
          </ZaloBookingExport>
        </div>
      ) : null}
      {!live && !ui.pick ? (
        <div
          className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border-subtle bg-surface-1 px-4 py-2 text-sm"
          role="status"
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Eye className="size-4 text-muted-foreground" aria-hidden />
            Xem trước · {fmtBusinessDate(ui.availDate, "short")}
          </span>
          <TimeField value={ui.availTime} onChange={(time) => ui.setAvailability({ time })} className="h-9 w-[96px]" />
          <Stepper
            value={ui.availParty}
            onChange={(party) => ui.setAvailability({ party })}
            label="số khách"
            size="sm"
          />
          {/* Chốt 05/12/2026: xem trước theo phiên — bàn đã có phiên 1 vẫn còn phiên 2, 3. */}
          <div role="radiogroup" aria-label="Phiên" className="flex items-center gap-1">
            <span className="text-muted-foreground">Phiên</span>
            {SESSION_NUMBERS.map((sessionNo) => (
              <button
                key={sessionNo}
                type="button"
                role="radio"
                aria-checked={ui.availSession === sessionNo}
                aria-label={`Phiên ${sessionNo}`}
                onClick={() => ui.setAvailability({ sessionNo })}
                className={cn(
                  "tnum size-8 rounded-md border text-sm font-semibold",
                  ui.availSession === sessionNo
                    ? "border-primary bg-primary-tint text-primary-ink"
                    : "border-border bg-surface-1 text-tx-2 hover:border-border-strong",
                )}
              >
                {sessionNo}
              </button>
            ))}
          </div>
          <span className="text-muted-foreground">Chạm bàn trống để chọn vị trí.</span>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto min-h-11 gap-1.5 xl:h-9 xl:min-h-9"
            onClick={() => ui.setFloorMode("live")}
          >
            <Radio className="size-3.5" /> Về Live
          </Button>
        </div>
      ) : null}

      <div className={cn("relative flex min-h-0 flex-1", !wide && bottomIsDraft && "flex-col")}>
        {/* NA-11: the receptionist works from the floor alone, without the Cần xử lý / Sắp đến lists. */}
        {xl && view !== "list" && !receptionist ? (
          <aside
            className="w-1/4 max-w-[336px] min-w-[288px] shrink-0 border-r border-border-subtle bg-surface-1"
            aria-label="Danh sách booking"
          >
            {list}
          </aside>
        ) : null}

        <section
          className="flex min-w-0 flex-1 flex-col gap-2 p-3 sm:px-4 sm:pt-2.5 sm:pb-3"
          aria-label="Không gian làm việc"
        >
          {/* The receptionist always works on the whole floor, so only draft context needs this row. */}
          {!receptionist || bookingDraft || isPickAssign ? (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <div className="flex shrink-0 items-center gap-2">
                {view === "list" ? (
                  <Segmented
                    label="Lọc booking"
                    value={tab}
                    onChange={setTab}
                    options={LIST_TABS.map((t) => ({ value: t.id, label: t.label, count: feed[t.id].length }))}
                  />
                ) : receptionist ? null : (
                  <Segmented label="Lọc khu" value={ui.zone} onChange={ui.setZone} options={ZONE_TABS} />
                )}
                {!receptionist && live && view === "map" && !ui.pick && !draft ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="min-h-11 shrink-0 gap-1 px-2.5 text-xs xl:h-9 xl:min-h-9"
                    onClick={() => ui.setFloorMode("availability")}
                  >
                    <Search className="size-3.5" /> Xem khả dụng
                  </Button>
                ) : null}
              </div>
              <span className="tnum text-xs whitespace-nowrap text-tx-2 sm:ml-auto">{summary}</span>
            </div>
          ) : null}

          {view === "map" ? <FloorStaleBanner model={model} className="rounded-xl" /> : null}
          {view === "map" && planReady && !ui.pick && !draft ? (
            <div className="flex shrink-0 items-center gap-2">
              <StatusLegend tables={model.tables} states={model.states} className="min-w-0 flex-1" />
              <OptionalTablesButton />
            </div>
          ) : null}

          {view === "map" ? (
            <>
              <LayoutMergeControls model={model} />
              <PickBanner model={model} />{" "}
            </>
          ) : null}

          {view === "map" ? (
            <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl border border-border-subtle bg-surface-1">
              {!planReady || !model.catalog ? (
                <FloorPlanState model={model} />
              ) : (
                <FloorCanvas
                  exportId="desktop-floor-plan"
                  tables={model.tables}
                  zones={model.catalog.zones}
                  mode={
                    bookingDraft
                      ? "availability"
                      : isPickAssign
                        ? "availability"
                        : draft || receptionist
                          ? "live"
                          : ui.floorMode
                  }
                  states={model.states}
                  goldIds={bookingDraft || isPickAssign || ui.pick || draft ? undefined : starSpotlight.goldIds}
                  availability={bookingDraft ? draftAvailMap : isPickAssign ? pickAvailMap : availMap}
                  groups={
                    independentLayoutEnabled || (live && !bookingDraft && !isPickAssign) ? model.floor?.groups : []
                  }
                  selectedIds={selectedIds}
                  searchHighlightedIds={!ui.pick && !draft ? search.tableIds : []}
                  moveFromIds={ui.pick?.intent === "move" ? ui.pick.excludeIds : undefined}
                  pickable={bookingDraft ? draftBookingPickable : draft ? null : pickable}
                  zoneFocus={receptionist ? "ALL" : ui.zone}
                  now={now}
                  onTableClick={onTableClick}
                  onBlockedTableClick={draft ? onDraftTableClick : undefined}
                  tableDrag={tableDrag}
                  onTableDoubleTap={quickEnabled ? quick.onDoubleTap : undefined}
                  tableAcceptsDoubleTap={quick.acceptsDoubleTap}
                  flashIds={flashIds}
                  pendingIds={pendingCheckInIds}
                  removedIds={removedFromGroup}
                  onTableSweep={onTableSweep}
                  onOpenNote={live && !ui.pick && !draft ? setNoteTableId : undefined}
                  onBackgroundClick={() => !ui.pick && !draft && live && ui.selectTable(null)}
                  ariaLabel={
                    bookingDraft
                      ? `Sơ đồ khả dụng lúc ${bookingDraft.time} để chọn bàn`
                      : isPickAssign
                        ? `Sơ đồ khả dụng lúc ${ui.pick?.targetTime ?? ""} ngày ${fmtBusinessDate(ui.pick?.targetDate ?? today, "short")} để phân bàn`
                        : live
                          ? "Sơ đồ bàn, trạng thái hiện tại"
                          : `Sơ đồ khả dụng lúc ${ui.availTime}`
                  }
                  waitingCount={
                    !draft && !ui.pick
                      ? waitlist.isPlaceholderData
                        ? 0
                        : (waitlist.data ?? []).filter(isWaitingForTable).length
                      : undefined
                  }
                  standing={
                    live && model.floor?.social
                      ? {
                          social: model.floor.social,
                          onOpen: !ui.pick && !draft ? () => setStandingOpen(true) : undefined,
                        }
                      : null
                  }
                  onOpenWaitlist={!draft && !ui.pick ? () => setWaitOpen(true) : undefined}
                />
              )}
              {planReady && !draft && !ui.pick ? (
                <ShareholderStarButton
                  spotlight={starSpotlight}
                  size="floating"
                  className="absolute top-2 right-2 z-10"
                />
              ) : null}
            </div>
          ) : null}
          <NoteDialog
            tableId={noteTableId}
            states={model.states}
            label={model.label}
            onClose={() => setNoteTableId(null)}
          />
          {view === "map" && live && !ui.pick && !draft && model.floor?.social ? (
            <ReceptionSocial
              social={model.floor.social}
              businessDate={model.floor.businessDate}
              startPick={(pick) => ui.startPick({ ...pick, intent: "seat-waitlist" })}
              open={standingOpen}
              onOpenChange={setStandingOpen}
            />
          ) : null}
          {view === "map" ? null : view === "timeline" ? (
            <FloorTimeline model={model} date={date} now={now} zone={ui.zone} live={live} />
          ) : (
            <BookingTable feed={feed} tab={tab} model={model} live={live} />
          )}
        </section>

        {showRight ? (
          <aside
            className="w-[26%] max-w-[372px] min-w-[340px] shrink-0 border-l border-border-subtle bg-surface-1"
            aria-label="Bảng điều phối"
          >
            {panel}
          </aside>
        ) : null}

        {bottomPresence.present ? (
          <>
            <span ref={setBottomOverlayRef} className="pointer-events-none sr-only" aria-hidden />
            <section
              ref={setBottomPanelRef}
              className={cn(
                "z-20 flex flex-col overflow-hidden border-t border-border bg-popover shadow-float",
                bottomIsDraft
                  ? "relative max-h-[60%] shrink-0 rounded-t-2xl"
                  : "absolute inset-x-0 bottom-0 max-h-[62%] rounded-t-2xl",
                !bottomOpen && "pointer-events-none",
                bottomAwaitingMotion && "opacity-0",
              )}
              aria-label="Chi tiết"
            >
              <div className="flex justify-center pt-2" aria-hidden>
                <span className="h-1 w-10 rounded-full bg-border-strong" />
              </div>
              {!live && !bottomIsDraft ? (
                <Button
                  variant="ghost"
                  size="icon"
                  className="absolute top-1.5 right-2 z-10"
                  aria-label="Đóng chi tiết"
                  onClick={() => setAvailSel([])}
                >
                  <X />
                </Button>
              ) : null}
              <div className="flex min-h-0 flex-1 flex-col">{bottomPanel}</div>
            </section>
            {bottomPanelEl && bottomOverlayEl ? (
              <OverlayMotionMount
                kind="sheet"
                side="bottom"
                open={bottomOpen}
                skipInitialEnter={bottomFallback}
                overlay={bottomOverlayEl}
                content={bottomPanelEl}
                onExitComplete={bottomPresence.markExited}
              />
            ) : null}
          </>
        ) : null}
      </div>

      <>
        <Sheet open={waitOpen} onOpenChange={setWaitOpen}>
          <SheetContent className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-[920px]">
            <SheetTitle className="sr-only">Bàn chờ ảo</SheetTitle>
            <SheetDescription className="sr-only">Ngày kinh doanh {fmtBusinessDate(date)}</SheetDescription>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <WaitlistPage businessDate={date} onLeaveToFloor={() => setWaitOpen(false)} />
            </div>
          </SheetContent>
        </Sheet>
      </>

      {!receptionist && !xl ? (
        <Sheet open={listOpen} onOpenChange={setListOpen}>
          <SheetContent side="left" className="w-[min(92vw,360px)] gap-0 p-0">
            <SheetTitle className="sr-only">Danh sách booking</SheetTitle>
            <SheetDescription className="sr-only">Cần xử lý, sắp đến, tất cả booking trong ca</SheetDescription>
            <div
              className="h-full"
              onClickCapture={(e) => {
                const t = e.target as HTMLElement
                const isBookingCard = !!t.closest("[data-booking-card]")
                const isAction =
                  !!t.closest("button, a, input, select, textarea, [role=menuitem]") &&
                  !t.closest("[data-booking-select]")
                if (isBookingCard && !isAction) {
                  setTimeout(() => setListOpen(false), 0)
                } else if (t.closest("[role=button]") && !t.closest("button")) {
                  setTimeout(() => setListOpen(false), 0)
                }
              }}
            >
              {list}
            </div>
          </SheetContent>
        </Sheet>
      ) : null}
    </div>
  )
}

function PickBanner({ model }: { model: ReturnType<typeof useFloorModel> }) {
  const pick = useUi((s) => s.pick)
  const selection = useUi((s) => s.pickSelection)
  const cancel = useUi((s) => s.cancelPick)
  const [busy, setBusy] = useState(false)
  if (!pick || pick.intent === "layout") return null
  const totalCapacity = selection.reduce((sum, id) => sum + (model.byId.get(id)?.capacity ?? 0), 0)
  const isAssign = pick.intent === "assign" && !!pick.targetDate
  return (
    <div
      className="z-10 w-full shrink-0 rounded-xl border border-border bg-popover p-3.5 shadow-sm"
      role="dialog"
      aria-label={pick.title}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{pick.title}</p>
          <p className="text-sm text-muted-foreground">{pick.hint}</p>
          {isAssign ? (
            <p className="mt-0.5 text-xs font-medium text-primary-ink">
              Lịch đặt: {pick.targetTime} · {fmtBusinessDate(pick.targetDate!, "short")} ({pick.targetParty} khách)
            </p>
          ) : null}
          <p className="mt-1 text-sm" aria-live="polite">
            {selection.length ? (
              <>
                <span className="font-medium">{selection.map((id) => model.label(id)).join(" + ")}</span>
                <span className="font-normal text-muted-foreground"> · tổng sức chứa {totalCapacity} chỗ</span>
              </>
            ) : (
              <span className="text-subtle">Chưa chọn bàn</span>
            )}
          </p>
          <CapacityWarning tableIds={selection} byId={model.byId} party={pick.targetParty} className="mt-2" />
        </div>
        <div className="flex shrink-0 gap-2">
          <Button variant="ghost" size="icon" aria-label="Hủy chọn bàn" onClick={cancel}>
            <X />
          </Button>
          <Button
            disabled={!selection.length || busy}
            onClick={async () => {
              setBusy(true)
              try {
                const done = await pick.onConfirm(selection)
                if (done) cancel()
              } finally {
                setBusy(false)
              }
            }}
          >
            <Check /> {pick.confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  )
}
