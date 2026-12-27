import { ReferrerBadges } from "@/components/referrer-picker"
import { claimHasShareholder } from "@/domain/referrers"
import {
  AlarmClock,
  Armchair,
  ArrowLeft,
  ArrowRightLeft,
  Ban,
  BadgeCheck,
  CalendarCheck,
  CalendarClock,
  CalendarPlus,
  Check,
  ChevronRight,
  CircleDollarSign,
  Clock3,
  Crown,
  DoorOpen,
  Footprints,
  History,
  Hourglass,
  Info,
  ListOrdered,
  LogIn,
  MapPin,
  MessageCircle,
  MoreHorizontal,
  Phone,
  StickyNote,
  Tag,
  TriangleAlert,
  UserPlus,
  Users,
  XCircle,
} from "lucide-react"
import { useMemo, useState } from "react"
import { useNavigate } from "react-router"
import {
  Fact,
  GroupSymbolIcon,
  GuardedButton,
  GuestAvatar,
  MaskedPhone,
  SectionTitle,
  TableCodes,
} from "@/components/common"
import { ConfirmAction } from "@/components/dialogs"
import { PurgeEntryButton } from "@/components/purge-entry"
import { GuestMixInput, GuestMixLine } from "@/components/guest-mix-input"
import { StateChip } from "@/components/status"
import { STATE_META } from "@/components/status-meta"
import { groupCode, groupDisplayName, sessionCheckInBlock } from "./floor-visual-rules"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import {
  CANCEL_REASONS,
  HOLD_RELEASE_LABEL,
  ORIGIN_LABEL,
  RELEASE_REASON_LABEL,
  SOURCE_LABEL,
  type AllocationReleaseReason,
  type BookingSourceCode,
  type HoldReleaseReason,
  type VisitOrigin,
  type ReservationCloseReason,
} from "@/domain/enums"
import { GUESTS_REQUIRED_TEXT, guestCountText, guestMixTotal, newGuestMix, type EditedGuests } from "@/domain/guest-mix"
import { ClaimEntryActions, UnlinkedBadge } from "@/components/entry-actions"
import { CustomerSuggestions } from "@/components/customer-suggestions"
import { useCustomerLink } from "@/hooks/use-customer-link"
import type { ClaimView, SessionNo, TableSessionView, TableView, WaitlistEntryView } from "@/domain/models"
import { tableLabel } from "@/domain/venue-layout"
import { symbolByNo } from "@/domain/symbols"
import { useAction } from "@/hooks/use-action"
import {
  useBusinessShift,
  useNow,
  useReservations,
  useTableHistory,
  useVenueSettings,
  useWaitlist,
} from "@/hooks/use-data"
import { useIdempotencyKey } from "@/hooks/use-idempotency-key"
import { isPlausibleVnPhone } from "@/lib/text"
import { businessDateOf, fmtCountdown, fmtElapsed, fmtTime, shiftHour } from "@/lib/time"
import { cn } from "@/lib/utils"
import { api } from "@/services"
import { useCan, useSession } from "@/state/session"
import { useUi } from "@/state/ui"
import { LayoutActions } from "./layout-merge-controls"
import { clusterMembersForDisplay, groupForClaim, layoutMembers } from "./layout-merge"
import { SpareButton } from "./spare-button"
import { CapacityWarning } from "./capacity-warning"
import { GuestCountDialog } from "./floor-dialogs"
import { claimCallTarget } from "@/domain/call-target"
import { tableHistoryConnected } from "@/services/connected"
import { CallCustomerControl } from "../bookings/call-customer"
import { CallHistory } from "../bookings/call-history"
import type { FloorModel } from "./use-floor-model"
import { startClaimMovePick } from "./claim-move-pick"
import { useHeldOrderActions } from "../mobile/actions"
import { TABLE_ACTIVE_REASONS, TABLE_OOS_REASONS } from "./table-service-reasons"

const HOLD_REASONS = (
  ["CUSTOMER_NO_SHOW", "CUSTOMER_CANCELLED", "STAFF_REASSIGNED", "ENTRY_ERROR", "OTHER"] as HoldReleaseReason[]
).map((value) => ({
  value,
  label: HOLD_RELEASE_LABEL[value],
}))

export function TableDetail({ tableId, model, onBack }: { tableId: number; model: FloorModel; onBack: () => void }) {
  const t = model.byId.get(tableId)
  const fs = model.states.get(tableId)
  const now = useNow(1000)
  const bd = model.floor?.businessDate ?? ""
  const history = useTableHistory(tableHistoryConnected ? tableId : null, bd)
  const waitlist = useWaitlist(bd)
  // Chốt 05/12/2026: bàn ngưng phục vụ là việc của sàn, không phải cấu hình quán, nên Lễ tân
  // cũng mở lại được. Quyền riêng `table.service_status` (migration 0053), không phải
  // `venue.configure` — Lễ tân vẫn không đụng tới cấu hình quán.
  const canSetService = useCan("table.service_status")
  const receptionist = useSession((s) => s.user.role === "RECEPTIONIST")
  const { run } = useAction()
  const [oosOpen, setOosOpen] = useState(false)
  const [activeOpen, setActiveOpen] = useState(false)

  if (!t) return null
  const state = fs?.state ?? "free"
  const claim = fs?.claim ?? null
  const linkedEntry = waitlist.data?.find(
    (e) =>
      e.status === "HOLD_ACTIVE" &&
      (e.id === claim?.waitlistEntryId || (!!claim?.reservationId && e.reservationId === claim.reservationId)),
  )
  const zone = model.catalog?.zones.find((z) => z.id === t.zoneId)
  const memberIds = clusterMembersForDisplay(model, tableId, claim?.tableIds)
  const isGroup = memberIds.length > 1
  const memberTables = memberIds.map((id) => model.byId.get(id)).filter((x): x is TableView => !!x)
  const group = groupForClaim(model, tableId, claim)
  const groupName = isGroup ? groupDisplayName(memberTables, group) : ""
  const title = isGroup ? `Bàn ${groupName}` : t.kind === "BAR_SEAT" ? `Ghế Bar ${t.seqNo}` : `Bàn ${tableLabel(t.code)}`
  const totalCapacity = memberTables.reduce((sum, m) => sum + m.capacity, 0)

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
        <Button variant="ghost" size="sm" onClick={onBack} className="-ml-1 text-muted-foreground">
          <ArrowLeft /> Ca tối nay
        </Button>
        {canSetService ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label="Tùy chọn bàn">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {t.status === "ACTIVE" ? (
                <DropdownMenuItem
                  disabled={!!claim}
                  title={claim ? "Bàn đang có khách hoặc đang được giữ." : undefined}
                  onSelect={() => setOosOpen(true)}
                >
                  <Ban /> Ngưng phục vụ
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onSelect={() => setActiveOpen(true)}>
                  <Check /> Mở lại phục vụ
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 scrollbar-thin overflow-y-auto">
        <header className="flex items-start justify-between gap-3 px-4 pt-4 pb-4">
          <div className="min-w-0">
            <h2 className="text-[26px] leading-none font-bold tracking-[-0.022em] text-foreground">
              {isGroup ? `Bàn ${groupName}` : t.kind === "BAR_SEAT" ? `Bar ${t.seqNo}` : t.code}
            </h2>
            {isGroup ? (
              <p className="mt-1 text-sm text-muted-foreground">
                Trạng thái: <strong className="font-semibold text-foreground">{STATE_META[state].label}</strong> · ghép{" "}
                {memberIds.length} bàn
              </p>
            ) : null}
            <p className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="size-3.5 text-subtle" aria-hidden />
                {zone?.name}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Users className="size-3.5 text-subtle" aria-hidden />
                {totalCapacity} chỗ
              </span>
              {t.isSpare ? (
                <span className="rounded-full border border-dashed border-border px-2 py-0.5 text-xs">sơ cua</span>
              ) : null}
              {zone?.isWaitingArea ? (
                <span className="rounded-full border border-dashed border-border px-2 py-0.5 text-xs">khu chờ</span>
              ) : null}
            </p>
          </div>
          <StateChip state={state}>
            {isGroup ? `${STATE_META[state].label} - ghép ${memberIds.length} bàn` : undefined}
          </StateChip>
        </header>

        <div className="grid gap-5 px-4 pb-6">
          <OtherSessions sessions={fs?.sessions} shownSessionNo={claim?.sessionNo} />
          <LayoutActions model={model} tableId={tableId} />
          {t ? <SpareButton table={t} state={state} hasClaim={Boolean(claim)} inGroup={isGroup} /> : null}
          {claim?.kind === "visit" ? <SeatedSection tableId={tableId} claim={claim} model={model} now={now} /> : null}
          {claim?.kind === "reservation" && !linkedEntry ? (
            <ReservationSection tableId={tableId} claim={claim} model={model} now={now} />
          ) : null}
          {claim?.kind === "waitlist_hold" || (claim?.kind === "reservation" && linkedEntry) ? (
            <HoldSection tableId={tableId} claim={claim} model={model} now={now} />
          ) : null}
          {!claim && (state === "free" || state === "spare") && receptionist ? (
            <div className="grid gap-2">
              <GuardedButton
                permission="reservation.create"
                disabledReason={!zone?.isBookable || t.isSpare ? "Bàn không nhận đặt trước." : undefined}
                onClick={() =>
                  useUi.getState().openBooking({
                    tableIds: layoutMembers(model, tableId),
                    date: model.floor?.businessDate,
                    party: layoutMembers(model, tableId).reduce((n, id) => n + (model.byId.get(id)?.capacity ?? 0), 0),
                  })
                }
              >
                <CalendarPlus /> Đặt bàn
              </GuardedButton>
              <GuardedButton
                permission="visit.walkin"
                variant="outline"
                onClick={() => useUi.getState().openWalkIn(layoutMembers(model, tableId))}
              >
                <UserPlus /> Walk-in
              </GuardedButton>
            </div>
          ) : !claim && (state === "free" || state === "spare") ? (
            <FreeSection
              // Mỗi bàn một form: đổi bàn thì số khách, tên và SĐT đang gõ không đi theo.
              key={tableId}
              tableId={tableId}
              model={model}
              title={title}
              waitingArea={!!zone?.isWaitingArea}
              spare={t.isSpare}
            />
          ) : null}
          {state === "oos" ? (
            <Note icon={Ban}>Ngưng phục vụ. {canSetService ? "Mở lại ở menu ⋯." : "Chủ quán mở lại được."}</Note>
          ) : null}

          {tableHistoryConnected ? (
            <section className="grid gap-2.5">
              <SectionTitle>Lịch sử tối nay</SectionTitle>
              {history.isLoading ? (
                <Skeleton className="h-16" />
              ) : history.data && history.data.length ? (
                <ol className="grid gap-3">
                  {history.data.map((h) => {
                    const Icon =
                      h.kind === "USAGE" ? Armchair : h.holdKind === "WAITLIST_OFFER" ? Hourglass : CalendarClock
                    const tone = h.kind === "USAGE" ? "seated" : "reserved"
                    return (
                      <li key={h.allocationId} className="flex gap-3">
                        <span
                          className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full"
                          style={
                            h.releasedAt
                              ? undefined
                              : { color: `var(--st-${tone}-ink)`, background: `var(--st-${tone}-tint)` }
                          }
                        >
                          <Icon className={cn("size-3.5", h.releasedAt && "text-subtle")} aria-hidden />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-1.5 text-sm">
                            <span className="tnum text-muted-foreground">{fmtTime(h.startsAt)}</span>
                            {h.symbolNo ? <GroupSymbolIcon no={h.symbolNo} size={11} /> : null}
                            <span className={cn("truncate", h.releasedAt && "text-muted-foreground")}>
                              {h.name}
                              {h.partySize ? ` · ${h.partySize}` : ""}
                            </span>
                          </span>
                          {h.releasedAt ? (
                            <span className="block text-xs text-subtle">
                              <span className="tnum">{fmtTime(h.releasedAt)}</span> ·{" "}
                              {RELEASE_REASON_LABEL[h.releaseReason as AllocationReleaseReason] ?? h.releaseReason}
                            </span>
                          ) : null}
                        </span>
                      </li>
                    )
                  })}
                </ol>
              ) : (
                <p className="flex items-center gap-2 text-sm text-subtle">
                  <History className="size-4" aria-hidden /> Chưa có lượt nào trong ca
                </p>
              )}
            </section>
          ) : null}
        </div>
      </div>
      <ConfirmAction
        open={oosOpen}
        onOpenChange={setOosOpen}
        title={`Ngưng phục vụ ${title}?`}
        description="Bàn sẽ chuyển sang trạng thái ngưng phục vụ và không thể gán khách hoặc check-in. Thao tác được ghi vào nhật ký."
        confirmLabel="Ngưng phục vụ"
        destructive
        reasons={TABLE_OOS_REASONS}
        requireNoteFor="OTHER"
        onConfirm={async (reason, note) => {
          const formattedReason =
            reason === "OTHER" ? note.trim() : note.trim() ? `${reason}: ${note.trim()}` : (reason ?? "")
          if (!formattedReason) return
          await run(() =>
            api.setTableStatus(t.id, t.version, {
              status: "OUT_OF_SERVICE",
              reason: formattedReason,
            }),
          )
        }}
      />
      <ConfirmAction
        open={activeOpen}
        onOpenChange={setActiveOpen}
        title={`Mở lại phục vụ ${title}?`}
        description="Bàn sẽ chuyển sang trạng thái hoạt động bình thường và sẵn sàng phục vụ khách. Thao tác được ghi vào nhật ký."
        confirmLabel="Mở lại phục vụ"
        destructive={false}
        reasons={TABLE_ACTIVE_REASONS}
        requireNoteFor="OTHER"
        onConfirm={async (reason, note) => {
          const formattedReason =
            reason === "OTHER" ? note.trim() : note.trim() ? `${reason}: ${note.trim()}` : (reason ?? "")
          if (!formattedReason) return
          await run(() =>
            api.setTableStatus(t.id, t.version, {
              status: "ACTIVE",
              reason: formattedReason,
            }),
          )
        }}
      />
    </div>
  )
}

/* ---------------- sections ---------------- */

const ORIGIN_ICON: Record<VisitOrigin, typeof CalendarCheck> = {
  RESERVATION: CalendarCheck,
  WALK_IN: Footprints,
  WAITLIST: ListOrdered,
}

const SOURCE_ICON: Partial<Record<BookingSourceCode, typeof Phone>> = {
  HOTLINE: Phone,
  FANPAGE: MessageCircle,
  ZALO: MessageCircle,
  SOCIAL: MessageCircle,
  SHAREHOLDER: Crown,
  STAFF: BadgeCheck,
}

function Note({
  icon: Icon,
  children,
  tone,
}: {
  icon: typeof Info
  children: React.ReactNode
  tone?: "late" | "noshow"
}) {
  return (
    <p
      className={cn("flex gap-2.5 rounded-xl border p-3 text-sm", tone ? "" : "border-dashed text-muted-foreground")}
      style={
        tone
          ? {
              borderColor: `color-mix(in oklch, var(--st-${tone}) 45%, transparent)`,
              background: `var(--st-${tone}-tint)`,
            }
          : undefined
      }
    >
      <Icon
        className="mt-0.5 size-4 shrink-0"
        style={tone ? { color: `var(--st-${tone}-ink)` } : undefined}
        aria-hidden
      />
      <span className="min-w-0">{children}</span>
    </p>
  )
}

function ClaimCard({ claim, children, model }: { claim: ClaimView; children?: React.ReactNode; model: FloorModel }) {
  const sym = symbolByNo(claim.symbolNo)
  const flags = claim.flags ?? []
  const displayCode = claim.groupDisplayCode ?? groupCode(claim.symbolNo)
  return (
    <div
      className={cn(
        "grid gap-4 rounded-xl border border-border bg-surface-1 p-4 shadow-xs",
        claimHasShareholder(claim) && "border-[var(--gold)] shadow-[0_0_0_1px_var(--gold),0_0_14px_-4px_var(--gold)]",
      )}
    >
      {/* 20/12/2026: tên cổ đông là dòng đầu của khung, trên tên khách. */}
      <ReferrerBadges referrers={claim.referrers} className="-mb-1" />
      <div className="flex items-center gap-3">
        <GuestAvatar name={claim.displayName} size={40} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold">{claim.displayName}</p>
          <MaskedPhone last3={claim.phoneLast3} />
          <GuestMixLine mix={claim.guestMix} />
          {claim.customerId === null ? <UnlinkedBadge className="mt-1" /> : null}
        </div>
        <span
          className="tnum inline-flex h-9 items-center gap-1.5 rounded-full bg-surface-2 px-3 text-base font-semibold"
          aria-label={`${claim.partySize} khách`}
        >
          <Users className="size-4 text-muted-foreground" aria-hidden />
          {claim.partySize}
        </span>
      </div>
      {flags.length || displayCode ? (
        <div className="flex flex-wrap gap-1.5 text-xs">
          {flags.includes("RETURNING") ? (
            <span className="rounded-full border px-2 py-1">O · Đã từng đặt bàn</span>
          ) : null}
          {flags.includes("NEW") ? <span className="rounded-full border px-2 py-1">N · Chưa từng đặt bàn</span> : null}
          {displayCode ? (
            <span className="rounded-full border px-2 py-1 font-semibold">
              Nhóm {displayCode} · {claim.tableIds.map((id) => model.label(id)).join(" + ")}
            </span>
          ) : null}
        </div>
      ) : null}
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 border-t pt-3.5">
        <Fact icon={Armchair} label="Bàn">
          <span title={sym ? `Ký hiệu ghép: ${sym.name}` : undefined}>
            <TableCodes codes={claim.tableIds.map((id) => model.label(id))} symbolNo={claim.symbolNo} />
          </span>
        </Fact>
        {children}
      </dl>
      {claim.note ? (
        <p className="flex gap-2 rounded-lg bg-surface-2 px-3 py-2 text-sm text-muted-foreground">
          <StickyNote className="mt-0.5 size-4 shrink-0 text-subtle" aria-hidden />
          {claim.note}
        </p>
      ) : null}
      <ClaimEntryActions
        claim={claim}
        capacity={claim.tableIds.reduce((sum, id) => sum + (model.byId.get(id)?.capacity ?? 0), 0)}
      />
    </div>
  )
}

function usePickActions(_tableId: number, claim: ClaimView, model: FloorModel) {
  const { run } = useAction()
  return { move: () => startClaimMovePick(claim, model, run) }
}

function SeatedSection({
  tableId,
  claim,
  model,
  now,
}: {
  tableId: number
  claim: ClaimView
  model: FloorModel
  now: Date
}) {
  const { run } = useAction()
  const pick = usePickActions(tableId, claim, model)
  const callTarget = claimCallTarget(claim)
  const [endOpen, setEndOpen] = useState(false)
  const ui = useUi()
  const stale = model.states.get(tableId)?.staleFromPreviousDay
  return (
    <>
      <ClaimCard claim={claim} model={model}>
        <Fact icon={Clock3} label="Bắt đầu">
          <span className="tnum">{fmtTime(claim.startsAt)}</span>
          <span className="text-muted-foreground"> · {fmtElapsed(now.getTime() - claim.startsAt.getTime())}</span>
        </Fact>
        {claim.origin ? (
          <Fact icon={ORIGIN_ICON[claim.origin]} label="Nguồn">
            {ORIGIN_LABEL[claim.origin]}
          </Fact>
        ) : null}
        <Fact icon={CircleDollarSign} label="Thanh toán">
          <span className={claim.paid ? "text-st-seated-ink" : "text-muted-foreground"}>
            {claim.paid ? "Đã thanh toán" : "Chưa thanh toán"}
          </span>
        </Fact>
      </ClaimCard>
      {stale ? (
        <Note icon={TriangleAlert} tone="late">
          Chưa nhả từ ngày trước. Nhả bàn nếu khách đã rời.
        </Note>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        {/* Khách đã ngồi vẫn phải gọi được: đồ bỏ quên, thiếu người trong nhóm,
            cần dọn bàn. Chỉ hiện khi lượt ghé còn giữ booking để ghi log. */}
        {callTarget ? (
          <>
            <CallCustomerControl
              target={callTarget}
              canCall={claim.canCall === true || claim.phoneLast3 !== null}
              className="col-span-2"
            />
            <CallHistory target={callTarget} className="col-span-2" />
          </>
        ) : null}
        <GuardedButton permission="visit.move" variant="outline" onClick={pick.move}>
          <ArrowRightLeft /> Đổi bàn
        </GuardedButton>

        {!claim.paid ? (
          <GuardedButton
            permission="visit.mark_paid"
            variant="outline"
            disabledReason={api.mode === "http" ? "Backend v1 chưa hỗ trợ xác nhận thanh toán." : undefined}
            onClick={() => run(() => api.markPaid(claim.visitId!, claim.version))}
          >
            <CircleDollarSign /> Đã thanh toán
          </GuardedButton>
        ) : null}
        <GuardedButton
          permission="visit.end"
          variant="outline"
          className="col-span-2 border-destructive/50 text-destructive hover:bg-destructive/10"
          onClick={() => setEndOpen(true)}
        >
          <DoorOpen /> Nhả bàn (khách rời)
        </GuardedButton>
        {/* Khách còn ngồi từ ngày trước thì chỉ Nhả bàn. */}
        {claim.visitId !== null && !stale ? (
          <PurgeEntryButton
            target={{ kind: "visit", id: claim.visitId, version: claim.version }}
            businessDate={model.floor?.businessDate}
            onPurged={() => ui.selectTable(null)}
            className="col-span-2"
          />
        ) : null}
      </div>
      <ConfirmAction
        open={endOpen}
        onOpenChange={setEndOpen}
        title={`Nhả ${claim.tableIds.map((id) => model.label(id)).join(" + ")}?`}
        description={
          <>
            Kết thúc lượt ghé của <b className="text-foreground">{claim.displayName}</b> ({claim.partySize} khách). Bàn
            chuyển về trống. Có thể hoàn tác nếu chưa ai dùng bàn.
          </>
        }
        confirmLabel="Nhả bàn"
        secondary={
          claim.visitId !== null && !stale ? (
            <PurgeEntryButton
              target={{ kind: "visit", id: claim.visitId, version: claim.version }}
              businessDate={model.floor?.businessDate}
              onPurged={() => ui.selectTable(null)}
            />
          ) : null
        }
        onConfirm={async () => {
          // Keep the table detail open. After the floor query refreshes, its claim
          // may now point at the next reserved session (for example session 2).
          await run(() => api.endVisit(claim.visitId!, claim.version))
        }}
      />
    </>
  )
}

function ReservationSection({
  tableId,
  claim,
  model,
  now,
}: {
  tableId: number
  claim: ClaimView
  model: FloorModel
  now: Date
}) {
  const { run, pending } = useAction()
  const pick = usePickActions(tableId, claim, model)
  const callTarget = claimCallTarget(claim)
  const [checkInOpen, setCheckInOpen] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)
  const ui = useUi()
  const venue = model.catalog?.venue
  const settings = useVenueSettings()
  // TU-38: mốc cắt ca lấy từ cấu hình địa điểm, không mặc định 05:00.
  const shiftCutoff = shiftHour(useBusinessShift().cutoffLocal)
  const noShowMinutes = settings.data?.noShowMinutes ?? venue?.noShowWarningMinutes ?? 30
  const canConfirmLate =
    model.floor?.businessDate === businessDateOf(now, shiftCutoff) &&
    now.getTime() >= claim.startsAt.getTime() &&
    claim.minutesLate < noShowMinutes &&
    !claim.lateConfirmedAt
  const today = claim.startsAt.getTime() - now.getTime() < 12 * 3600_000
  return (
    <>
      <ClaimCard claim={claim} model={model}>
        <Fact icon={Clock3} label="Giờ đến">
          Hẹn <span className="tnum">{fmtTime(claim.startsAt)}</span>
        </Fact>
        {claim.sourceCode ? (
          <Fact icon={SOURCE_ICON[claim.sourceCode] ?? Tag} label="Nguồn">
            {SOURCE_LABEL[claim.sourceCode]}
          </Fact>
        ) : null}
      </ClaimCard>
      {claim.warning ? (
        <div role="status">
          <Note icon={AlarmClock} tone="noshow">
            <span className="font-semibold" style={{ color: STATE_META.noshow.ink }}>
              Tới muộn · trễ {claim.minutesLate}'
            </span>
            <span className="block text-muted-foreground">Chỉ cảnh báo, bàn vẫn giữ.</span>
          </Note>
        </div>
      ) : null}
      {claim.lateConfirmedAt ? (
        <Note icon={BadgeCheck} tone="late">
          <span className="font-semibold" style={{ color: STATE_META.late_confirmed.ink }}>
            Khách đã báo sẽ tới muộn
          </span>
          <span className="block text-muted-foreground">Bàn vẫn được giữ; có thể check-in khi khách đến.</span>
        </Note>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        {callTarget ? (
          <>
            <CallCustomerControl
              target={callTarget}
              canCall={claim.canCall === true || claim.phoneLast3 !== null}
              className="col-span-2"
            />
            <CallHistory target={callTarget} className="col-span-2" />
          </>
        ) : null}
        <GuardedButton
          permission="visit.checkin"
          size="lg"
          className="col-span-2"
          disabled={!today}
          aria-label={`Check-in ${claim.tableIds.map((id) => model.label(id)).join(" + ")}`}
          onClick={() => setCheckInOpen(true)}
        >
          <LogIn /> Check-in
        </GuardedButton>
        <GuardedButton permission="table.assign" variant="outline" onClick={pick.move}>
          <ArrowRightLeft /> Đổi bàn
        </GuardedButton>
        <GuardedButton
          permission="reservation.update"
          variant="outline"
          disabledReason={
            pending
              ? "Đang ghi nhận..."
              : canConfirmLate
                ? null
                : claim.lateConfirmedAt
                  ? "Đã ghi nhận khách tới muộn"
                  : "Chỉ bật sau giờ hẹn và trước ngưỡng trễ 30 phút"
          }
          onClick={() => run(() => api.confirmLate(claim.reservationId!, claim.version))}
        >
          <BadgeCheck /> Tới muộn
        </GuardedButton>
        <GuardedButton permission="reservation.cancel" variant="outline" onClick={() => setCancelOpen(true)}>
          <XCircle /> Hủy booking
        </GuardedButton>
      </div>
      <GuestCountDialog
        open={checkInOpen}
        onOpenChange={setCheckInOpen}
        title={`Check-in ${claim.displayName}`}
        description={
          <>
            Booking {fmtTime(claim.startsAt)} · {claim.tableIds.map((id) => model.label(id)).join(" + ")}
          </>
        }
        guests={claim}
        confirmLabel="Check-in"
        onConfirm={async ({ partySize, guestMix }) => {
          const r = await run(() =>
            api.checkIn({
              reservationId: claim.reservationId!,
              version: claim.version,
              guestCount: partySize,
              guestMix,
            }),
          )
          if (r) setCheckInOpen(false)
        }}
      />
      <ConfirmAction
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title="Hủy booking?"
        description={
          <>
            Booking của <b className="text-foreground">{claim.displayName}</b> lúc {fmtTime(claim.startsAt)}. Bàn đang
            giữ sẽ được nhả.
          </>
        }
        confirmLabel="Hủy booking"
        reasons={CANCEL_REASONS}
        requireNoteFor="OTHER"
        secondary={
          <PurgeEntryButton
            target={{ kind: "booking", id: claim.reservationId!, version: claim.version }}
            businessDate={model.floor?.businessDate}
            onPurged={() => ui.selectTable(null)}
          />
        }
        onConfirm={async (reason, note) => {
          const r = await run(() =>
            api.cancelReservation(claim.reservationId!, claim.version, reason as ReservationCloseReason, note),
          )
          if (r) ui.selectTable(null)
        }}
      />
    </>
  )
}

function HoldSection({
  tableId: _tableId,
  claim,
  model,
  now,
}: {
  tableId: number
  claim: ClaimView
  model: FloorModel
  now: Date
}) {
  const { run, pending } = useAction()
  const held = useHeldOrderActions(model)
  const callTarget = claimCallTarget(claim)
  const [seatOpen, setSeatOpen] = useState(false)
  const [arrival, setArrival] = useState<((guests: EditedGuests) => Promise<unknown>) | null>(null)
  const [statusOpen, setStatusOpen] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [releaseOpen, setReleaseOpen] = useState(false)
  const [entryOpen, setEntryOpen] = useState(false)
  const waitlist = useWaitlist(model.floor?.businessDate ?? "")
  const entry = waitlist.data?.find(
    (e) =>
      e.status === "HOLD_ACTIVE" &&
      (e.id === claim.waitlistEntryId || (!!claim.reservationId && e.reservationId === claim.reservationId)),
  )
  const reservations = useReservations(model.floor?.businessDate ?? "")
  const linkedRes = reservations.data?.find(
    (r) => r.id === claim.reservationId || (entry?.reservationId && r.id === entry.reservationId),
  )
  const policy = held.policy(entry, linkedRes)
  const ui = useUi()
  // TU-38: mốc cắt ca lấy từ cấu hình địa điểm, không mặc định 05:00.
  const shiftCutoff = shiftHour(useBusinessShift().cutoffLocal)
  const today = model.floor?.businessDate === businessDateOf(now, shiftCutoff)
  const venue = useVenueSettings().data
  const noShowMinutes = venue?.noShowMinutes ?? 30
  const overdue = !!claim.deadlineAt && now > claim.deadlineAt
  const canConfirmLate =
    today &&
    linkedRes &&
    policy.canLate &&
    !linkedRes.lateConfirmedAt &&
    now.getTime() >= linkedRes.expectedAt.getTime() &&
    linkedRes.minutesLate < noShowMinutes

  const onReassign = () => {
    const pick = held.picker(entry, linkedRes)
    if (pick) ui.startPick({ ...pick, intent: "assign" })
  }

  return (
    <>
      <ClaimCard claim={claim} model={model}>
        <Fact icon={Clock3} label="Khách xác nhận lúc">
          <span className="tnum">{fmtTime(claim.startsAt)}</span>
        </Fact>
        <Fact icon={Hourglass} label={overdue ? "Quá hạn giữ" : "Giữ đến"}>
          <span className={cn("tnum", overdue ? "text-st-late-ink" : "text-st-reserved-ink")}>
            {claim.deadlineAt ? fmtTime(claim.deadlineAt) : "Đang giữ bàn"} ·{" "}
            {claim.deadlineAt
              ? overdue
                ? `+${fmtElapsed(now.getTime() - claim.deadlineAt.getTime())}`
                : fmtCountdown(claim.deadlineAt.getTime() - now.getTime())
              : "Từ Bàn chờ"}
          </span>
        </Fact>
      </ClaimCard>
      {overdue ? (
        <Note icon={Hourglass} tone="late">
          Quá hạn giữ. Bàn vẫn khóa tới khi xử lý.
        </Note>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        {/* Khách chờ / khách đang giữ bàn cũng cần gọi được: trước đây khối này
            không có nút gọi nào, nên booking đến từ Bàn chờ là trường hợp lễ
            tân phải đi nhờ chủ quán mở số. */}
        {callTarget ? (
          <>
            <CallCustomerControl
              target={
                callTarget.kind === "booking" ? { ...callTarget, version: linkedRes?.version ?? null } : callTarget
              }
              canCall={claim.canCall === true || claim.phoneLast3 !== null}
              className="col-span-2"
            />
            <CallHistory target={callTarget} className="col-span-2" />
          </>
        ) : null}
        <GuardedButton
          permission="visit.checkin"
          size="lg"
          className="col-span-2"
          disabled={!policy.canArrival || held.pending}
          disabledReason={!policy.supported ? "Chưa hỗ trợ" : undefined}
          onClick={() => {
            if (held.policy(entry, linkedRes).canArrival) {
              setArrival(() => (guests: EditedGuests) => held.arrive(entry, linkedRes, guests))
              setSeatOpen(true)
            }
          }}
        >
          <Check /> Khách đã đến
        </GuardedButton>
        <Button
          variant="outline"
          onClick={() => {
            if (linkedRes) ui.openReservation(linkedRes.id, model.floor?.businessDate)
            else setEntryOpen(true)
          }}
        >
          Quản lý đơn
        </Button>
        <GuardedButton
          permission="table.assign"
          variant="outline"
          disabled={!policy.canReassign || held.pending}
          disabledReason={!policy.supported ? "Chưa hỗ trợ" : undefined}
          onClick={onReassign}
        >
          <ArrowRightLeft /> Đổi / Ghép bàn
        </GuardedButton>
        {linkedRes ? (
          <Button variant="outline" onClick={() => ui.openReservation(linkedRes.id, model.floor?.businessDate)}>
            Xem booking
          </Button>
        ) : null}
        <Button variant="outline" className={linkedRes ? undefined : "col-span-2"} onClick={() => setEntryOpen(true)}>
          Xem đơn chờ
        </Button>
        {linkedRes ? (
          <>
            <GuardedButton
              permission="reservation.cancel"
              disabled={!policy.canBookingStatus}
              disabledReason={!policy.canBookingStatus ? "Chưa hỗ trợ" : undefined}
              variant="outline"
              onClick={() => setCancelOpen(true)}
            >
              <XCircle /> Hủy booking
            </GuardedButton>
            <GuardedButton
              permission="reservation.update"
              disabled={!policy.canBookingStatus}
              disabledReason={!policy.canBookingStatus ? "Chưa hỗ trợ" : undefined}
              variant="outline"
              onClick={() => setStatusOpen(true)}
            >
              Đổi trạng thái
            </GuardedButton>
          </>
        ) : (
          <GuardedButton
            permission="waitlist.cancel"
            variant="outline"
            className="col-span-2"
            onClick={() => setReleaseOpen(true)}
          >
            Đổi trạng thái
          </GuardedButton>
        )}
      </div>

      <GuestCountDialog
        open={seatOpen}
        onOpenChange={setSeatOpen}
        title={`Xác nhận khách đã đến: ${claim.displayName}`}
        description={`Khách: ${claim.displayName} · Bàn: ${claim.tableIds.map((id) => model.label(id)).join(" + ")}. Xác nhận khách nhận bàn và hoàn tất mục chờ.`}
        guests={linkedRes ?? claim}
        confirmLabel="Khách đã đến"
        onConfirm={async (guests) => {
          const result = await arrival?.(guests)
          if (result) setSeatOpen(false)
        }}
      />

      <Dialog open={entryOpen} onOpenChange={setEntryOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Chi tiết mục chờ #{entry?.id ?? claim.waitlistEntryId}</DialogTitle>
            <DialogDescription>{claim.displayName}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2 pt-2 text-sm">
            <div className="flex justify-between border-b pb-1">
              <span className="text-muted-foreground">Khách hàng:</span>
              <span className="font-medium">{claim.displayName}</span>
            </div>
            <div className="flex justify-between gap-3 border-b pb-1">
              <span className="shrink-0 text-muted-foreground">Số khách:</span>
              <span className="text-right font-medium">{guestCountText(claim)}</span>
            </div>
            <div className="flex justify-between border-b pb-1">
              <span className="text-muted-foreground">Bàn đang giữ:</span>
              <span className="font-medium">{claim.tableIds.map((id) => model.label(id)).join(" + ")}</span>
            </div>
            {claim.startsAt ? (
              <div className="flex justify-between border-b pb-1">
                <span className="text-muted-foreground">Thời gian:</span>
                <span className="font-medium">{fmtTime(claim.startsAt)}</span>
              </div>
            ) : null}
            {claim.deadlineAt ? (
              <div className="flex justify-between border-b pb-1">
                <span className="text-muted-foreground">Hạn giữ:</span>
                <span className="font-medium">{fmtTime(claim.deadlineAt)}</span>
              </div>
            ) : null}
            {entry?.note ? (
              <div className="flex flex-col gap-1 pt-1">
                <span className="text-muted-foreground">Ghi chú:</span>
                <p className="text-tx-1">{entry.note}</p>
              </div>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>

      {linkedRes ? (
        <>
          <Dialog open={statusOpen} onOpenChange={setStatusOpen}>
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Đổi trạng thái booking</DialogTitle>
                <DialogDescription>
                  {linkedRes.displayName} · {claim.tableIds.map((id) => model.label(id)).join(" + ")}
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-2 pt-2">
                <GuardedButton
                  permission="reservation.update"
                  variant="outline"
                  disabledReason={
                    pending
                      ? "Đang ghi nhận..."
                      : canConfirmLate
                        ? null
                        : linkedRes.lateConfirmedAt
                          ? "Đã ghi nhận khách tới muộn"
                          : "Chỉ bật sau giờ hẹn và trước ngưỡng trễ 30 phút"
                  }
                  onClick={async () => {
                    if (!held.can("reservation.update") || !held.policy(entry, linkedRes).canLate || !canConfirmLate)
                      return
                    const r = await run(() => api.confirmLate(linkedRes.id, linkedRes.version))
                    if (r) setStatusOpen(false)
                  }}
                >
                  <BadgeCheck /> Tới muộn
                </GuardedButton>
              </div>
            </DialogContent>
          </Dialog>

          <ConfirmAction
            open={cancelOpen}
            onOpenChange={setCancelOpen}
            title="Hủy booking?"
            description={
              <>
                Booking của <b className="text-foreground">{linkedRes.displayName}</b>. Bàn đang giữ sẽ được nhả.
              </>
            }
            confirmLabel="Hủy booking"
            reasons={CANCEL_REASONS}
            requireNoteFor="OTHER"
            secondary={
              <PurgeEntryButton
                target={{ kind: "booking", id: linkedRes.id, version: linkedRes.version }}
                businessDate={linkedRes.businessDate}
                onPurged={() => ui.selectTable(null)}
              />
            }
            onConfirm={async (reason, note) => {
              if (!held.can("reservation.cancel") || !held.policy(entry, linkedRes).canBookingStatus) return
              const r = await run(() =>
                api.cancelReservation(linkedRes.id, linkedRes.version, reason as ReservationCloseReason, note),
              )
              if (r) ui.selectTable(null)
            }}
          />
        </>
      ) : (
        <ConfirmAction
          open={releaseOpen}
          onOpenChange={setReleaseOpen}
          title="Hủy mục chờ?"
          description={
            <>
              Bàn {claim.tableIds.map((id) => model.label(id)).join(" + ")} trở về trống. Khách rời khỏi danh sách chờ.
            </>
          }
          confirmLabel="Hủy mục chờ"
          reasons={HOLD_REASONS}
          requireNoteFor="OTHER"
          onConfirm={async () => {
            if (entry && held.can("waitlist.cancel")) {
              const r = await run(() => api.cancelWaitlist(entry.id, entry.version, "CUSTOMER_WITHDREW"))
              if (r) ui.selectTable(null)
            }
          }}
        />
      )}
    </>
  )
}

function FreeSection({
  tableId,
  model,
  title,
  waitingArea,
  spare,
}: {
  tableId: number
  model: FloorModel
  title: string
  waitingArea: boolean
  spare: boolean
}) {
  const t = model.byId.get(tableId)!
  const [mix, setMix] = useState(() => newGuestMix(Math.min(t.capacity, 2)))
  const count = guestMixTotal(mix)
  const [name, setName] = useState("")
  const [phone, setPhone] = useState("")
  const phoneInvalid = !!phone.trim() && !isPlausibleVnPhone(phone)
  const customerLink = useCustomerLink(name, phone, (guest) => {
    setName(guest.name)
    setPhone(guest.phone)
  })
  const { run, pending } = useAction()
  const ui = useUi()
  const navigate = useNavigate()
  const waitlist = useWaitlist(model.floor?.businessDate ?? "")
  const zoneCode = t.zoneCode
  const suggestions = useMemo(
    () => suggestFor(waitlist.data ?? [], tableId, zoneCode, t.capacity),
    [waitlist.data, tableId, zoneCode, t.capacity],
  )
  const [seatEntry, setSeatEntry] = useState<WaitlistEntryView | null>(null)
  const [lastSeatEntry, setLastSeatEntry] = useState<WaitlistEntryView | null>(null)
  if (seatEntry && seatEntry !== lastSeatEntry) {
    setLastSeatEntry(seatEntry)
  }
  const shownSeatEntry = seatEntry ?? lastSeatEntry

  // FX-04: 1 mã chống trùng cho lần mở form; đổi mã sau mỗi lần tạo thành công.
  const [idempotencyKey, renewIdempotencyKey] = useIdempotencyKey()
  if (waitingArea) {
    return <Note icon={Info}>Khu chờ, chưa nhận khách ngồi (chờ PO duyệt). Chủ quán đổi được trong Cài đặt.</Note>
  }

  return (
    <>
      {spare ? <Note icon={Info}>Bàn sơ cua: mở bàn cần Chủ quán duyệt.</Note> : null}
      <section
        className="grid gap-3.5 rounded-xl border border-border bg-surface-1 p-4 shadow-xs"
        aria-labelledby="walkin-title"
      >
        <h3 id="walkin-title" className="flex items-center gap-2 text-[15px] font-semibold">
          <UserPlus className="size-4 text-muted-foreground" aria-hidden /> Walk-in
        </h3>
        <GuestMixInput value={mix} onChange={setMix} max={t.kind === "BAR_SEAT" ? 2 : Math.max(8, t.capacity)} countLayout="quick" />
        {count === 0 ? <p className="text-xs text-tx-2">{GUESTS_REQUIRED_TEXT}</p> : null}
        <Input
          id="walkin-name"
          className="h-11"
          placeholder="Tên hoặc đặc điểm (tùy chọn)"
          aria-label="Tên hoặc đặc điểm khách (tùy chọn)"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Input
          id="walkin-phone"
          className="h-11"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="Số điện thoại (không bắt buộc)"
          aria-label="Số điện thoại khách Walk-in (không bắt buộc)"
          aria-invalid={phoneInvalid}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
        />
        {phoneInvalid ? <p className="text-xs text-destructive">SĐT phải có 10 số và bắt đầu bằng 0.</p> : null}
        <CustomerSuggestions name={name} phone={phone} link={customerLink} />
        <CapacityWarning tableIds={[tableId]} byId={model.byId} party={count} />
        <GuardedButton
          permission="visit.walkin"
          size="lg"
          disabled={pending || phoneInvalid || count === 0}
          aria-label={count ? `Mở ${title} cho ${count} khách` : `Mở ${title}`}
          onClick={async () => {
            const r = await run((o) =>
              api.seatWalkIn({
                tableIds: [tableId],
                guestCount: count,
                guestMix: mix,
                contactName: name || undefined,
                phone: phone.trim() || undefined,
                customerId: customerLink.linked?.id,
                overrideReason: o,
                idempotencyKey,
              }),
            )
            if (r) {
              renewIdempotencyKey()
              setMix(newGuestMix(Math.min(t.capacity, 2)))
              setName("")
              setPhone("")
            }
          }}
        >
          Mở bàn{count ? ` · ${count} khách` : ""}
        </GuardedButton>
      </section>
      <GuardedButton
        permission="reservation.create"
        variant="outline"
        // Form không còn chọn ngày: mở đúng ngày đang xem trên sơ đồ.
        onClick={() => ui.openBooking({ tableIds: [tableId], date: model.floor?.businessDate })}
      >
        <CalendarPlus /> Đặt trước
      </GuardedButton>

      <section className="grid gap-2.5">
        <SectionTitle
          aside={
            <Button
              variant="link"
              size="sm"
              className="h-auto gap-0.5 p-0 text-xs font-normal text-muted-foreground"
              onClick={() => navigate("/waitlist")}
            >
              Tất cả <ChevronRight className="size-3.5" />
            </Button>
          }
        >
          Khách chờ phù hợp
        </SectionTitle>
        {suggestions.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-subtle">
            <ListOrdered className="size-4" aria-hidden /> Không có khách chờ phù hợp
          </p>
        ) : (
          <ul className="grid gap-2">
            {suggestions.map(({ entry }) => {
              const KindIcon = entry.kind === "ADVANCE_RESERVATION" ? CalendarClock : Footprints
              return (
                <li
                  key={entry.id}
                  className="flex items-center gap-3 rounded-xl border border-border bg-surface-1 px-3 py-2.5 shadow-2xs"
                >
                  <span
                    className="tone grid size-8 shrink-0 place-items-center rounded-full"
                    style={{ ["--h" as string]: entry.kind === "ADVANCE_RESERVATION" ? 265 : 200 }}
                    title={entry.kind === "ADVANCE_RESERVATION" ? "Đặt trước" : "Walk-in"}
                  >
                    <KindIcon className="size-4" aria-hidden />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{entry.displayName}</p>
                    <p className="flex flex-wrap items-center gap-x-2.5 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <Users className="size-3" aria-hidden />
                        {entry.partySize}
                      </span>
                      <GuestMixLine mix={entry.guestMix} />
                      <span className="tnum inline-flex items-center gap-1">
                        <Clock3 className="size-3" aria-hidden />
                        {fmtTime(entry.queuedAt)}
                      </span>
                      {entry.reservationExpectedAt ? (
                        <span className="tnum inline-flex items-center gap-1">
                          <CalendarClock className="size-3" aria-hidden />
                          hẹn {fmtTime(entry.reservationExpectedAt)}
                        </span>
                      ) : null}
                    </p>
                  </div>
                  {entry.channel === "IN_PERSON" && entry.status !== "HOLD_ACTIVE" ? (
                    <GuardedButton
                      permission={entry.kind === "ADVANCE_RESERVATION" ? "visit.checkin" : "visit.walkin"}
                      size="sm"
                      variant="outline"
                      onClick={() => setSeatEntry(entry)}
                    >
                      Mời ngồi
                    </GuardedButton>
                  ) : (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => navigate(`/waitlist?entry=${entry.id}&table=${tableId}`)}
                    >
                      <Phone /> Liên hệ
                    </Button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        <p className="text-xs text-subtle">Chỉ gợi ý · khách đặt trước được ưu tiên hơn Walk-in</p>
      </section>
      <GuestCountDialog
        open={!!seatEntry}
        onOpenChange={(o) => !o && setSeatEntry(null)}
        title={`Xếp ${shownSeatEntry?.displayName ?? ""} vào ${title}`}
        description="Chỉ xác nhận khi khách đang có mặt và đồng ý nhận bàn này."
        guests={shownSeatEntry ?? { partySize: 1 }}
        readOnly
        confirmLabel="Khách đã nhận bàn"
        onConfirm={async ({ partySize }) => {
          if (!seatEntry) return
          const r = await run((o) =>
            api.seatWaitlist({
              entryId: seatEntry.id,
              version: seatEntry.version,
              guestCount: partySize,
              tableIds: [tableId],
              overrideReason: o,
            }),
          )
          if (r) setSeatEntry(null)
        }}
      />
    </>
  )
}

function suggestFor(entries: WaitlistEntryView[], tableId: number, zone: string, capacity: number) {
  return entries
    .filter((e) => ["WAITING", "CONTACTING", "OFFERED"].includes(e.status))
    .filter((e) => {
      if (e.preferenceMode !== "PREFERRED_ONLY") return true
      return e.preferences.some((p) => p.tableId === tableId || p.zoneCode === zone)
    })
    .map((e) => ({ entry: e, fits: e.partySize <= capacity }))
    .sort((a, b) => {
      if (b.fits !== a.fits) return Number(b.fits) - Number(a.fits)
      if (a.entry.kind !== b.entry.kind) return a.entry.kind === "ADVANCE_RESERVATION" ? -1 : 1
      return a.entry.queuedAt.getTime() - b.entry.queuedAt.getTime()
    })
    .slice(0, 4)
}

/**
 * Các phiên KHÁC của bàn (feedback 04/12/2026). Ô bàn và phần thao tác bên dưới
 * chỉ nói về một phiên — phiên đang sử dụng, hoặc phiên đến sớm nhất — nên nếu
 * không liệt kê ra đây thì khách của phiên còn lại biến mất khỏi màn hình bàn.
 *
 * Chốt 05/12/2026 (a Hưng): check-in phiên khác làm được NGAY ở đây — khách phiên 2 đến thì
 * Lễ tân đang mở đúng ô bàn đó, không có lý gì phải sang sổ booking tìm lại. Huỷ và sửa vẫn ở
 * sổ booking, vì mỗi phiên là một booking riêng.
 */
function OtherSessions({ sessions, shownSessionNo }: { sessions?: TableSessionView[]; shownSessionNo?: SessionNo }) {
  const others = (sessions ?? []).filter((session) => session.sessionNo !== shownSessionNo)
  if (others.length === 0) return null
  return (
    <section className="grid gap-1.5" aria-label="Phiên khác của bàn">
      <p className="text-xs font-medium text-tx-2">Phiên khác trong tối nay</p>
      {[...others]
        .sort((l, r) => l.sessionNo - r.sessionNo)
        .map((session) => (
          <div
            key={session.sessionNo}
            className="flex items-center justify-between gap-2 rounded-md border bg-surface-1 px-2.5 py-2 text-sm"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span className="tnum shrink-0 rounded-sm border px-1.5 text-xs font-semibold">{session.sessionNo}</span>
              <span className="truncate">{session.displayName}</span>
              <span className="tnum shrink-0 text-xs text-tx-2">
                {guestCountText(session)} · {fmtTime(session.arrivalAt)}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1.5">
              <StateChip state={session.state} />
              <SessionCheckInButton session={session} sessions={sessions} />
            </span>
          </div>
        ))}
      <p className="text-xs text-tx-2">Mỗi phiên là một booking riêng: huỷ hoặc sửa ở sổ booking.</p>
    </section>
  )
}

/** Check-in một phiên khác ngay tại ô bàn (chốt 05/12/2026). */
function SessionCheckInButton({ session, sessions }: { session: TableSessionView; sessions?: TableSessionView[] }) {
  const { run, pending } = useAction()
  const [open, setOpen] = useState(false)
  if (session.kind !== "reservation" || session.reservationId === null) return null
  const block = sessionCheckInBlock(session, sessions)
  return (
    <>
      <GuardedButton
        permission="visit.checkin"
        size="sm"
        variant="outline"
        disabledReason={pending ? "Đang ghi nhận..." : block}
        aria-label={`Check-in phiên ${session.sessionNo}`}
        onClick={() => setOpen(true)}
      >
        <LogIn /> Check-in
      </GuardedButton>
      <GuestCountDialog
        open={open}
        onOpenChange={setOpen}
        title={`Check-in ${session.displayName}`}
        description={
          <>
            Phiên {session.sessionNo} · booking {fmtTime(session.arrivalAt)}
          </>
        }
        guests={session}
        confirmLabel="Check-in"
        onConfirm={async ({ partySize, guestMix }) => {
          const result = await run(() =>
            api.checkIn({
              reservationId: session.reservationId!,
              version: session.version,
              guestCount: partySize,
              guestMix,
            }),
          )
          if (result) setOpen(false)
        }}
      />
    </>
  )
}
