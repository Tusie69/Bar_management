import type { CSSProperties } from "react"
import { AlertTriangle, Menu, MessageSquareText, Search, X } from "lucide-react"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react"
import { toast } from "sonner"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { ConfirmAction } from "@/components/dialogs"
import { ClaimEntryActions, UnlinkedBadge } from "@/components/entry-actions"
import { PURGE_ENTRY_TEXT } from "@/domain/entry-purge"
import { guestCountText } from "@/domain/guest-mix"
import type { ReservationView, SessionNo, TableLiveState, TableSessionView, TableView } from "@/domain/models"
import { sessionDotAction } from "./session-dots"
import { BAR_GUEST_LIST_BOUNDS, MENU_IN_DOCK, RECEPTION_TOOLS_IN_DOCK, RELOAD_IN_DOCK, tableLabel, type ZoneCode, zoneOptions } from "@/domain/venue-layout"
import { PLAN_UI_MIN_FIT_SCALE, planRectScale, planUiScale, rightColumnRoomPx } from "@/features/floor/phone-plan-fit"
import { useAvailability } from "@/hooks/use-data"
import {
  OverlayMotionMount,
  prewarmMotionController,
  useAwaitingMotionController,
  usePresenceController,
  useStableNodeRef,
} from "@/lib/motion"
import { fmtBusinessDate, fmtTime, type BusinessDate } from "@/lib/time"
import { cn } from "@/lib/utils"
import { useUi } from "@/state/ui"
import { useReceptionSearch } from "@/hooks/use-reception-search"
import { FloorCanvas, type TableDragHandlers } from "../floor/floor-canvas"
import { FloorPlanState, FloorStaleBanner } from "../floor/floor-connection"
import { useFloorQuickActions } from "../floor/use-floor-quick-actions"
import { DropCancelDialog } from "../floor/drop-cancel-dialog"
import { SpareButton } from "../floor/spare-button"
import { LayoutActions, LayoutMergeControls } from "../floor/layout-merge-controls"
import {
  clusterMembersForDisplay,
  groupForClaim,
  independentLayoutEnabled,
  layoutMembers,
  toggleLayoutTable,
  togglePickGroup,
  removedFromEditGroup,
} from "../floor/layout-merge"
import { GuestCountCard, GuestCountStepButton } from "../floor/guest-count-card"
import { useLayoutSweep } from "../floor/use-layout-sweep"
import { useGuestCountStep } from "../floor/use-guest-count-step"
import { StatusLegend } from "../floor/status-legend"
import { claimCallTarget } from "@/domain/call-target"
import { CallCustomerControl } from "../bookings/call-customer"
import { CallHistory } from "../bookings/call-history"
import {
  groupCode,
  groupDisplayName,
  type PlanChromeCorner,
  type PlanChromeReserves,
  sessionCheckInBlock,
  visibleSessionNumbers,
} from "../floor/floor-visual-rules"
import { STATE_META } from "@/components/status-meta"
import { formatServiceReason, TABLE_ACTIVE_REASONS } from "../floor/table-service-reasons"
import { ReceptionDatePicker, ReceptionSearchField, ReceptionSearchResults } from "../floor/reception-controls"
import { ZaloBookingExport } from "../reservations/zalo-booking-export"
import { FloorPhotoButton } from "../floor/floor-photo-button"
import { QuickForm } from "../floor/quick-form"
import { ShareholderStarButton } from "../floor/shareholder-star"
import { useShareholderSpotlight } from "../floor/use-shareholder-spotlight"
import { ReferrerBadges } from "@/components/referrer-picker"
import { claimHasShareholder } from "@/domain/referrers"
import { CapacityWarning } from "../floor/capacity-warning"
import { isFreedBySplit, isWaitingForTable, selectedTablesCapacity } from "../floor/reception-rules"
import { useBookingDraft } from "../floor/use-booking-draft"
import { useMobileActions } from "./actions"
import { StandaloneReloadButton } from "./reload-button"
import { useM, type TablePick } from "./context"
import { menuButtonLabel } from "./menu-alerts"
import { codesOf, duration, type Tone, toneStyle } from "./model"
import { useRestoreTriggerFocus } from "./overlay-focus"
import { ToastSlot } from "./overlays"
import { ReceptionSocial } from "../social/social-sheet"
import { usePlanHeightLock } from "./plan-height-lock"
import { useQuickFormEscape, useQuickFormPresence } from "./quick-form-presence"
import { MenuUnreadDot, PlainHeader, UndoRedoButtons } from "./ui"

const ZONE_TABS: [ZoneCode | "ALL", string][] = [
  ["ALL", "Tất cả"],
  ...zoneOptions(undefined, "Bar").map((z): [ZoneCode, string] => [z.code, z.label]),
]

function isQuickFormDirty(container: HTMLElement | null): boolean {
  if (!container) return false
  const name = container.querySelector<HTMLInputElement>("#qf-name")?.value.trim() ?? ""
  const phone = container.querySelector<HTMLInputElement>("#qf-phone")?.value.trim() ?? ""
  const note = container.querySelector<HTMLTextAreaElement>("#qf-note")?.value.trim() ?? ""
  const honorific = container.querySelector(
    '[role="group"][aria-label="Danh xưng"] [role="radio"][aria-checked="true"]',
  )
  return Boolean(name || phone || note || honorific)
}

export function MapScreen({
  selected,
  onSelect,
  onSelectSession,
  pick,
  pickSel,
  onPickSelectionChange,
  onPickCancel,
  onPickConfirm,
  pickBusy,
  keyboardSafeHeight = null,
}: {
  selected: number | null
  onSelect: (id: number | null) => void
  /** 14/12/2026: chạm góc gấp phiên khác trên ô bàn → mở cửa sổ bàn ở phiên đó. */
  onSelectSession?: (id: number, sessionNo: SessionNo) => void
  pick: TablePick | null
  pickSel: number[]
  /** 12/12/2026: chạm một bàn chọn cả nhóm (togglePickGroup), nên trả cả danh sách đã chọn mới. */
  onPickSelectionChange: (selection: number[]) => void
  onPickCancel: () => void
  onPickConfirm: () => void
  pickBusy: boolean
  keyboardSafeHeight?: number | null
}) {
  const m = useM()
  const actions = useMobileActions()
  const receptionist = m.role === "RECEPTIONIST"
  const search = useReceptionSearch(m.businessDate, receptionist)
  /**
   * a Luân 05/12/2026: ô "Tìm 3 số cuối" không còn thanh trên để nằm, nên dọn sang nút kính lúp nổi
   * ở góc trên phải sơ đồ; bấm mới mở ô nhập. Sơ đồ vẫn trọn màn hình khi không tìm kiếm.
   */
  const [searchOpen, setSearchOpen] = useState(false)
  const [standingOpen, setStandingOpen] = useState(false)
  const zone = useUi((s) => (receptionist ? "ALL" : s.zone))
  const setZone = useUi((s) => s.setZone)
  const d = useBookingDraft(m.model)
  const quickForm = useQuickFormPresence()
  const draft = quickForm.activeDraft
  const layoutPick = useUi((s) => s.pick?.intent === "layout")
  const layoutIds = useUi((s) => s.pickSelection)
  const waitingCount = (m.waitlist ?? []).filter(isWaitingForTable).length
  const canExport = m.can("customer.view_masked")
  // The plan owns the screen: its own controls float on it instead of stacking above it.
  const planChrome = receptionist && !pick && !draft
  const planReady = m.model.health === "ready" || m.model.health === "stale"
  // Ảnh gửi nhóm Zalo không mang theo dải cảnh báo, nên chỉ chụp khi số liệu đang mới.
  const canPhoto = canExport && m.model.health === "ready"

  const closeSearch = useCallback(() => {
    setSearchOpen(false)
    search.setValue("")
  }, [search])
  // Mở form đặt bàn / chọn bàn thì sơ đồ không còn là của riêng lễ tân: ô tìm và các ô bàn được
  // đánh dấu cùng tắt theo, nên quay lại sơ đồ không thấy kết quả tìm cũ còn sáng mà không có ô nhập.
  const searchPanelOpen = planChrome && searchOpen
  const planAreaRef = useRef<HTMLDivElement>(null)
  const lockedPlanHeight = usePlanHeightLock(planAreaRef, searchPanelOpen, planChrome)

  // 18/12/2026: tìm thấy khách thì bàn của khách nhấp nháy như lúc vừa đặt bàn.
  const searchPanelRef = useRef<HTMLDivElement>(null)
  const foundTables = searchPanelOpen ? search.tableIds.join(",") : ""
  const flashFound = useCallback(() => {
    if (foundTables) useUi.getState().flashTables(foundTables.split(",").map(Number))
  }, [foundTables])
  useEffect(() => {
    if (!foundTables) return
    flashFound()
    // Đủ 3 số là gõ xong: đóng bàn phím để nó không che bàn đang nhấp nháy. Tìm theo tên thì còn gõ tiếp,
    // Lễ tân bấm Enter mới đóng.
    if (search.mode === "last3") searchPanelRef.current?.querySelector("input")?.blur()
  }, [flashFound, foundTables, search.mode])

  // While the booking form is open the map only gets the upper half, so fitting
  // the whole venue into it leaves the tables too small to aim at. Focus the
  // zone the chosen table sits in instead: that zone fills the strip, and the
  // canvas dims every other zone, which is what "mờ các khu khác" means.
  const draftZone = useMemo<ZoneCode | null>(() => {
    const first = draft?.tableIds?.[0]
    if (first === undefined) return null
    return (m.model.byId.get(first)?.zoneCode as ZoneCode | undefined) ?? null
  }, [draft, m.model])

  const isAssignPick = !!pick?.targetExpectedAt
  const pickAvail = useAvailability(isAssignPick ? pick.targetExpectedAt! : null, pick?.targetParty ?? 2)
  const pickSnapshot = pickAvail.isPlaceholderData || pickAvail.isError ? undefined : pickAvail.data
  const pickAvailMap = useMemo(() => new Map((pickSnapshot?.tables ?? []).map((t) => [t.tableId, t])), [pickSnapshot])

  const pickable = useMemo(() => {
    if (!pick) return null
    if (isAssignPick) {
      const availTables = pickSnapshot?.tables ?? []
      const ids = new Set<number>()
      for (const t of availTables) {
        if (t.status === "available" || t.status === "too_small") {
          ids.add(t.tableId)
        }
      }
      for (const id of pick.preselected ?? []) ids.add(id)
      for (const id of pick.allowIds ?? []) ids.add(id)
      for (const id of pick.exclude ?? []) ids.delete(id)
      return ids
    }
    const ids = new Set(pick.only ?? [...m.model.freeIds, ...(pick.preselected ?? []), ...(pick.allowIds ?? [])])
    for (const id of pick.exclude ?? []) ids.delete(id)
    return ids
  }, [pick, isAssignPick, pickSnapshot, m.model.freeIds])

  /**
   * 13/12/2026: thao tác nhanh trên sơ đồ (dùng chung với màn Sơ đồ bàn). Kéo là đổi/ghép luôn, chạm đúp
   * bàn trống bật Ghép bàn, chạm đúp booking hôm nay là check-in; kèm Hoàn tác. Booking giữ từ Bàn chờ
   * vẫn đi luồng Đổi bàn cũ.
   */
  const dragEnabled = !pick && !draft && !layoutPick
  // Một bộ đếm + − chung cho thẻ Đếm khách và hai nút ở cột phải, để số trên thẻ cộng ngay khi bấm.
  const guestStep = useGuestCountStep(m.businessDate)
  // 20/12/2026: nút ⭐ Cổ đông — đếm và làm sáng bàn có cổ đông.
  const starSpotlight = useShareholderSpotlight(m.model.states, m.model.floor?.groups)
  // Kích thước các cụm nút nổi ở góc sơ đồ, để mã cụm bàn (G02…) không nằm dưới nút.
  const [chromeReserves, setChromeReserves] = useState<PlanChromeReserves>({})
  const reportChrome = useCallback((corner: PlanChromeCorner, size: { width: number; height: number }) => {
    setChromeReserves((prev) => {
      const old = prev[corner]
      const same = old && Math.abs(old.width - size.width) < 2 && Math.abs(old.height - size.height) < 2
      return same ? prev : { ...prev, [corner]: size }
    })
  }, [])
  const quick = useFloorQuickActions(m.model, {
    today: m.today,
    fallbackMove: (plan) => {
      const reservation = (m.reservations ?? []).find((r) => r.id === plan.claim.reservationId)
      if (!reservation) {
        toast.info("Bàn này giữ từ Bàn chờ: đổi bàn trong chi tiết bàn.")
        return
      }
      if (!actions.assign(reservation, plan.target)) toast.info("Chưa đổi được bàn của đặt bàn này lúc này.")
    },
    closeSheet: () => onSelect(null),
  })
  const tableDrag: TableDragHandlers | undefined = dragEnabled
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
    () => removedFromEditGroup(m.model.floor?.groups, editGroupId, layoutIds),
    [m.model.floor?.groups, editGroupId, layoutIds],
  )
  const pendingCheckInIds = useUi((s) => s.pendingCheckInTables)
  // 16/12/2026: chế độ Ghép bàn — chạm vào bàn rồi rê để chọn/bỏ nhiều bàn một lượt.
  const onTableSweep = useLayoutSweep(m.model, layoutPick)

  const onPickTap = (id: number) => {
    if (!pick) return
    const { selection, skipped } = togglePickGroup({
      selection: pickSel,
      tappedId: id,
      members: layoutMembers(m.model, id),
      canAdd: (memberId) => !pickable || pickable.has(memberId),
      single: !pick.multi,
    })
    onPickSelectionChange(selection)
    if (skipped.length) {
      toast.info(
        `Chỉ chọn ${m.model.label(id)}: ${skipped.map((i) => m.model.label(i)).join(", ")} trong nhóm không trống`,
      )
    }
  }

  const [draftOverlayEl, draftOverlayRef] = useStableNodeRef<HTMLDivElement>()
  const [draftContentEl, draftContentRef] = useStableNodeRef<HTMLElement>()
  const { awaitingMotion: draftAwaiting, fallbackShown: draftFallback } = useAwaitingMotionController(
    quickForm.present,
    quickForm.isOpen,
  )
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [lastSessionKey, setLastSessionKey] = useState(quickForm.sessionKey)
  if (quickForm.sessionKey !== lastSessionKey) {
    setLastSessionKey(quickForm.sessionKey)
    if (confirmLeave) setConfirmLeave(false)
  }
  if (!quickForm.isOpen && confirmLeave) {
    setConfirmLeave(false)
  }

  const quickFormFocus = useRestoreTriggerFocus(quickForm.isOpen, { modal: false })
  const leaveFocus = useRestoreTriggerFocus(confirmLeave, { suppressRestore: !quickForm.isOpen })
  const floorPointerRef = useRef<{ id: number; x: number; y: number; dragged: boolean } | null>(null)
  const wasQuickFormPresentRef = useRef(false)
  const quickFormPresentRef = useRef(quickForm.present)
  useLayoutEffect(() => {
    quickFormPresentRef.current = quickForm.present
  }, [quickForm.present])

  const closeQuickFormNow = useCallback(() => {
    const kind = useUi.getState().draft?.kind
    if (kind === "walkin") useUi.getState().closeWalkIn()
    else if (kind === "booking") useUi.getState().closeBooking()
  }, [])

  const requestQuickFormClose = useCallback(() => {
    if (!quickForm.isOpen || confirmLeave) return
    if (isQuickFormDirty(draftContentEl)) {
      setConfirmLeave(true)
    } else {
      closeQuickFormNow()
    }
  }, [closeQuickFormNow, confirmLeave, draftContentEl, quickForm.isOpen])

  // Move keyboard focus into the quick-form container on entry without opening the virtual keyboard.
  useEffect(() => {
    if (!quickForm.isOpen || !draftContentEl || confirmLeave) return
    const active = document.activeElement
    if (active && draftContentEl.contains(active)) return
    draftContentEl.focus({ preventScroll: true })
  }, [confirmLeave, draftContentEl, quickForm.isOpen, quickForm.sessionKey])

  // Restore focus to the surviving opener once QuickForm finishes its exit (and any leave alert is gone).
  useEffect(() => {
    const wasPresent = wasQuickFormPresentRef.current
    wasQuickFormPresentRef.current = quickForm.present
    if (wasPresent && !quickForm.present) {
      const alertStillOpen = Boolean(document.querySelector(`[data-gm-overlay-id="${leaveFocus.overlayId}"]`))
      if (!alertStillOpen) {
        quickFormFocus.restoreNonModal()
      }
    }
  }, [leaveFocus.overlayId, quickForm.present, quickFormFocus])

  // Handle Escape before any outgoing tooltip's document-capture DismissableLayer while keeping live modals in control.
  useQuickFormEscape({
    open: quickForm.isOpen,
    suppressed: confirmLeave,
    onClose: requestQuickFormClose,
  })

  return (
    <>
      {receptionist && planChrome ? null : receptionist ? (
        <header className="gm-glass-chrome gm-compact-bar z-[5] shrink-0 border-b border-border/70 bg-[var(--glass-chrome)] px-2.5 pt-[max(2px,env(safe-area-inset-top))] backdrop-blur-md">
          <div className="flex h-[40px] items-center justify-between gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={m.openAccount}
              onPointerEnter={() => void prewarmMotionController()}
              onPointerDown={() => void prewarmMotionController()}
              aria-label={menuButtonLabel("Menu", m.unread)}
              className="gm-press relative grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-surface-1 text-tx-strong shadow-[var(--shadow-xs)] hover:border-border-strong hover:bg-surface-2"
            >
              <Menu className="size-[18px]" aria-hidden />
              <MenuUnreadDot unread={m.unread} />
            </button>
            <h1 className="m-0 min-w-0 flex-1 truncate text-[18px] font-bold tracking-[-0.015em] text-tx-strong">
              Sơ đồ bàn
            </h1>
            <ZaloBookingExport businessDate={m.businessDate} enabled={canExport}>
              {({ copy, loading }) => (
                <button
                  type="button"
                  disabled={!canExport || loading}
                  onClick={() => void copy()}
                  aria-label="Xuất text Zalo"
                  title="Xuất text booking để gửi nhóm Zalo"
                  className={cn(
                    "gm-press inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-2.5 text-[13px] font-semibold text-primary-foreground shadow-[var(--shadow-xs)] hover:bg-[var(--primary-hover)] sm:px-3.5 sm:text-[14px]",
                    (!canExport || loading) && "cursor-not-allowed opacity-50",
                  )}
                >
                  <MessageSquareText className="size-4 shrink-0" aria-hidden />
                  <span>Xuất Text</span>
                </button>
              )}
            </ZaloBookingExport>
            <FloorPhotoButton compact planId="mobile-floor-plan" businessDate={m.businessDate} disabled={!canPhoto} />
          </div>
        </header>
      ) : (
        <PlainHeader
          title={pick?.targetDate ? `Sơ đồ bàn · ${fmtBusinessDate(pick.targetDate, "short")}` : "Sơ đồ bàn"}
        />
      )}
      <main
        className={cn(
          "relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--floor)]",
          // Không còn thanh trên/dưới: chừa vùng an toàn (tai thỏ, thanh home) để 3 mm tính từ mép nhìn thấy.
          receptionist && planChrome && "pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]",
        )}
      >
        {receptionist && planChrome ? (
          // Không còn thanh trên: thông báo nổi đè lên đầu sơ đồ, không đẩy sơ đồ xuống (a Hưng 05/12/2026).
          <div className="pointer-events-none absolute inset-x-0 top-[env(safe-area-inset-top)] z-[20] h-0">
            <ToastSlot />
          </div>
        ) : (
          <ToastSlot />
        )}
        {/* Nằm trong dòng chảy, trên sơ đồ: bảng chi tiết bàn mở từ dưới lên không che được. */}
        <FloorStaleBanner model={m.model} className={planChrome ? "mt-[var(--gm-toast-h,0px)]" : undefined} />
        {/* The receptionist works on the whole floor and reads the counts inside the ⓘ popup,
          so neither the zone tabs nor the legend card take screen height from the plan. */}
        {!receptionist && !pick ? (
          <div className="z-[4] flex shrink-0 flex-col gap-1.5 bg-background px-4 pt-1 pb-1.5">
            <div
              role="tablist"
              aria-label="Lọc khu"
              className="flex w-full max-w-full gap-1 overflow-x-auto rounded-xl border border-border/60 bg-surface-3/85 p-1 shadow-[var(--shadow-xs)]"
            >
              {ZONE_TABS.map(([k, label]) => {
                const on = zone === k
                return (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => setZone(k)}
                    className={cn(
                      "gm-press flex min-h-11 min-w-0 flex-1 shrink-0 items-center justify-center rounded-[10px] px-1.5 text-[13px] whitespace-nowrap",
                      on
                        ? "bg-surface-1 font-semibold text-tx-strong shadow-[var(--shadow-xs)]"
                        : "font-medium text-tx-2 hover:text-tx-1",
                    )}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          </div>
        ) : null}
        {/* Idle "Ghép bàn" button is off the receptionist's screen: merging starts from the
          table sheet. Roles without table.group.manage (e.g. Cashier) also skip the idle locked
          row so mobile floor height stays readable. */}
        {!pick && !layoutPick && !receptionist && m.can("table.group.manage") ? (
          <div className="shrink-0 px-4 pb-1.5">
            <LayoutMergeControls model={m.model} />
          </div>
        ) : null}
        {pick ? (
          <div className="z-[6] mx-auto mt-1.5 mb-2 flex w-[calc(100%-1.5rem)] max-w-[var(--gm-max-w)] shrink-0 items-start gap-2 rounded-2xl border border-primary/50 bg-surface-1 py-2.5 pr-1.5 pl-3.5 shadow-[var(--shadow-soft)]">
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-[14px] font-semibold text-tx-strong">{pick.title}</span>
              <span className="text-[13px] text-pretty text-[var(--text-muted)]">{pick.hint}</span>
              {pick.targetDate ? (
                <span className="tnum mt-0.5 text-[12px] font-semibold text-primary-ink">
                  Lịch đặt: {pick.targetTime} · {fmtBusinessDate(pick.targetDate, "short")} ({pick.targetParty} khách)
                </span>
              ) : null}
            </span>
            <button
              type="button"
              onClick={onPickCancel}
              aria-label="Hủy chọn bàn"
              className="gm-press grid size-11 shrink-0 place-items-center rounded-xl text-[var(--text-muted)] hover:bg-surface-2 hover:text-tx-1"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
        ) : null}

        <div
          ref={planAreaRef}
          className="relative min-h-0 flex-1 bg-[var(--floor)]"
          onPointerDown={(e) => {
            void prewarmMotionController()
            if (!e.isPrimary) {
              if (floorPointerRef.current) floorPointerRef.current.dragged = true
              return
            }
            floorPointerRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, dragged: false }
          }}
          onPointerMove={(e) => {
            const p = floorPointerRef.current
            if (!p || p.id !== e.pointerId) return
            if (!p.dragged && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 6) {
              p.dragged = true
            }
          }}
          onClick={(e) => {
            const dragged = floorPointerRef.current?.dragged
            floorPointerRef.current = null
            if (!quickForm.isOpen || pick || layoutPick || confirmLeave || dragged) return
            const target = e.target
            if (target instanceof Element && target.closest("[role='button'], button, a, input, select, textarea")) {
              return
            }
            requestQuickFormClose()
          }}
        >
          {/* Ô tìm và kết quả nổi ĐÈ lên sơ đồ, không chen vào dòng chảy, để sơ đồ không bị đẩy đi.
              18/12/2026: đang có thông báo khách trễ thì nằm ngay dưới thông báo, không bị che. */}
          {searchPanelOpen ? (
            <div className="pointer-events-none absolute inset-x-0 top-[calc(0.375rem+var(--gm-toast-h,0px))] z-[12] px-2.5">
              <div
                ref={searchPanelRef}
                className="pointer-events-auto mx-auto flex w-full max-w-[var(--gm-max-w)] flex-col gap-1.5 rounded-2xl border border-border bg-popover px-3 py-2.5 shadow-[var(--shadow-float)]"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <ReceptionSearchField search={search} autoFocus onSubmit={flashFound} />
                  <button
                    type="button"
                    onClick={closeSearch}
                    aria-label="Đóng ô tìm"
                    className="gm-press grid size-10 min-h-[40px] min-w-[40px] shrink-0 place-items-center rounded-lg border border-border bg-surface-1 text-tx-strong hover:bg-surface-2"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                </div>
                <ReceptionSearchResults search={search} onOpenBooking={m.openDetail} />
              </div>
            </div>
          ) : null}
          {!planReady ? (
            <FloorPlanState
              model={m.model}
              menu={
                planChrome ? (
                  <button
                    type="button"
                    onClick={m.openAccount}
                    aria-label={menuButtonLabel("Menu", m.unread)}
                    className="gm-press gm-glass-chrome relative grid size-11 place-items-center rounded-xl text-tx-strong hover:bg-surface-1"
                  >
                    <Menu className="size-[18px]" aria-hidden />
                    <MenuUnreadDot unread={m.unread} />
                  </button>
                ) : null
              }
            />
          ) : m.model.catalog ? (
            <div
              data-plan-viewport=""
              className="absolute inset-0"
              style={lockedPlanHeight === null ? undefined : { minHeight: lockedPlanHeight }}
            >
              <FloorCanvas
                exportId="mobile-floor-plan"
                className="absolute inset-0"
                mobileShell={receptionist}
                tables={m.model.tables}
                zones={m.model.catalog.zones}
                mode={isAssignPick || d.bookingDraft ? "availability" : "live"}
                states={m.model.states}
                goldIds={d.bookingDraft || isAssignPick || layoutPick ? undefined : starSpotlight.goldIds}
                chromeReservePx={planChrome ? chromeReserves : null}
                availability={d.bookingDraft ? d.availabilityMap : isAssignPick ? pickAvailMap : undefined}
                groups={independentLayoutEnabled || (!isAssignPick && !d.bookingDraft) ? m.model.floor?.groups : []}
                selectedIds={
                  draft ? draft.tableIds : layoutPick ? layoutIds : pick ? pickSel : selected ? [selected] : []
                }
                searchHighlightedIds={searchPanelOpen ? search.tableIds : []}
                moveFromIds={pick?.sourceIds}
                onTableDoubleTap={dragEnabled ? quick.onDoubleTap : undefined}
                tableAcceptsDoubleTap={quick.acceptsDoubleTap}
                flashIds={flashIds}
                pendingIds={pendingCheckInIds}
                removedIds={removedFromGroup}
                onTableSweep={onTableSweep}
                standing={
                  m.model.floor?.social && m.businessDate === m.today
                    ? {
                        social: m.model.floor.social,
                        onOpen: !pick && !draft && !layoutPick ? () => setStandingOpen(true) : undefined,
                      }
                    : null
                }
                pickable={layoutPick ? null : d.bookingDraft ? d.pickable : draft ? null : pickable}
                zoneFocus={receptionist ? (draftZone ?? "ALL") : zone}
                preserveWidthFit={!!draft}
                now={m.now}
                planOverlay={
                  planChrome
                    ? (rect: { left: number; top: number; width: number; height: number }) => (
                        // a Hưng 05/12/2026: không còn thanh trên / thanh dưới. Mọi nút nổi trên sơ đồ, gắn vào
                        // góc TRỐNG bên trong viền tường (cách viền 6px), nên cuộn cùng sơ đồ và không bao
                        // giờ che ô bàn: trên trái ☰ + Đếm khách, trên phải ⓘ + ngày + Chờ + kính lúp + Xuất
                        // Text (a Luân 06/12/2026: nút icon vuông ngay dưới kính lúp), dưới trái hoàn tác.
                        <div
                          className="reception-plan-overlay gm-compact-bar pointer-events-none absolute"
                          style={
                            {
                              left: rect.left,
                              top: rect.top,
                              width: rect.width,
                              height: rect.height,
                              // Máy thấp thì sơ đồ nhỏ lại; các nút co theo cùng tỷ lệ (tối đa 100%, tối thiểu
                              // 75% — nút 36px còn 27px, trên ngưỡng 24px) để vẫn nằm trong góc trống, không
                              // đè ô bàn. Mốc 100% là sơ đồ rộng 357px (iPhone 393px).
                              "--plan-ui-scale": planUiScale(planRectScale(rect)),
                            } as CSSProperties
                          }
                        >
                          {(() => {
                            // 17/12/2026 (Hưng chốt): bố cục nút nổi mới.
                            // - Đếm khách nằm giữa + và − ở dock phải; + / − có hiệu ứng +1 / −1.
                            // - Bàn chờ và Tìm khách dọn về góc trên trái, dưới ☰ (21GAM).
                            // - MID9: ☰ đứng cạnh ⓘ ở góc trên phải để hàng V4–V7 rộng ra; Bàn chờ, Tìm khách vào dock.
                            // Theo sơ đồ cơ sở: MID9 ☰ vào dock; MID9 và Blank Bàn chờ + Tìm khách vào dock.
                            const mid9 = MENU_IN_DOCK
                            const toolsInDock = RECEPTION_TOOLS_IN_DOCK
                            const glass = "gm-press gm-glass-chrome grid size-9 shrink-0 place-items-center rounded-xl text-tx-strong hover:bg-surface-1"
                            const menuButton = (inDock = false) => (
                              <button
                                type="button"
                                onClick={m.openAccount}
                                onPointerEnter={() => void prewarmMotionController()}
                                onPointerDown={() => void prewarmMotionController()}
                                aria-label={menuButtonLabel("Menu", m.unread)}
                                className={cn(
                                  inDock ? "gm-press relative grid size-9 shrink-0 place-items-center rounded-xl text-tx-strong hover:bg-surface-3/70" : cn(glass, "relative"),
                                )}
                              >
                                <Menu className="size-[18px]" strokeWidth={2} aria-hidden />
                                <MenuUnreadDot unread={m.unread} />
                              </button>
                            )
                            const waitButton = (inDock: boolean) => (
                              <button
                                type="button"
                                onClick={() => m.go("wait")}
                                onPointerEnter={() => void prewarmMotionController()}
                                onPointerDown={() => void prewarmMotionController()}
                                aria-label={`Bàn chờ, ${waitingCount} nhóm đang đợi`}
                                className={cn(
                                  "gm-press flex min-h-[40px] w-9 flex-col items-center justify-center rounded-xl text-[11px] leading-tight font-semibold text-tx-strong",
                                  inDock ? "hover:bg-surface-3/70" : "gm-glass-chrome hover:bg-surface-1",
                                )}
                              >
                                <span>Chờ</span>
                                {waitingCount > 0 ? (
                                  <span className="tnum rounded-full bg-[var(--primary-tint)] px-1 text-[10.5px] font-bold text-primary-ink">
                                    +{waitingCount}
                                  </span>
                                ) : null}
                              </button>
                            )
                            const searchButton = (inDock: boolean) => (
                              <button
                                type="button"
                                onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
                                aria-label="Tìm khách theo 3 số cuối SĐT hoặc tên"
                                aria-expanded={searchOpen}
                                title="Tìm khách"
                                className={inDock ? "gm-press grid size-9 shrink-0 place-items-center rounded-xl text-tx-strong hover:bg-surface-3/70" : glass}
                              >
                                <Search className="size-4" aria-hidden />
                              </button>
                            )
                            return (
                              <>
                                {!mid9 ? (
                                  <PlanCorner
                                    corner="top-left"
                                    scale={planUiScale(planRectScale(rect))}
                                    onFootprint={reportChrome}
                                    className="top-1.5 left-1.5 origin-top-left flex-col items-start gap-1.5"
                                  >
                                    {menuButton()}
                                    {toolsInDock ? null : waitButton(false)}
                                    {toolsInDock ? null : searchButton(false)}
                                  </PlanCorner>
                                ) : null}
                                <RightPlanColumn
                                  tables={m.model.tables}
                                  rect={rect}
                                  baseScale={planUiScale(planRectScale(rect))}
                                  onFootprint={reportChrome}
                                >
                                  <div className="relative">
                                    {/* MID9: ☰ đứng ngay bên trái ⓘ nhưng không làm cột rộng ra (cột co giãn theo bề rộng). */}
                                    <div
                                      data-ds-dock=""
                                      className="gm-glass-chrome flex w-11 flex-col items-center gap-1 rounded-2xl p-1 [&_[data-guest-count-step]]:rounded-xl [&_[data-guest-count-step]]:shadow-none"
                                    >
                                      {/* MID9 (Hưng 17/12/2026): ☰ gộp vào đầu dock để hàng V4–V7 rộng ra. */}
                                      {mid9 ? menuButton(true) : null}
                                      <StatusLegend
                                        variant="badge"
                                        tables={m.model.tables}
                                        states={m.model.states}
                                        className="size-9 min-h-9 min-w-9 rounded-xl border-0 bg-transparent shadow-none hover:bg-surface-3/70"
                                      />
                                      <ReceptionDatePicker
                                        onDateChange={() => onSelect(null)}
                                        className="[&>button]:h-9 [&>button]:min-h-[36px] [&>button]:w-9 [&>button]:min-w-9 [&>button]:justify-center [&>button]:rounded-xl [&>button]:border-0 [&>button]:bg-transparent [&>button]:px-0 [&>button]:text-[11.5px] [&>button]:font-bold [&>button]:tracking-tight [&>button]:shadow-none hover:[&>button]:bg-surface-3/70 [&>button_svg]:hidden"
                                      />
                                      {toolsInDock ? waitButton(true) : null}
                                      {toolsInDock ? searchButton(true) : null}
                                      <ZaloBookingExport businessDate={m.businessDate} enabled={canExport}>
                                        {({ copy, loading }) => (
                                          <button
                                            type="button"
                                            disabled={!canExport || loading}
                                            onClick={() => void copy()}
                                            aria-label="Xuất text Zalo"
                                            title="Xuất text booking để gửi nhóm Zalo"
                                            data-testid="plan-export-text"
                                            className={cn(
                                              "gm-press grid size-9 min-h-[36px] min-w-[36px] shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground shadow-[var(--shadow-xs)] hover:bg-[var(--primary-hover)]",
                                              (!canExport || loading) && "cursor-not-allowed opacity-50",
                                            )}
                                          >
                                            <MessageSquareText className="size-4" aria-hidden />
                                          </button>
                                        )}
                                      </ZaloBookingExport>
                                      <FloorPhotoButton
                                        compact
                                        planId="mobile-floor-plan"
                                        businessDate={m.businessDate}
                                        disabled={!canPhoto}
                                      />
                                      <GuestCountDockGroup>
                                        <GuestCountStepButton businessDate={m.businessDate} step={guestStep} delta={1} />
                                        <GuestCountCard
                                          businessDate={m.businessDate}
                                          onOpen={m.openCount}
                                          onEdit={m.openCountEdit}
                                          step={guestStep}
                                          popover
                                          className="[&_[data-testid=guest-count-toggle]]:border-0 [&_[data-testid=guest-count-toggle]]:bg-[var(--primary-tint)] [&_[data-testid=guest-count-toggle]]:shadow-none"
                                        />
                                        <GuestCountStepButton businessDate={m.businessDate} step={guestStep} delta={-1} />
                                      </GuestCountDockGroup>
                                      {/* 20/12/2026 (Hưng chốt): nút ⭐ Cổ đông ngay dưới cụm cộng/trừ khách. */}
                                      <ShareholderStarButton spotlight={starSpotlight} />
                                      {RELOAD_IN_DOCK ? <StandaloneReloadButton dock /> : null}
                                    </div>
                                  </div>
                                </RightPlanColumn>
                              </>
                            )
                          })()}
                          <PlanCorner
                            corner="bottom-left"
                            scale={planUiScale(planRectScale(rect))}
                            onFootprint={reportChrome}
                            className="bottom-1.5 left-1.5 origin-bottom-left gap-1.5"
                          >
                            <UndoRedoButtons square compact />
                          </PlanCorner>
                          {/* 20/12/2026: tải lại trang, chỉ hiện khi mở từ "Thêm vào Màn hình chính". */}
                          {RELOAD_IN_DOCK ? null : (
                            <PlanCorner
                              corner="bottom-right"
                              scale={planUiScale(planRectScale(rect))}
                              onFootprint={reportChrome}
                              className="right-1.5 bottom-1.5 origin-bottom-right"
                            >
                              <StandaloneReloadButton />
                            </PlanCorner>
                          )}
                        </div>
                      )
                    : !receptionist && !pick && !draft
                      ? () => (
                          <div className="pointer-events-none absolute inset-0">
                            <StatusLegend
                              variant="badge"
                              tables={m.model.tables}
                              states={m.model.states}
                              className="pointer-events-auto absolute top-1.5 right-1.5 z-10 size-11"
                            />
                            <ShareholderStarButton
                              spotlight={starSpotlight}
                              size="floating"
                              className="pointer-events-auto absolute top-[3.6rem] right-1.5 z-10"
                            />
                          </div>
                        )
                      : undefined
                }
                waitingCount={receptionist || draft || pick ? undefined : waitingCount}
                onOpenWaitlist={receptionist || draft || pick ? undefined : () => m.go("wait")}
                onTableClick={(id) =>
                  layoutPick
                    ? toggleLayoutTable(m.model, id)
                    : draft
                      ? d.onTableClick(id)
                      : pick
                        ? onPickTap(id)
                        : onSelect(id)
                }
                onBlockedTableClick={draft ? d.onTableClick : undefined}
                onTableSessionClick={
                  layoutPick || draft || pick || !onSelectSession
                    ? undefined
                    : (id, sessionNo) => {
                        // Giống ô số phiên trong cửa sổ bàn: phiên có đủ chỗ giữ thì mở bàn ở phiên đó,
                        // nguồn cũ chỉ có booking thì mở booking của phiên.
                        const session = m.model.states.get(id)?.sessions?.find((s) => s.sessionNo === sessionNo)
                        if (session && !session.claim && session.reservationId) openSessionBooking(m, session)
                        else onSelectSession(id, sessionNo)
                      }
                }
                tableDrag={tableDrag}
                onBackgroundClick={() => (pick || draft || layoutPick ? undefined : onSelect(null))}
                ariaLabel={
                  d.bookingDraft
                    ? `Sơ đồ khả dụng lúc ${d.bookingDraft.time} để chọn bàn`
                    : isAssignPick
                      ? `Sơ đồ khả dụng lúc ${pick.targetTime} ngày ${fmtBusinessDate(pick.targetDate!, "short")}`
                      : receptionist
                        ? "Sơ đồ bàn, trạng thái hiện tại"
                        : "Sơ đồ bàn. Kéo để di chuyển, chụm hai ngón để phóng to"
                }
              />
            </div>
          ) : null}
        </div>
        {m.model.floor?.social && m.businessDate === m.today && !pick && !draft && !layoutPick ? (
          <ReceptionSocial
            social={m.model.floor.social}
            businessDate={m.businessDate}
            startPick={m.startPick}
            frame={receptionist ? "reception" : "mobile"}
            open={standingOpen}
            onOpenChange={setStandingOpen}
          />
        ) : null}
        {/* Bottom strip: merge controls when active, or Undo/Redo for receptionist.
          Notification bell is intentionally omitted for RECEPTIONIST. */}
        {!pick && layoutPick ? (
          <div className="z-[11] shrink-0 px-2.5 pb-[max(6px,var(--bottom-safe))]">
            <LayoutMergeControls model={m.model} overlay />
          </div>
        ) : null}
        {pick
          ? (() => {
              const pickCap = selectedTablesCapacity(pickSel, m.model.byId)
              return (
                <div className="z-[12] mx-auto flex w-full max-w-[var(--gm-max-w)] shrink-0 flex-col gap-2.5 rounded-t-[20px] border-t border-border bg-surface-1 px-4 pt-3.5 pb-[calc(14px+var(--bottom-safe))] shadow-[var(--shadow-float)] md:border-x">
                  {pick.question && pickSel.length ? (
                    <span className="text-[15px] font-semibold text-tx-strong">
                      {pick.question(codesOf(pickSel, m.model))}
                    </span>
                  ) : null}
                  <span className="tnum text-[13px] font-medium text-[var(--text-muted)]">
                    {pickSel.length ? (
                      <>
                        Đã chọn {codesOf(pickSel, m.model)} · {pickCap} chỗ
                      </>
                    ) : (
                      "Chưa chọn bàn"
                    )}
                  </span>
                  <CapacityWarning tableIds={pickSel} byId={m.model.byId} party={pick.targetParty} />
                  <Button
                    type="button"
                    size="lg"
                    disabled={!pickSel.length || pickBusy}
                    onClick={onPickConfirm}
                    className="h-12 w-full rounded-xl text-[15px] font-semibold"
                  >
                    {pickBusy ? "Đang gửi..." : pick.confirmLabel}
                  </Button>
                </div>
              )
            })()
          : null}
        {draft && draftZone ? (
          <p
            onClick={() => {
              if (quickForm.isOpen && !confirmLeave) requestQuickFormClose()
            }}
            className="z-[11] m-0 shrink-0 bg-background px-4 pb-1 text-center text-xs font-medium tracking-wide text-[var(--text-muted)]"
          >
            KHU {draftZone} · chạm để chọn thêm
          </p>
        ) : null}
        {quickForm.present && quickForm.storeDraft ? (
          <>
            <div ref={draftOverlayRef} aria-hidden className="pointer-events-none fixed inset-0 z-[-1] opacity-0" />
            <section
              ref={draftContentRef}
              tabIndex={-1}
              data-gm-overlay-id={quickFormFocus.overlayId}
              role={quickForm.isOpen ? "dialog" : undefined}
              aria-label="Đặt bàn trên sơ đồ"
              aria-hidden={!quickForm.isOpen || undefined}
              inert={!quickForm.isOpen || undefined}
              data-motion-state={quickForm.isOpen ? "open" : "closing"}
              onKeyDownCapture={(e) => {
                if (e.key !== "Escape" || e.defaultPrevented) return
                e.preventDefault()
                e.stopPropagation()
                requestQuickFormClose()
              }}
              style={{
                ...(draftAwaiting ? { opacity: 0 } : {}),
                ...(keyboardSafeHeight
                  ? { maxHeight: Math.max(200, keyboardSafeHeight - (draft && draftZone ? 76 : 56)) }
                  : {}),
              }}
              className={cn(
                "z-[12] mx-auto flex max-h-[62dvh] min-h-0 w-full max-w-[var(--gm-max-w)] flex-col overflow-hidden rounded-t-[20px] border-t border-border bg-popover shadow-[var(--shadow-float)] outline-none md:border-x",
                !keyboardSafeHeight && "pb-[var(--bottom-safe)]",
                !quickForm.isOpen && "pointer-events-none",
              )}
            >
              <div
                className="flex min-h-0 flex-1 flex-col pt-1"
                onClickCapture={(e) => {
                  const target = e.target
                  if (!(target instanceof Element)) return
                  if (target.closest('button[aria-label="Đóng form"]') && isQuickFormDirty(draftContentEl)) {
                    e.preventDefault()
                    e.stopPropagation()
                    setConfirmLeave(true)
                  }
                }}
              >
                <QuickForm
                  key={quickForm.sessionKey}
                  compact
                  model={m.model}
                  availability={d.status === "ready" ? d.availability.data : undefined}
                  availabilityStatus={d.status}
                  availabilityError={d.availability.error}
                  onRetryAvailability={() => void d.availability.refetch()}
                />
              </div>
            </section>
            {draftOverlayEl && draftContentEl ? (
              <OverlayMotionMount
                kind="sheet"
                side="bottom"
                open={quickForm.isOpen}
                skipInitialEnter={draftFallback}
                overlay={draftOverlayEl}
                content={draftContentEl}
                onExitComplete={quickForm.onExitComplete}
              />
            ) : null}
          </>
        ) : null}
        <DropCancelDialog
          request={quick.cancelRequest}
          onClose={quick.closeCancelRequest}
          label={m.model.label}
          businessDate={m.model.floor?.businessDate}
        />
        <AlertDialog
          open={confirmLeave}
          onOpenChange={(next) => {
            if (!next) setConfirmLeave(false)
          }}
        >
          <AlertDialogContent
            data-gm
            data-gm-overlay-id={leaveFocus.overlayId}
            data-receptionist-frame={receptionist ? "true" : undefined}
            size="sm"
            onCloseAutoFocus={(event) => {
              if (!quickForm.isOpen) {
                event.preventDefault()
                leaveFocus.onCloseAutoFocus(event)
                if (!quickFormPresentRef.current) {
                  quickFormFocus.restoreNonModal()
                }
                return
              }
              leaveFocus.onCloseAutoFocus(event)
              if (draftContentEl && (!document.activeElement || !draftContentEl.contains(document.activeElement))) {
                event.preventDefault()
                const closeBtn = draftContentEl.querySelector<HTMLElement>('button[aria-label="Đóng form"]')
                ;(closeBtn ?? draftContentEl).focus({ preventScroll: true })
              }
            }}
            aria-label="Bỏ đơn đang nhập"
            className="max-w-[min(calc(100%-2rem),380px)] gap-4 rounded-2xl border-border bg-surface-1 p-5 shadow-[var(--shadow-float)]"
          >
            <AlertDialogHeader>
              <AlertDialogMedia className="size-11 rounded-xl bg-st-late-tint text-st-late-ink">
                <AlertTriangle className="size-5" aria-hidden />
              </AlertDialogMedia>
              <AlertDialogTitle className="text-[17px] font-semibold tracking-[-0.015em] text-tx-strong">
                Bỏ đơn đang nhập?
              </AlertDialogTitle>
              <AlertDialogDescription className="text-[14px] leading-relaxed text-[var(--text-muted)]">
                Thông tin vừa nhập sẽ không được lưu.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter className="grid grid-cols-2 gap-2.5 pt-1">
              <AlertDialogCancel className="h-12 rounded-xl border-border-strong text-[15px] font-medium">
                Tiếp tục nhập
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                onClick={() => {
                  setConfirmLeave(false)
                  closeQuickFormNow()
                }}
                className="h-12 rounded-xl text-[15px] font-semibold"
              >
                Bỏ đơn
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </main>
    </>
  )
}

const STATE_TEXT = (st: TableLiveState, late: number, noshow: number): [string, Tone] =>
  ({
    free: ["Trống", null],
    reserved: ["Đã đặt", "reserved"],
    upcoming: ["Sắp tới", "upcoming"],
    late: [`Tới muộn · ${late} phút`, "noshow"],
    late_confirmed: [`Tới muộn · đã báo muộn · ${late} phút`, "noshow"],
    noshow: [`Tới muộn · ${noshow} phút`, "noshow"],
    seated: ["Đã tới", "seated"],
    hold: ["Đang giữ", "reserved"],
    hold_overdue: ["Quá hạn giữ", "late"],
    oos: ["Ngưng phục vụ", null],
    spare: ["Sơ cua", null],
  })[st] as [string, Tone]

function actionRows(cells: ReactNode[]): ReactNode[][] {
  if (cells.length <= 1) return cells.length ? [cells] : []
  const paired = cells.length % 2 === 0 ? cells : cells.slice(0, cells.length - 3)
  const rows: ReactNode[][] = []
  for (let index = 0; index < paired.length; index += 2) rows.push(paired.slice(index, index + 2))
  if (cells.length % 2 !== 0) rows.push(cells.slice(cells.length - 3))
  return rows
}

interface Action {
  label: string
  go?: () => void
  primary?: boolean
  danger?: boolean
  /** Nút nguy hiểm phụ: không viền, đứng dưới nút chính. */
  quiet?: boolean
  wide?: boolean
  disabled?: boolean
  title?: string
}

/** Non-modal bottom sheet over the lower half; the map stays visible and other tables stay tappable. */
export function TableSheet({
  id,
  superseded = false,
  sessionRequest = null,
  onClose,
}: {
  id: number | null
  superseded?: boolean
  /**
   * 14/12/2026: lần chạm bàn gần nhất. Có `sessionNo` (chạm góc gấp) thì cửa sổ mở ở phiên đó;
   * `null` (chạm ô bàn) thì về phiên mặc định. Mỗi lần chạm là một object mới.
   */
  sessionRequest?: { tableId: number; sessionNo: SessionNo | null } | null
  onClose: () => void
}) {
  const m = useM()
  const a = useMobileActions()
  const pending = a.pending

  const isOpen = Boolean(id && !superseded && m.model.byId.has(id))
  const { present, markExited } = usePresenceController({ open: isOpen })
  const [cachedId, setCachedId] = useState<number | null>(id)
  const [reopenOpen, setReopenOpen] = useState(false)
  /** Feedback 05/12/2026: phiên được chọn bằng ô số phiên; null = phiên mặc định của bàn. */
  const [focusSession, setFocusSession] = useState<{ tableId: number; sessionNo: SessionNo } | null>(null)
  const [appliedRequest, setAppliedRequest] = useState(sessionRequest)
  if (sessionRequest !== appliedRequest) {
    setAppliedRequest(sessionRequest)
    setFocusSession(
      sessionRequest?.sessionNo ? { tableId: sessionRequest.tableId, sessionNo: sessionRequest.sessionNo } : null,
    )
  } else if (!isOpen && focusSession) setFocusSession(null)
  if (id && m.model.byId.has(id) && id !== cachedId) {
    setCachedId(id)
  }

  const [overlayEl, overlayCallbackRef] = useStableNodeRef<HTMLDivElement>()
  const [contentEl, contentCallbackRef] = useStableNodeRef<HTMLDivElement>()
  const { awaitingMotion, fallbackShown } = useAwaitingMotionController(present, isOpen)
  const tableFocus = useRestoreTriggerFocus(isOpen, { modal: false, sourceKey: isOpen ? (id ?? cachedId) : null })
  const wasPresentRef = useRef(false)

  useEffect(() => {
    const wasPresent = wasPresentRef.current
    wasPresentRef.current = present
    if (wasPresent && !present) {
      tableFocus.restoreNonModal()
    }
  }, [present, tableFocus])

  if (!present) return null

  const activeId = id ?? cachedId
  const t = activeId ? m.model.byId.get(activeId) : undefined
  if (!t || activeId === null) return null

  const fs = m.model.states.get(activeId)
  const focused =
    focusSession?.tableId === activeId
      ? fs?.sessions?.find((s) => s.sessionNo === focusSession.sessionNo && s.claim)
      : undefined
  const st = focused?.state ?? fs?.state ?? "free"
  const c = focused?.claim ?? fs?.claim ?? null
  const callTarget = c ? claimCallTarget(c) : null
  const members = clusterMembersForDisplay(m.model, activeId, c?.tableIds)
  const isGroup = members.length > 1
  const memberTables = members.map((mid) => m.model.byId.get(mid)).filter((x): x is TableView => !!x)
  const group = groupForClaim(m.model, activeId, c)
  const groupName = isGroup ? groupDisplayName(memberTables, group) : ""
  const isBar = t.kind === "BAR_SEAT"
  const groupTitle = isGroup ? `Bàn ${groupName}` : isBar ? `Ghế Bar ${t.seqNo}` : `Bàn ${tableLabel(t.code)}`
  const totalCapacity = memberTables.reduce((sum, x) => sum + x.capacity, 0)
  const zone = m.model.catalog?.zones.find((z) => z.id === t.zoneId)
  const [chip, tone] = STATE_TEXT(st, m.th.late, m.th.noshow)
  const r = c?.reservationId ? m.reservations?.find((x) => x.id === c.reservationId) : undefined
  const linkedEntry = c?.waitlistEntryId
    ? m.waitlist?.find((x) => x.id === c.waitlistEntryId)
    : r
      ? m.waitlist?.find((x) => x.reservationId === r.id && x.status === "HOLD_ACTIVE")
      : undefined

  let when = ""
  let info = ""
  const bookingDetailAction = (resId: number, resBd: BusinessDate, target?: ReservationView): Action => {
    const canEdit = Boolean(target) && m.can("reservation.update")
    return {
      label: canEdit ? "Sửa booking" : "Xem booking",
      go: () => (canEdit ? m.openBookingEdit(resId, resBd) : m.openDetail(resId, resBd)),
    }
  }

  let actions: Action[] = []
  if (c?.kind === "visit") {
    // Khách còn ngồi từ ngày trước thì chỉ Nhả bàn.
    const purgeVisit =
      c.visitId === null || fs?.staleFromPreviousDay
        ? undefined
        : a.purge({ kind: "visit", id: c.visitId, version: c.version }, m.model.floor?.businessDate)
    when = `Vào ${fmtTime(c.startsAt)} · ${duration(m.now.getTime() - c.startsAt.getTime())}`
    actions = [
      { label: "Đổi bàn", go: () => a.moveVisit(c, activeId) },
      ...(c.reservationId ? [bookingDetailAction(c.reservationId, r?.businessDate ?? m.today, r)] : []),
      { label: "Nhả bàn", danger: true, wide: true, go: () => a.endVisit(c) },
      ...(purgeVisit ? [{ label: PURGE_ENTRY_TEXT.button, danger: true, quiet: true, wide: true, go: purgeVisit }] : []),
    ]
  } else if (c?.kind === "waitlist_hold" || (c?.kind === "reservation" && linkedEntry)) {
    const entry = linkedEntry ?? (c?.waitlistEntryId ? m.waitlist?.find((x) => x.id === c.waitlistEntryId) : undefined)
    when = c.deadlineAt ? `Giữ đến ${fmtTime(c.deadlineAt)}` : "Giữ từ danh sách chờ"

    const hold = a.heldPolicy(entry, r)
    actions = [
      {
        label: "Khách đã đến",
        primary: true,
        wide: true,
        disabled: !hold.canArrival,
        title: !hold.supported ? "Chưa hỗ trợ" : undefined,
        go: () =>
          a.arrival({ entry, reservation: r, partySize: c.partySize, tableCodes: codesOf(c.tableIds, m.model) }),
      },
      {
        label: "Quản lý đơn",
        go: () =>
          r ? m.openDetail(r.id, r.businessDate) : m.openEntryDetail(entry?.id ?? c.waitlistEntryId!, m.businessDate),
      },
      {
        label: "Đổi / Ghép bàn",
        disabled: !hold.canReassign,
        title: !hold.supported ? "Chưa hỗ trợ" : undefined,
        go: () => a.reassignHold(entry, r),
      },
      ...(r ? [bookingDetailAction(r.id, r.businessDate, r)] : []),
      {
        label: "Xem đơn chờ",
        disabled: !entry,
        go: () => entry && m.openEntryDetail(entry.id, entry.businessDate),
      },
      ...(r
        ? [
            {
              label: "Hủy booking",
              danger: true,
              wide: true,
              disabled: !m.can("reservation.cancel") || !hold.canBookingStatus,
              go: () => a.cancel(r),
            },
          ]
        : [
            {
              label: "Hủy đơn chờ",
              danger: true,
              wide: true,
              disabled: !entry || !m.can("waitlist.cancel"),
              go: () => entry && a.cancelEntry(entry),
            },
          ]),
    ]
  } else if (c?.kind === "reservation") {
    const late = st === "late" || st === "late_confirmed" || st === "noshow"
    when = `Đặt ${fmtTime(c.startsAt)}${late ? ` · trễ ${c.minutesLate} phút` : ""}`
    // Một bàn chỉ một phiên "đang sử dụng" (a Hưng chốt 04/12/2026). Khi cửa sổ đang xem phiên khác
    // (bấm số phiên, 05/12/2026) mà bàn đã có khách của phiên kia thì khoá sẵn, kèm lý do, thay vì để
    // máy chủ từ chối sau khi bấm.
    const seatedOther = fs?.sessions?.find((s) => s.state === "seated" && s.sessionNo !== c.sessionNo)
    if (seatedOther)
      info = `Bàn đang có khách của phiên ${seatedOther.sessionNo}. Nhả bàn phiên đó trước khi đón phiên này.`
    actions = r
      ? [
          {
            label: "Khách đã đến",
            primary: true,
            disabled: Boolean(seatedOther),
            title: seatedOther
              ? `Bàn đang có khách của phiên ${seatedOther.sessionNo}. Nhả bàn phiên đó trước.`
              : undefined,
            go: () => void a.checkIn(r),
          },
          ...(!r.lateConfirmedAt &&
          r.businessDate === m.today &&
          m.now.getTime() >= r.expectedAt.getTime() &&
          r.minutesLate < m.th.noshow
            ? [{ label: "Tới muộn", go: () => a.confirmLate(r) }]
            : []),
          ...(isFreedBySplit(activeId, m.model.states) && m.can("visit.walkin")
            ? [{ label: "Walk-in", go: () => m.openForm({ mode: "walkin", tableIds: [activeId] }) }]
            : []),
          bookingDetailAction(r.id, r.businessDate, r),
          { label: "Đổi bàn", go: () => a.assign(r) },
          {
            label: "Hủy booking",
            danger: true,
            wide: true,
            disabled: !m.can("reservation.cancel"),
            go: () => a.cancel(r),
          },
        ]
      : []
  } else if (st === "spare") {
    info = m.isOwner
      ? "Bàn sơ cua chỉ mở khi quản lý chấp nhận vượt quy tắc."
      : "Bàn sơ cua. Cần Chủ quán/Admin mở vượt quy tắc."
    actions = m.isOwner
      ? [{ label: "Mở bàn vượt quy tắc", wide: true, go: () => m.openForm({ mode: "walkin", tableIds: members }) }]
      : []
  } else if (st === "oos") {
    // Chốt 05/12/2026: Lễ tân mở lại phục vụ được ngay ở đây, không phải nhờ Chủ quán.
    info = m.can("table.service_status")
      ? "Bàn đang ngưng phục vụ. Mở lại thì bàn thành bàn thường, nhận khách và bật/tắt sơ cua như mọi bàn khác."
      : "Bàn đang ngưng phục vụ. Cần Chủ quán hoặc Lễ tân mở lại."
    actions = m.can("table.service_status")
      ? [{ label: "Mở lại phục vụ", primary: true, wide: true, go: () => setReopenOpen(true) }]
      : []
  } else {
    info = zone?.isWaitingArea ? `${zone.name} là khu chờ, không nhận đặt trước.` : "Bàn đang trống lúc này."
    actions = [
      { label: "Walk-in", primary: true, go: () => m.openForm({ mode: "walkin", tableIds: members }) },
      {
        label: "Đặt bàn",
        go: () => m.openForm({ mode: "booking", tableIds: zone?.isBookable ? members : [] }),
      },
    ]
  }

  const leadActions = actions.filter((x) => x.wide && !x.danger)
  const tailActions = actions.filter((x) => x.wide && x.danger)
  const pairActions = actions.filter((x) => !x.wide)

  const actionButton = (x: Action) => (
    <button
      key={x.label}
      type="button"
      onClick={x.go}
      disabled={x.disabled || a.pending || pending}
      title={x.title}
      className={cn(
        "gm-press min-h-12 rounded-xl border px-2.5 text-[14.5px] leading-tight font-semibold disabled:pointer-events-none disabled:opacity-45",
        x.primary
          ? "border-primary bg-primary text-primary-foreground shadow-[var(--shadow-xs)] hover:bg-[var(--primary-hover)]"
          : x.danger
            ? "border-destructive/40 bg-[var(--destructive-tint)] text-[var(--st-late-ink)] hover:border-destructive/60"
            : "border-border-strong bg-surface-1 text-tx-1 shadow-[var(--shadow-xs)] hover:bg-surface-2",
      )}
    >
      {x.label}
    </button>
  )

  const cells: ReactNode[] = []
  if (callTarget) {
    cells.push(
      <CallCustomerControl key="call" target={callTarget} canCall={c?.canCall === true || c?.phoneLast3 != null} />,
    )
  }
  for (const x of pairActions) cells.push(actionButton(x))
  if (t) {
    // Feedback 12/12/2026: bỏ dòng lý do dưới nút Sơ cua (quá dài); lý do vẫn ở tooltip của nút.
    cells.push(
      <SpareButton key="spare" table={t} state={st} hasClaim={Boolean(c)} inGroup={isGroup} showReason={false} />,
    )
  }

  return (
    <>
      <div ref={overlayCallbackRef} aria-hidden className="pointer-events-none fixed inset-0 z-[-1] opacity-0" />
      <div
        ref={contentCallbackRef}
        data-gm-overlay-id={tableFocus.overlayId}
        data-mobile-table-sheet="true"
        role={superseded ? undefined : "dialog"}
        aria-label={`Chi tiết ${isGroup ? groupTitle : t.code}`}
        aria-hidden={superseded || !isOpen || undefined}
        inert={superseded || !isOpen}
        data-motion-state={isOpen ? "open" : "closing"}
        style={awaitingMotion ? { opacity: 0 } : undefined}
        className={cn(
          "absolute inset-x-0 bottom-[var(--nav-h)] z-[12] mx-auto flex max-h-[82dvh] w-full max-w-[var(--gm-max-w)] flex-col gap-3 overflow-y-auto rounded-t-[20px] border-t border-border bg-surface-1 px-4 pt-4 pb-[calc(16px+var(--bottom-safe))] shadow-[var(--shadow-float)] md:border-x",
          !isOpen && "pointer-events-none",
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="m-0 text-[22px] leading-tight font-bold tracking-[-0.02em] text-tx-strong">
                {groupTitle}
              </h2>
              <span className="rounded-full px-2.5 py-0.5 text-xs leading-5 font-semibold" style={toneStyle(tone)}>
                {chip}
              </span>
            </div>
            <span className="text-[13px] font-medium text-[var(--text-muted)]">
              {zone?.name}, {isBar && !isGroup ? "1 ghế" : `${totalCapacity} chỗ`}
              {t.isSpare ? ", bàn sơ cua" : ""}
            </span>
            {/* Feedback 12/12/2026: nói rõ nhóm ghép gồm những bàn nào thay vì chỉ "ghép 2 bàn". Bàn có
                khách/booking thì khung bên dưới đã ghi "Nhóm …: …", nên chỉ hiện khi chưa có ai. */}
            {isGroup && !c ? (
              <span className="text-[13px] font-semibold text-tx-1" data-testid="group-members">
                Ghép {members.length} bàn: <span className="tnum">{codesOf(members, m.model)}</span>
              </span>
            ) : null}
          </div>
          <SessionDots
            sessions={fs?.sessions}
            shownSessionNo={c?.sessionNo}
            canBookEmpty={st !== "oos" && st !== "spare" && zone?.isBookable !== false && m.can("reservation.create")}
            onBookEmpty={(sessionNo) =>
              m.openForm({ mode: "booking", tableIds: members, date: m.businessDate, sessionNo })
            }
            onFocusSession={(sessionNo) => setFocusSession({ tableId: activeId, sessionNo })}
            onOpenBooking={(session) => openSessionBooking(m, session)}
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Đóng"
            className="gm-press -mt-1 -mr-1.5 grid size-11 shrink-0 place-items-center rounded-xl text-[var(--text-muted)] hover:bg-surface-2 hover:text-tx-1"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>

        {c && when ? (
          <div
            className={cn(
              "flex flex-col gap-1 rounded-2xl border border-border/75 bg-surface-2/80 px-3 py-2.5",
              // 20/12/2026: bàn có cổ đông — khung viền vàng kim để nhận ra ngay.
              claimHasShareholder(c) && "border-[var(--gold)] shadow-[0_0_0_1px_var(--gold),0_0_14px_-4px_var(--gold)]",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="min-w-0 text-[15px] leading-5 font-semibold text-tx-strong [overflow-wrap:anywhere]">
                {c.displayName}, {guestCountText(c)}
              </span>
              <ReferrerBadges
                referrers={c.referrers}
                className="max-w-[48%] shrink-0 justify-end [&>span]:h-auto [&>span]:max-w-full [&>span]:px-2 [&>span]:py-0.5 [&>span]:[overflow-wrap:anywhere]"
              />
            </div>
            <div className="tnum flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[13px] leading-5 font-medium text-tx-2">
              <span>{when}</span>
              {c.phoneLast3 ? (
                <span className="whitespace-nowrap">
                  <span className="sr-only">SĐT: </span>••• {c.phoneLast3}
                </span>
              ) : null}
              {c.flags?.includes("RETURNING") ? <span>O · Từng đặt</span> : null}
              {c.flags?.includes("NEW") ? <span>N · Khách mới</span> : null}
              {c.customerId === null ? <UnlinkedBadge /> : null}
            </div>
            {c.tableIds.length > 1 ? (
              <span className="text-[13px] text-[var(--text-muted)]">
                Nhóm {c.groupDisplayCode ?? groupCode(c.symbolNo) ?? "ghép"}: {codesOf(c.tableIds, m.model)}
              </span>
            ) : null}
            {st === "noshow" ? (
              <span className="mt-0.5 text-[13px] font-semibold text-st-noshow-ink">
                Chờ lễ tân xử lý; bàn vẫn được giữ.
              </span>
            ) : null}
          </div>
        ) : null}
        {c ? <ClaimEntryActions claim={c} capacity={totalCapacity} /> : null}
        <OtherSessions sessions={fs?.sessions} shownSessionNo={c?.sessionNo} />
        {info ? <span className="text-[13px] leading-relaxed text-pretty text-[var(--text-muted)]">{info}</span> : null}
        <LayoutActions model={m.model} tableId={activeId} claim={c} />
        {actions.length || t ? (
          <div className="flex flex-col gap-2">
            {leadActions.map((x) => actionButton(x))}
            {actionRows(cells).map((row, index) => (
              <div
                key={index}
                className={cn(
                  // items-start, KHÔNG stretch: ô "Sơ cua" mang thêm một dòng
                  // giải thích khi nút bị khóa, nên nó cao hơn hẳn hai ô kia.
                  // Với stretch, nút bên cạnh bị kéo cao bằng cả ô đó — một
                  // nút "Đổi bàn" cao gấp ba lần nút thường. h-12 cố định giữ
                  // mọi nút trong hàng bằng nhau, còn dòng giải thích rơi
                  // xuống dưới nút của chính nó.
                  "grid items-start gap-2 [&_button]:h-12",
                  row.length === 3
                    ? "grid-cols-3 [&_button]:px-1.5 [&_button]:text-[12.5px] [&_button]:leading-[1.2]"
                    : "grid-cols-2",
                )}
              >
                {row}
              </div>
            ))}
            {tailActions.map((x) => (
              <button
                key={x.label}
                type="button"
                onClick={x.go}
                disabled={x.disabled || a.pending || pending}
                title={x.title}
                className={cn(
                  "gm-press h-12 rounded-xl border text-[14.5px] font-semibold text-[var(--st-late-ink)] disabled:pointer-events-none disabled:opacity-45",
                  x.quiet
                    ? "border-transparent bg-transparent hover:bg-[var(--destructive-tint)]"
                    : "border-destructive/40 bg-[var(--destructive-tint)] hover:border-destructive/60",
                )}
              >
                {x.label}
              </button>
            ))}
          </div>
        ) : null}
        {callTarget ? <CallHistory target={callTarget} /> : null}
      </div>
      {present && overlayEl && contentEl ? (
        <OverlayMotionMount
          kind="sheet"
          side="bottom"
          open={isOpen}
          skipInitialEnter={fallbackShown}
          overlay={overlayEl}
          content={contentEl}
          onExitComplete={markExited}
        />
      ) : null}
      <ConfirmAction
        open={reopenOpen}
        onOpenChange={setReopenOpen}
        title={`Mở lại phục vụ ${t.kind === "BAR_SEAT" ? `Ghế Bar ${t.seqNo}` : t.code}?`}
        description="Bàn trở lại bình thường: nhận khách, đặt bàn và bật/tắt sơ cua như mọi bàn khác. Thao tác được ghi vào nhật ký."
        confirmLabel="Mở lại phục vụ"
        destructive={false}
        reasons={TABLE_ACTIVE_REASONS}
        requireNoteFor="OTHER"
        onConfirm={async (reason, note) => {
          const formatted = formatServiceReason(reason, note)
          if (!formatted) return
          await a.reopenService(t, formatted)
        }}
      />
    </>
  )
}

/**
 * Các phiên KHÁC của bàn (feedback 04/12/2026) — bản cho điện thoại, giống hệt khối
 * cùng tên trong `table-detail.tsx`. Ô bàn và phần thao tác chỉ nói về MỘT phiên
 * (phiên đang sử dụng, hoặc phiên đến sớm nhất), nên nếu không liệt kê ra đây thì
 * khách của phiên còn lại biến mất khỏi màn hình bàn.
 *
 * Chốt 05/12/2026 (a Hưng): check-in phiên khác bấm được ngay tại đây; huỷ và sửa vẫn ở sổ booking.
 */
/**
 * a Hưng chốt 05/12/2026: góc phải cửa sổ bàn, cạnh nút đóng, có các ô tròn phiên để Lễ tân
 * thấy trạng thái các phiên của bàn. 14/12/2026 (tối đa 5 phiên): chỉ hiện phiên đã có khách và một ô
 * trống kế tiếp để đặt (`visibleSessionNumbers`), không còn đủ mọi số. Nền và viền mỗi ô lấy đúng màu trạng thái của phiên đó
 * trên sơ đồ (Chưa đặt, Đã đặt, Sắp tới, Đang dùng, Tới muộn…); phiên đang mở có vòng nhấn.
 *
 * Đề xuất Lễ tân 05/12/2026 (a Hưng duyệt): bấm vào số phiên thì chuyển sang cửa sổ đặt bàn của
 * phiên đó — phiên trống mở form "Đặt bàn" đã chọn sẵn bàn và phiên; phiên đã có booking mở
 * booking đó. Phiên đang hiện (hoặc khách đang ngồi, không có booking) thì không làm gì.
 */
/** Mở booking của một phiên: sửa nếu được quyền, không thì xem chi tiết. */
function openSessionBooking(m: ReturnType<typeof useM>, session: TableSessionView) {
  if (!session.reservationId) return
  const target = m.reservations?.find((x) => x.id === session.reservationId)
  const bd = target?.businessDate ?? m.businessDate
  if (target && m.can("reservation.update")) m.openBookingEdit(session.reservationId, bd)
  else m.openDetail(session.reservationId, bd)
}

function SessionDots({
  sessions,
  shownSessionNo,
  canBookEmpty,
  onBookEmpty,
  onFocusSession,
  onOpenBooking,
}: {
  sessions?: TableSessionView[]
  shownSessionNo?: SessionNo
  canBookEmpty: boolean
  onBookEmpty: (sessionNo: SessionNo) => void
  onFocusSession: (sessionNo: SessionNo) => void
  onOpenBooking: (session: TableSessionView) => void
}) {
  return (
    <div className="mt-1.5 flex shrink-0 items-center gap-1" role="group" aria-label="Các phiên của bàn">
      {visibleSessionNumbers(sessions, canBookEmpty).map((sessionNo) => {
        const session = sessions?.find((item) => item.sessionNo === sessionNo)
        const state: TableLiveState = session?.state ?? "free"
        const meta = STATE_META[state]
        const shown = session !== undefined && session.sessionNo === shownSessionNo
        const action = sessionDotAction(session, shownSessionNo, canBookEmpty)
        const label = `Phiên ${sessionNo}: ${session ? meta.label : "Chưa đặt"}`
        const hint =
          action === "book"
            ? " — bấm để đặt bàn phiên này"
            : action === "focus"
              ? " — bấm để xem phiên này"
              : action === "open"
                ? " — bấm để mở booking"
                : ""
        return (
          <button
            key={sessionNo}
            type="button"
            aria-label={label + hint}
            title={label + hint}
            aria-pressed={shown}
            data-session-no={sessionNo}
            data-session-state={state}
            disabled={!action}
            onClick={() => {
              if (action === "book") onBookEmpty(sessionNo)
              else if (action === "focus") onFocusSession(sessionNo)
              else if (action === "open" && session) onOpenBooking(session)
            }}
            className={cn(
              "tnum grid size-7 place-items-center rounded-full border-2 text-[13px] leading-none font-bold",
              action && "gm-press cursor-pointer",
              shown && "ring-2 ring-tx-strong/70 ring-offset-1 ring-offset-surface-1",
            )}
            style={{ background: meta.tint, borderColor: meta.color, color: session ? meta.ink : "var(--text-muted)" }}
          >
            {sessionNo}
          </button>
        )
      })}
    </div>
  )
}

function OtherSessions({ sessions, shownSessionNo }: { sessions?: TableSessionView[]; shownSessionNo?: SessionNo }) {
  const a = useMobileActions()
  const others = (sessions ?? []).filter((session) => session.sessionNo !== shownSessionNo)
  if (others.length === 0) return null
  return (
    <section className="flex flex-col gap-1.5" aria-label="Phiên khác của bàn">
      <span className="text-[13px] font-medium text-tx-2">Phiên khác trong tối nay</span>
      {[...others]
        .sort((left, right) => left.sessionNo - right.sessionNo)
        .map((session) => (
          <div
            key={session.sessionNo}
            className="flex items-center gap-2 rounded-xl border border-border/75 bg-surface-2/80 px-3 py-2 text-[13px]"
          >
            <span className="tnum shrink-0 rounded-md border px-1.5 font-semibold">{session.sessionNo}</span>
            <span className="min-w-0 flex-1 truncate font-medium text-tx-strong">{session.displayName}</span>
            <span className="tnum shrink-0 text-[var(--text-muted)]">
              {guestCountText(session)} · {fmtTime(session.arrivalAt)}
            </span>
            {sessionCheckInBlock(session, sessions) === null ? (
              <button
                type="button"
                onClick={() => a.checkInSession(session)}
                disabled={a.pending}
                aria-label={`Check-in phiên ${session.sessionNo}`}
                className="gm-press shrink-0 rounded-lg border border-border bg-surface-1 px-2.5 py-1 text-[12.5px] font-semibold text-tx-strong disabled:pointer-events-none disabled:opacity-45"
              >
                Check-in
              </button>
            ) : null}
          </div>
        ))}
    </section>
  )
}

type ReportChrome = (corner: PlanChromeCorner, size: { width: number; height: number }) => void

/** Khoảng cách từ viền tường tới cụm nút nổi (`top-1.5`, `left-1.5`…), px. */
const PLAN_CHROME_INSET = 6

/** Kích thước trước khi co: `offsetWidth/Height` không bị `transform: scale` ảnh hưởng. */
function useNaturalSize(ref: RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 })
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const measure = () =>
      setSize((prev) =>
        prev.width === node.offsetWidth && prev.height === node.offsetHeight
          ? prev
          : { width: node.offsetWidth, height: node.offsetHeight },
      )
    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [ref])
  return size
}

/**
 * Báo vùng nút THẬT SỰ chiếm: lề tới tường + kích thước sau khi co. 23/12/2026: trước đây cộng dư thêm
 * một lề ở phía trong, ăn mất đúng khe cột nút đã chừa cho nhãn cụm (G11 của ghế 20+21, G08–G10 MID9).
 */
function useReportChrome(corner: PlanChromeCorner, width: number, height: number, scale: number, report: ReportChrome) {
  const w = width > 0 ? Math.ceil(width * scale + PLAN_CHROME_INSET) : 0
  const h = height > 0 ? Math.ceil(height * scale + PLAN_CHROME_INSET) : 0
  useEffect(() => report(corner, { width: w, height: h }), [corner, w, h, report])
}

/** Cụm nút nổi ở một góc sơ đồ, tự báo kích thước để mã cụm bàn né. */
function PlanCorner({
  corner,
  scale,
  onFootprint,
  className,
  children,
}: {
  corner: PlanChromeCorner
  scale: number
  onFootprint: ReportChrome
  className: string
  children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const { width, height } = useNaturalSize(ref)
  useReportChrome(corner, width, height, scale, onFootprint)
  return (
    <div
      ref={ref}
      className={cn("pointer-events-auto absolute z-10 flex scale-[var(--plan-ui-scale)]", className)}
    >
      {children}
    </div>
  )
}

/**
 * Cột nút nổi bên phải sơ đồ. Co theo bề ngang như các nút khác (`baseScale`), và co THÊM nếu chiều
 * cao thật của cột không vừa khoảng trống phía trên dải ghế bên dưới (13/12/2026: nút − đè G13 trên
 * Android mở trong Chrome). Đo `offsetHeight` vì nó không bị `transform: scale` ảnh hưởng.
 */
const RIGHT_COLUMN_OBSTACLES = [
  ...(BAR_GUEST_LIST_BOUNDS ? [BAR_GUEST_LIST_BOUNDS] : []),
  // 17/12/2026: bỏ vật cản "nhãn nhóm ghế bar" của MID9 — dải ghế đã hẹp lại, nhãn G0x nằm giữa dải
  // ghế và dọc nút nên không còn chặn chiều cao cột nút.
]

function RightPlanColumn({
  tables,
  rect,
  baseScale,
  children,
  onFootprint,
}: {
  tables: readonly TableView[]
  rect: { width: number; height: number }
  baseScale: number
  children: ReactNode
  /** Báo kích thước thật (sau khi co) để mã cụm bàn né cột nút. */
  onFootprint: ReportChrome
}) {
  const ref = useRef<HTMLDivElement>(null)
  const { width: naturalWidth, height: naturalHeight } = useNaturalSize(ref)
  const inset = PLAN_CHROME_INSET
  // Khung "Khách quầy bar" cũng nằm dưới cột (MID9: kéo từ đầu quầy tới tường phải).
  const room = rightColumnRoomPx(tables, rect, 36 * baseScale, inset, RIGHT_COLUMN_OBSTACLES) - inset
  const fitScale = naturalHeight > 0 && Number.isFinite(room) ? room / naturalHeight : Infinity
  const scale = Math.max(PLAN_UI_MIN_FIT_SCALE, Math.min(baseScale, fitScale))
  useReportChrome("top-right", naturalWidth, naturalHeight, scale, onFootprint)
  return (
    <div
      ref={ref}
      data-testid="plan-right-column"
      className="pointer-events-auto absolute top-1.5 right-1.5 flex origin-top-right flex-col items-end gap-1.5"
      style={{ transform: `scale(${scale})` }}
    >
      {children}
    </div>
  )
}


/**
 * 17/12/2026: nhóm + / Đếm khách / − trong dock. Bấm + hoặc − thì ô số khách nảy lên, loé viền
 * xanh / đỏ và một nhãn "+1" / "−1" bay ra bên trái, để người mới nhìn là hiểu nút này cộng / trừ khách.
 * Vẽ thẳng bằng DOM (gắn vào body) vì lớp nút nổi được dựng lại mỗi lần sơ đồ vẽ lại; không đổi logic đếm.
 */
function playCountFx(group: Element, delta: 1 | -1) {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return
  const toggle = group.querySelector<HTMLElement>('[data-testid="guest-count-toggle"]')
  if (!toggle) return
  const color = delta > 0 ? "var(--st-seated)" : "var(--st-late)"
  toggle.animate(
    [
      { transform: "scale(1)", boxShadow: `0 0 0 0 color-mix(in oklab, ${color} 70%, transparent)` },
      { transform: "scale(1.25)", offset: 0.3 },
      { transform: "scale(0.95)", offset: 0.6 },
      { transform: "scale(1)", boxShadow: "0 0 0 10px transparent" },
    ],
    { duration: 520, easing: "ease-out" },
  )
  const r = toggle.getBoundingClientRect()
  const pill = document.createElement("span")
  pill.textContent = delta > 0 ? "+1" : "−1"
  pill.setAttribute("aria-hidden", "true")
  pill.className = `gm-count-fly ${delta > 0 ? "gm-count-fly-plus" : "gm-count-fly-minus"}`
  pill.style.top = `${r.top + r.height / 2}px`
  pill.style.right = `${window.innerWidth - r.left + 10}px`
  document.body.appendChild(pill)
  pill.addEventListener("animationend", () => pill.remove(), { once: true })
  window.setTimeout(() => pill.remove(), 8000)
}

function GuestCountDockGroup({ children }: { children: ReactNode }) {
  return (
    <div
      className="relative flex flex-col items-center gap-1"
      onClickCapture={(event) => {
        const button = event.target instanceof Element ? event.target.closest("[data-guest-count-step]") : null
        if (!button || (button as HTMLButtonElement).disabled) return
        playCountFx(event.currentTarget, button.getAttribute("aria-label")?.startsWith("Thêm") ? 1 : -1)
      }}
    >
      {children}
    </div>
  )
}
