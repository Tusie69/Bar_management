import { ReferrerPicker } from "@/components/referrer-picker"
import {
  iconKeysForSourceChange,
  referrerKindOf,
  starLockedBySource,
  validateReferrerSelection,
} from "@/domain/referrers"
import { GUESTS_REQUIRED_TEXT, guestMixTotal, newGuestMix, type GuestMix } from "@/domain/guest-mix"
import { useGuestMixEnabled } from "@/domain/use-guest-mix-enabled"
import { chosenClassification, suggestedClassification, useCustomerLink } from "@/hooks/use-customer-link"
/**
 * The one booking sheet of the floor: "Đặt bàn" / "Walk-in" as a right column on Điều phối and as a
 * bottom sheet (`compact`) under the map on phones and portrait tablets. Date/time/party/tables live in
 * `ui.draft` so the map shows availability for the draft and tables are picked by tapping the map.
 * Submit: booking -> createReservation; `toWaitlist` booking -> createReservation + ADVANCE_RESERVATION
 * waitlist entry; walk-in with tables -> seatWalkIn; walk-in without tables -> WALK_IN waitlist.
 * The backend stays the final check against double booking (one active allocation per table per business date).
 */
import { AlertCircle, Check, LoaderCircle, MousePointerClick, X } from "lucide-react"
import { useRef, useState, type KeyboardEvent } from "react"
import {
  BookingTimeStrip,
  IconPicker,
  MAIN_SOURCE_BUTTONS,
  SocialPlatformSelect,
  handleSourceChange,
  HonorificPicker,
  honorificSupported,
  iconKeysSupported,
  socialPlatformSupported,
  type Honorific,
  type SocialPlatform,
} from "@/components/booking-pickers"
import { GuardedButton } from "@/components/common"
import { GuestMixInput } from "@/components/guest-mix-input"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import type { Permission } from "@/domain/access"
import { bookingInstant, validateBookingTime } from "@/domain/booking-rules"
import { type BookingClassification, type BookingSourceCode, type WaitlistChannel } from "@/domain/enums"
import type { AvailabilityResult, FloorGroup, SessionNo } from "@/domain/models"
import { useAction } from "@/hooks/use-action"
import { BottleEventReminder } from "@/features/bottle-events/bottle-event-reminder"
import { useNow, useReferrers } from "@/hooks/use-data"
import { useIdempotencyKey } from "@/hooks/use-idempotency-key"
import { bookingExportLine } from "@/domain/booking-export-line"
import { NOTE_PHONE_ERROR, isPlausibleVnPhone, noteHasPhoneNumber } from "@/lib/text"
import { fmtDayMonth, fmtTime } from "@/lib/time"
import { cn } from "@/lib/utils"
import { api } from "@/services"
import { useSession } from "@/state/session"
import { useUi, type QuickDraft } from "@/state/ui"
import type { TableView } from "@/domain/models"
import { sessionChoices } from "./floor-visual-rules"
import { CustomerSuggestions } from "@/components/customer-suggestions"
import { CapacityWarning } from "./capacity-warning"
import { isOpenForWalkIn, selectedTablesCapacity } from "./reception-rules"
import { findVisibleFloorCreateControl, resolveLeaveConfirmFocusTarget } from "./quick-form-focus"
import type { FloorModel } from "./use-floor-model"

const PICKABLE = new Set(["available", "too_small"])

export type AvailabilityStatus = "checking" | "ready" | "error"

export function checkDirectTableCompatibility(
  tableIds: number[],
  byId: Map<number, TableView>,
  groups: Pick<FloorGroup, "tableIds">[] = [],
): string | null {
  if (tableIds.length <= 1) return null
  const representatives = tableIds.map((id) => groups.find((g) => g.tableIds.includes(id))?.tableIds[0] ?? id)
  const first = byId.get(representatives[0])
  if (!first) return null
  for (let i = 1; i < representatives.length; i++) {
    const t = byId.get(representatives[i])
    if (!t) continue
    if (t.kind !== first.kind) {
      return "Không thể ghép bàn thường với ghế Bar."
    }
  }
  return null
}

export function draftPickable(
  kind: "booking" | "walkin",
  id: number,
  model: FloorModel,
  availability: AvailabilityResult | undefined,
  currentTableIds?: number[],
): boolean {
  if (kind === "walkin") {
    const table = model.byId.get(id)
    if (!table || table.isSpare || table.status !== "ACTIVE" || !isOpenForWalkIn(id, model.states)) return false
  } else {
    // `availability` đã tính theo phiên của bản nháp (phiên 1/2/3), nên một bàn
    // đã đặt phiên khác vẫn về đây là "available". Máy chủ chặn trùng theo
    // (bàn, ngày, phiên).
    const row = availability?.tables.find((t) => t.tableId === id)
    if (!row || !PICKABLE.has(row.status) || row.bookingConflicts?.length) return false
  }
  if (currentTableIds && currentTableIds.length > 0 && !currentTableIds.includes(id)) {
    if (checkDirectTableCompatibility([...currentTableIds, id], model.byId, model.floor?.groups)) return false
  }
  return true
}

/**
 * Why a selected table cannot be confirmed, in the receptionist's words.
 *
 * `sessionNo` chỉ để nói rõ phiên nào đang vướng (phiên 1/2/3, feedback
 * 04/12/2026): `availability` truyền vào đã là câu trả lời của đúng phiên đó, nên
 * "đã có khách đặt" ở đây nghĩa là kín PHIÊN ẤY, không phải kín cả bàn.
 */
export function draftBlockReason(
  kind: "booking" | "walkin",
  id: number,
  model: FloorModel,
  availability: AvailabilityResult | undefined,
  date: string,
  sessionNo: SessionNo = 1,
): string {
  const label = model.label(id)
  if (kind === "walkin") return `${label} không còn trống lúc này.`
  const slot = `ngày ${fmtDayMonth(date)}, phiên ${sessionNo}`
  const row = availability?.tables.find((t) => t.tableId === id)
  if (row?.bookingConflicts?.length) return `${label} đã có khách đặt trong ${slot}.`
  switch (row?.status) {
    case "reserved":
      return `${label} đã có khách đặt trong ${slot}.`
    case "occupied_unknown_end":
      return `${label} đang có khách, chưa biết giờ nhả bàn. Chọn bàn khác hoặc đổi sang ngày khác.`
    case "spare":
      return `${label} là bàn sơ cua, không nhận đặt trước.`
    case "oos":
      return `${label} đang ngưng phục vụ.`
    case "not_bookable":
      return `${label} không thuộc khu nhận đặt bàn.`
    case "past":
      return `${label}: giờ này đã qua.`
    default:
      return `${label} không còn khả dụng trong ${slot}.`
  }
}

const CHANNEL_OF_SOURCE: Partial<Record<BookingSourceCode, WaitlistChannel>> = {
  HOTLINE: "PHONE_CALLBACK",
  FANPAGE: "FANPAGE_THREAD",
  ZALO: "ZALO_THREAD",
}

const label12 = "text-xs font-medium text-tx-2"
const chip = (on: boolean) =>
  cn(
    "tnum h-11 min-w-0 rounded-md border px-2.5 text-sm font-medium whitespace-nowrap shadow-2xs transition-[background-color,border-color,color,transform] duration-150 focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none active:scale-[0.97]",
    on
      ? "border-primary bg-primary-tint font-semibold text-primary-ink"
      : "border-border bg-surface-1 text-tx-1 hover:border-border-strong hover:bg-surface-2",
    "disabled:cursor-not-allowed disabled:border-dashed disabled:border-border disabled:bg-transparent disabled:font-normal disabled:text-tx-3 disabled:shadow-none disabled:active:scale-100",
  )
// 16px on phones stops iOS focus zoom.
const inputCls = "h-11 text-base md:text-sm"

function FieldError({ children }: { children?: string }) {
  return children ? (
    <span role="alert" className="text-xs text-st-noshow-ink">
      {children}
    </span>
  ) : null
}

function availabilityErrorDetails(error: unknown): string | null {
  if (error instanceof Error) {
    const code = "code" in error && typeof error.code === "string" ? error.code : null
    const details = [code, error.message].filter(Boolean).join(" · ").trim()
    return details ? details.slice(0, 360) : error.name
  }
  if (typeof error === "string" && error.trim()) return error.trim().slice(0, 360)
  return null
}

export function QuickForm({
  model,
  availability,
  availabilityStatus = "ready",
  availabilityError,
  onRetryAvailability,
  compact = false,
  draft: draftProp,
}: {
  model: FloorModel
  availability: AvailabilityResult | undefined
  availabilityStatus?: AvailabilityStatus
  availabilityError?: unknown
  onRetryAvailability?: () => void
  /** Bottom sheet under the map: shrinks so the whole floor stays tappable. */
  compact?: boolean
  /** Retained draft snapshot when animating out after `ui.draft` clears. */
  draft?: QuickDraft
}) {
  const ui = useUi()
  const draft = draftProp ?? ui.draft!
  const now = useNow(30_000)
  const receptionist = useSession((s) => s.user.role === "RECEPTIONIST")
  const { run, pending } = useAction()
  const [phone, setPhone] = useState("")
  const [name, setName] = useState("")
  const [note, setNote] = useState("")
  const [source, setSource] = useState<BookingSourceCode>("HOTLINE")
  const [platform, setPlatform] = useState<SocialPlatform | "">("")
  // null = Lễ tân chưa chọn: hiện theo khách vừa gắn, và để máy chủ tự điền.
  const [pickedClass, setPickedClass] = useState<BookingClassification | null>(null)
  const [isBirthday, setIsBirthday] = useState(false)
  const [iconKeys, setIconKeys] = useState<string[]>([])
  // 20/12/2026: tag phụ của nguồn — cổ đông (nhiều) hoặc nhân viên (một).
  const [referrerIds, setReferrerIds] = useState<number[]>([])
  const referrerList = useReferrers({ enabled: draft.kind === "booking" })
  const changeSource = (next: BookingSourceCode) => {
    if (next === source) return
    setIconKeys((keys) => iconKeysForSourceChange(source, next, keys))
    setReferrerIds([])
    handleSourceChange(next, source, setSource, setPlatform)
  }
  const [honorific, setHonorific] = useState<Honorific | null>(null)
  const [tried, setTried] = useState(false)
  const detailsRequired = useGuestMixEnabled()
  const customerLink = useCustomerLink(name, phone, (guest) => {
    setName(guest.name)
    setPhone(guest.phone)
  })
  const { linked } = customerLink
  const classification = pickedClass ?? suggestedClassification(linked)
  const [guestMix, setGuestMix] = useState<GuestMix>(() => newGuestMix(draft.party))
  const [syncedDraftParty, setSyncedDraftParty] = useState(draft.party)
  if (draft.party !== syncedDraftParty) {
    setSyncedDraftParty(draft.party)
    // Quán chia quốc tịch: số khách chỉ đến từ các ô Lễ tân đã chọn.
    if (!detailsRequired && guestMixTotal(guestMix) !== draft.party) setGuestMix(newGuestMix(draft.party))
  }
  // Selection when "Chọn thêm bàn" was pressed; any change to it reopens the form.
  const [addingFrom, setAddingFrom] = useState<string | null>(null)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const discardedRef = useRef(false)

  const isB = draft.kind === "booking"
  const toWaitlist = isB && !!draft.toWaitlist
  const close = isB ? ui.closeBooking : ui.closeWalkIn
  const dirty = !!(name.trim() || phone.trim() || note.trim() || honorific)
  const requestClose = (invoker?: HTMLElement | null) => {
    if (!dirty) {
      close()
      return
    }
    const active =
      typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : null
    returnFocusRef.current = invoker ?? active
    discardedRef.current = false
    setConfirmLeave(true)
  }
  const discard = () => {
    discardedRef.current = true
    setConfirmLeave(false)
    close()
  }
  // Re-derived every render: changing the date re-checks the time without silently replacing it.
  const timeError = isB ? validateBookingTime(draft.date, draft.time, now) : null
  const at = isB && !timeError ? bookingInstant(draft.date, draft.time) : null
  const party = guestMixTotal(guestMix)

  const errors: {
    guests?: string
    name?: string
    phone?: string
    note?: string
    time?: string
    platform?: string
    referrers?: string
  } = {}
  if (party === 0) errors.guests = GUESTS_REQUIRED_TEXT
  if (isB && !name.trim()) {
    if (detailsRequired) errors.name = "Cần nhập tên khách"
    else if (!phone.trim() && !linked) errors.name = "Cần ít nhất tên hoặc số điện thoại"
  }
  if (phone.trim() && !isPlausibleVnPhone(phone)) errors.phone = "Số điện thoại 10 số, bắt đầu bằng 0"
  if (isB && noteHasPhoneNumber(note)) errors.note = NOTE_PHONE_ERROR
  if (timeError) errors.time = timeError
  if (isB && socialPlatformSupported && source === "SOCIAL" && !platform) {
    errors.platform = "Vui lòng chọn nền tảng mạng xã hội."
  }
  const referrerError = isB ? validateReferrerSelection(source, referrerIds) : null
  if (referrerError) errors.referrers = referrerError
  const shown = tried ? errors : {}

  const onGuest = (mix: GuestMix) => {
    setGuestMix(mix)
    ui.setDraft({ party: guestMixTotal(mix) })
  }

  const tables = toWaitlist ? [] : draft.tableIds
  const codes = tables.map((id) => model.label(id)).join(" + ")
  // Phiên 1/2/3 (feedback 04/12/2026): một bàn nhận tối đa ba phiên, mỗi phiên
  // một khách. Phiên nằm trong `ui.draft` vì nó đổi luôn câu trả lời availability
  // mà sơ đồ đang vẽ, giống ngày và giờ.
  const sessionNo: SessionNo = isB ? (draft.sessionNo ?? 1) : 1
  const sessionOptions = sessionChoices(tables.map((id) => model.states.get(id)?.sessions))
  const checking = isB && tables.length > 0 && availabilityStatus !== "ready"
  const availabilityErrorText = availabilityErrorDetails(availabilityError)
  const compatError = isB ? checkDirectTableCompatibility(tables, model.byId, model.floor?.groups) : null
  // A passed time is the time's problem, not the table's: fix the time first.
  const blocked =
    checking || timeError ? [] : tables.filter((id) => !draftPickable(draft.kind, id, model, availability, tables))
  const cap = selectedTablesCapacity(tables, model.byId)
  // Receptionist flow A is table-first: no table never silently becomes an unassigned booking.
  const needsTable = receptionist && isB && !toWaitlist && tables.length === 0
  const choosing = !!draft.replacing || addingFrom === draft.tableIds.join()
  const collapsed = compact && (choosing || needsTable)

  const chooseOther = () => {
    blocked.forEach((id) => ui.toggleDraftTable(id))
    setAddingFrom(draft.tableIds.filter((id) => !blocked.includes(id)).join())
  }

  // Best-fit free tables (same order as the old walk-in sheet) so a walk-in stays two taps.
  const zoneOk = new Set(model.catalog?.zones.filter((z) => z.isBookable).map((z) => z.id))
  const selectedFirstTable = tables.length > 0 ? model.byId.get(tables[0]) : null
  const suggestions = model.tables
    .filter((t) => t.kind === "TABLE" && zoneOk.has(t.zoneId) && !tables.includes(t.id))
    .filter((t) => {
      if (selectedFirstTable && t.kind !== selectedFirstTable.kind) {
        return false
      }
      return isB
        ? draftPickable("booking", t.id, model, availability) &&
            availability?.tables.find((a) => a.tableId === t.id)?.status === "available"
        : model.states.get(t.id)?.state === "free"
    })
    .sort((a, b) => a.capacity - b.capacity || a.code.localeCompare(b.code))
    .slice(0, 5)

  const permission: Permission = isB ? "reservation.create" : tables.length ? "visit.walkin" : "waitlist.create"

  // FX-04: 1 mã chống trùng cho lần mở form; đổi mã sau mỗi lần tạo thành công.
  const [idempotencyKey, renewIdempotencyKey] = useIdempotencyKey()
  const submit = async () => {
    setTried(true)
    if (Object.keys(errors).length || blocked.length || compatError) {
      if (errors.guests) document.getElementById("qf-guests")?.scrollIntoView({ block: "nearest" })
      else if (errors.name) document.getElementById("qf-name")?.focus()
      else if (errors.phone) document.getElementById("qf-phone")?.focus()
      return
    }
    if (isB) {
      if (!at) return
      const r = await run(async (o) => {
        const created = await api.createReservation({
          contactName: name.trim() || undefined,
          phone: phone.trim() || undefined,
          customerId: linked?.id,
          partySize: party,
          guestMix,
          expectedAt: at,
          sourceCode: source,
          socialPlatform: socialPlatformSupported && source === "SOCIAL" && platform ? platform : undefined,
          ...chosenClassification(pickedClass),
          isBirthday,
          iconKeys: iconKeysSupported && iconKeys.length ? iconKeys : undefined,
          honorific: honorificSupported && honorific ? honorific : undefined,
          ...(referrerKindOf(source) ? { referrerIds } : {}),
          note: note.trim() || undefined,
          tableIds: tables,
          sessionNo,
          overrideReason: o,
          idempotencyKey,
        })
        if (!toWaitlist) return created
        // Retrying after a failed second call replays the first one through its idempotency key.
        return api.addWaitlist({
          kind: "ADVANCE_RESERVATION",
          reservationId: created.reservationId,
          channel: CHANNEL_OF_SOURCE[source] ?? "OTHER",
          preferenceMode: "ANY",
          preferences: [],
          idempotencyKey: idempotencyKey && `${idempotencyKey.slice(0, 60)}-wl`,
        })
      })
      if (r) {
        renewIdempotencyKey()
        close()
        // 13/12/2026: form đóng, sơ đồ hiện lại và bàn vừa đặt nhấp nháy (vào Bàn chờ thì không có bàn).
        if (!toWaitlist && tables.length) ui.flashTables(tables)
      }
      return
    }
    if (tables.length) {
      const ids = tables
      const r = await run((o) =>
        api.seatWalkIn({
          tableIds: ids,
          guestCount: party,
          guestMix,
          contactName: name.trim() || undefined,
          phone: phone.trim() || undefined,
          customerId: linked?.id,
          overrideReason: o,
          idempotencyKey,
        }),
      )
      if (r) {
        renewIdempotencyKey()
        close()
        ui.flashTables(ids)
      }
      return
    }
    const r = await run(() =>
      api.addWaitlist({
        kind: "WALK_IN",
        contactName: name.trim() || undefined,
        phone: phone.trim() || undefined,
        customerId: linked?.id,
        partySize: party,
        guestMix,
        channel: "IN_PERSON",
        preferenceMode: "ANY",
        preferences: [],
        idempotencyKey,
      }),
    )
    if (r) {
      renewIdempotencyKey()
      close()
    }
  }

  // The one main action. It follows the checks instead of warning next to a button that still submits.
  const cta: { label: string; disabled?: boolean; go: () => void } = pending
    ? { label: "Đang lưu…", disabled: true, go: submit }
    : blocked.length
      ? { label: "Chọn bàn khác", go: chooseOther }
      : timeError
        ? { label: "Chọn lại giờ", disabled: true, go: submit }
        : checking
          ? {
              label: availabilityStatus === "error" ? "Chưa kiểm tra được bàn" : "Đang kiểm tra bàn…",
              disabled: true,
              go: submit,
            }
          : needsTable
            ? { label: "Chạm bàn trên sơ đồ", disabled: true, go: submit }
            : toWaitlist
              ? { label: "Lưu vào Bàn chờ", go: submit }
              : isB
                ? { label: receptionist && codes ? `Đặt bàn ${codes}` : "Lưu đặt bàn", go: submit }
                : tables.length
                  ? { label: "Mở bàn ngay", go: submit }
                  : { label: receptionist ? "Thêm vào Bàn chờ" : "Thêm vào danh sách chờ", go: submit }

  const title = toWaitlist
    ? "Nhận booking vào Bàn chờ"
    : isB
      ? codes
        ? `Đặt bàn ${codes}`
        : "Tạo đặt bàn"
      : codes
        ? `Walk-in ${codes}`
        : "Walk-in vào Bàn chờ"

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (confirmLeave) return
    if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault()
      requestClose(
        typeof document !== "undefined" && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null,
      )
    }
  }

  const footerBody = (
    <>
      {blocked.length ? (
        <p role="alert" className="m-0 flex items-start gap-2 text-sm text-st-noshow-ink">
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {blocked.map((id) => draftBlockReason(draft.kind, id, model, availability, draft.date, sessionNo)).join(" ")}
        </p>
      ) : timeError ? (
        <p role="alert" className="m-0 flex items-start gap-2 text-sm text-st-noshow-ink">
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
          {timeError}
        </p>
      ) : compatError ? (
        <FieldError>{compatError}</FieldError>
      ) : availabilityStatus === "error" && tables.length ? (
        <div role="alert" className="m-0 flex flex-col gap-1 text-sm text-st-noshow-ink">
          <p className="m-0 flex items-center gap-2">
            <AlertCircle className="size-4 shrink-0" aria-hidden />
            Không kiểm tra được bàn.
            <button type="button" className="min-h-11 font-medium underline" onClick={onRetryAvailability}>
              Thử lại
            </button>
          </p>
          {availabilityErrorText ? (
            <details className="pl-6 text-xs text-tx-2">
              <summary className="min-h-8 cursor-pointer py-1">Chi tiết lỗi</summary>
              <p className="m-0 break-words">{availabilityErrorText}</p>
            </details>
          ) : null}
        </div>
      ) : checking ? (
        <p role="status" className="m-0 flex items-center gap-2 text-sm text-tx-2">
          <LoaderCircle className="size-4 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden />
          Đang kiểm tra {codes} ngày {fmtDayMonth(draft.date)}…
        </p>
      ) : tables.length ? (
        // 13/12/2026: đọc lại booking đúng như dòng của nó trong Xuất Text; không ghi tên bàn hay chữ "trống".
        <p role="status" className="m-0 flex items-start gap-2 text-sm text-st-seated-ink">
          <Check className="mt-0.5 size-4 shrink-0" aria-hidden />
          {isB
            ? bookingExportLine({
                name,
                honorific,
                party,
                guestMix,
                time: draft.time,
                source,
                platform,
                classification,
                iconKeys,
                isBirthday,
                sessionNo,
                referrerLabels: referrerIds.flatMap((id) => {
                  const label = referrerList.data?.find((item) => item.id === id)?.label
                  return label ? [label] : []
                }),
              })
            : party > 0 && cap >= party
              ? `${codes} đang trống · ${cap} chỗ, đủ ${party} khách`
              : `${codes} đang trống · ${cap} chỗ`}
        </p>
      ) : toWaitlist ? (
        <p role="status" className="m-0 text-sm text-tx-2">
          Lưu vào Bàn chờ ngày {fmtDayMonth(draft.date)}. Chưa giữ bàn cho đến khi chuyển bàn.
        </p>
      ) : null}
      {/* Đầu việc 113 (22/12/2026): vượt chỗ thì báo, nút lưu vẫn mở. */}
      <CapacityWarning tableIds={tables} byId={model.byId} party={party} />
      {needsTable ? (
        <button
          type="button"
          className="min-h-11 self-start text-sm font-medium text-primary-ink"
          onClick={() => ui.setDraft({ toWaitlist: true })}
        >
          Chưa xếp được bàn? Lưu vào Bàn chờ
        </button>
      ) : null}
      <div className={cn("grid gap-2", !compact && "grid-cols-[1fr_2fr]")}>
        {compact ? null : (
          <Button
            variant="outline"
            className="h-11 border-strong bg-transparent"
            onClick={(e) => requestClose(e.currentTarget)}
          >
            Hủy
          </Button>
        )}
        <GuardedButton
          permission={permission}
          className={cn("font-semibold", compact ? "h-[52px] text-base" : "h-11")}
          disabled={!!cta.disabled}
          aria-busy={pending}
          onClick={cta.go}
        >
          {cta.label}
        </GuardedButton>
      </div>
    </>
  )

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      aria-label={isB ? `Tạo đặt bàn ${codes}`.trim() : `Mở bàn Walk-in ${codes}`.trim()}
      role="form"
      onKeyDown={onKeyDown}
    >
      <div className={cn("flex shrink-0 items-center gap-3 border-b pr-3", compact ? "h-14 pl-4" : "h-[60px] pl-5")}>
        <h2 className="m-0 mr-auto min-w-0 truncate text-[17px] font-semibold text-tx-strong">{title}</h2>
        {compact && tables.length && !blocked.length && !choosing ? (
          <button
            type="button"
            className="h-11 shrink-0 rounded-sm px-2 text-sm font-medium text-primary-ink"
            onClick={() => ui.setDraft({ replacing: true })}
          >
            Đổi bàn
          </button>
        ) : null}
        <Button
          variant="ghost"
          size="icon"
          className="size-11"
          aria-label="Đóng form"
          onClick={(e) => requestClose(e.currentTarget)}
        >
          <X />
        </Button>
      </div>

      {collapsed ? (
        <div className="flex shrink-0 flex-col gap-2 px-4 pt-3 pb-1 text-sm">
          <p className="m-0 flex items-start gap-2 text-tx-1">
            <MousePointerClick className="mt-0.5 size-4 shrink-0 text-primary-ink" aria-hidden />
            Chạm bàn trống trên sơ đồ. Thông tin đã nhập được giữ nguyên.
          </p>
          {choosing && !needsTable ? (
            <Button
              variant="outline"
              className="h-11 self-start border-strong"
              onClick={() => {
                ui.setDraft({ replacing: false })
                setAddingFrom(null)
              }}
            >
              Quay lại form
            </Button>
          ) : null}
        </div>
      ) : null}

      <div
        className={cn(
          "flex min-h-0 flex-1 scrollbar-thin flex-col overflow-x-hidden overflow-y-auto overscroll-contain pt-3 pb-[calc(16px+env(safe-area-inset-bottom))]",
          // Eight sections at gap-4 spend 112px on air alone. On the phone the
          // sheet is only ~440px tall, so that air is a quarter of what the
          // receptionist can see.
          compact ? "gap-2.5 px-4" : "gap-4 px-5",
          collapsed && "hidden",
        )}
      >
        <BottleEventReminder date={draft.date} />
        <section id="qf-guests" className="flex shrink-0 flex-col gap-2" aria-label="Số khách">
          <GuestMixInput value={guestMix} onChange={onGuest} />
          <FieldError>{shown.guests}</FieldError>
        </section>

        {/* Tên và SĐT chung một hàng, không nhãn riêng (12/12/2026): chữ gợi ý trong ô đã đủ nói.
            REC-BUG-013 (15/12/2026): máy hẹp dưới 400px (360px) không đủ chỗ cho bốn ô — "Số điện thoại" bị
            cắt — nên Tên chiếm riêng hàng đầu, SĐT và Mr/Ms xuống hàng hai. */}
        <section className="flex shrink-0 flex-col gap-1.5" aria-label="Khách">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 min-[400px]:flex-nowrap">
            <label htmlFor="qf-name" className="sr-only">
              {isB ? "Tên khách" : "Tên hoặc đặc điểm (tùy chọn)"}
            </label>
            <Input
              id="qf-name"
              className={cn(inputCls, "min-w-0 flex-1 basis-full px-2.5 min-[400px]:basis-0")}
              autoComplete="off"
              placeholder={isB ? "Tên khách" : "Tên / đặc điểm"}
              value={name}
              aria-invalid={!!shown.name}
              onChange={(e) => setName(e.target.value)}
            />
            <label htmlFor="qf-phone" className="sr-only">
              {isB ? "Số điện thoại" : "Số điện thoại (không bắt buộc)"}
            </label>
            <Input
              id="qf-phone"
              className={cn(inputCls, "tnum min-w-0 flex-1 px-2.5")}
              inputMode="tel"
              autoComplete="tel"
              maxLength={20}
              placeholder="Số điện thoại"
              value={phone}
              aria-invalid={!!shown.phone}
              onChange={(e) => setPhone(e.target.value)}
            />
            {isB ? (
              <HonorificPicker
                value={honorific}
                onChange={setHonorific}
                disabled={pending}
                className="gap-1 [&>button]:min-w-10 [&>button]:px-2"
              />
            ) : null}
          </div>
          <FieldError>{shown.name}</FieldError>
          <FieldError>{shown.phone}</FieldError>
          <CustomerSuggestions name={name} phone={phone} link={customerLink} />
        </section>

        {isB ? (
          // Hai cột có tiêu đề riêng, mỗi cột một hàng chỉ có ký hiệu (13/12/2026): trái là Loại khách
          // (O / N, chọn một), phải là Icon (chọn nhiều). Tên đầy đủ nằm ở aria-label và title.
          <section className="grid shrink-0 grid-cols-[auto_1fr] gap-2.5" aria-label="Loại khách và icon">
            <div className="flex min-w-0 flex-col gap-1.5">
              <span id="qf-kind-label" className={label12}>
                Loại khách
              </span>
              <div role="radiogroup" aria-labelledby="qf-kind-label" className="grid grid-cols-2 gap-1.5">
                {(
                  [
                    ["RETURNING", "O", "Đã từng đặt bàn"],
                    ["NEW", "N", "Chưa từng đặt bàn"],
                  ] as const
                ).map(([value, glyph, full]) => {
                  const on = classification === value
                  return (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      aria-label={full}
                      title={full}
                      className={cn(chip(on), "grid h-10 w-11 place-items-center px-0")}
                      onClick={() => setPickedClass(on ? "UNCLASSIFIED" : value)}
                    >
                      <span
                        aria-hidden
                        className="grid size-6 place-items-center rounded-full border-[1.5px] border-current text-xs font-bold"
                      >
                        {glyph}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="flex min-w-0 flex-col gap-1.5 border-l border-border pl-2.5">
              <span className={label12}>Icon</span>
              <IconPicker
                compact
                isBirthday={isBirthday}
                onBirthdayChange={setIsBirthday}
                iconKeys={iconKeys}
                onIconKeysChange={setIconKeys}
                starLocked={starLockedBySource(source)}
              />
            </div>
          </section>
        ) : null}

        <section className="flex shrink-0 flex-col gap-3" aria-label="Thời gian">
          {isB ? (
            <>
              {/* Không còn khối Ngày (13/12/2026): ngày đặt là ngày đang xem trên sơ đồ, và dòng xác nhận
                  cạnh nút Đặt bàn đọc lại ngày đó. */}
              <BookingTimeStrip
                date={draft.date}
                value={draft.time}
                now={now}
                onChange={(time) => ui.setDraft({ time })}
              />
            </>
          ) : (
            <div className="flex items-baseline justify-between gap-2">
              <span className={label12}>Vào lúc</span>
              <span className="tnum text-sm">{fmtTime(now)} · bây giờ</span>
            </div>
          )}
        </section>

        {toWaitlist || (compact && tables.length === 1) ? null : (
          <section className="flex shrink-0 flex-col gap-2" aria-label="Bàn">
            <div className="flex items-baseline justify-between gap-2">
              <span className={label12}>Bàn</span>
              {compact ? null : <span className="text-xs text-tx-2">Chạm vị trí trống trên sơ đồ</span>}
            </div>
            {tables.length ? (
              <div className="flex flex-wrap items-center gap-2">
                {tables.map((id) => {
                  const bad = blocked.includes(id)
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-label={`Bỏ ${model.label(id)}`}
                      onClick={() => ui.toggleDraftTable(id)}
                      className={cn(
                        "tnum flex h-11 items-center gap-1.5 rounded-md border pr-2 pl-3 text-sm font-medium shadow-2xs transition-[transform,colors] active:scale-[0.97]",
                        bad
                          ? "border-st-noshow bg-st-noshow-tint text-st-noshow-ink"
                          : "border-primary bg-primary-tint text-primary-ink",
                      )}
                    >
                      {model.label(id)}
                      <X className="size-3.5" aria-hidden />
                    </button>
                  )
                })}
              </div>
            ) : (
              <div className="flex min-h-11 items-center rounded-lg border border-dashed border-border-strong bg-surface-2/40 px-3 text-xs text-tx-2">
                {!isB
                  ? "Chưa chọn bàn · nếu hết chỗ, đưa vào Bàn chờ"
                  : receptionist
                    ? "Chưa chọn bàn"
                    : "Chưa chọn bàn · có thể xếp sau"}
              </div>
            )}
            {suggestions.length > 0 && cap < Math.max(1, party) ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs text-tx-2">Gợi ý</span>
                {suggestions.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    aria-label={`Gợi ý ${t.code}`}
                    onClick={() => ui.toggleDraftTable(t.id)}
                    className="tnum flex h-11 items-center gap-1 rounded-md border border-border bg-surface-1 px-2.5 text-sm shadow-2xs transition-[background-color,transform] hover:bg-surface-2 active:scale-[0.97]"
                  >
                    {t.code} <span className="text-xs text-tx-2">{t.capacity}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </section>
        )}

        {isB ? (
          <>
            {/* Phiên và Nguồn chung một hàng, hai cột có tiêu đề như Loại khách | Icon (13/12/2026).
                Nguồn thành ô chọn để vừa một cột; Social thì hiện thêm ô chọn nền tảng ngay dưới. */}
            {/* REC-BUG-013 (15/12/2026): dưới 400px hai cột không đủ chỗ — 4 ô Nguồn còn ~31px, chữ đè nhau —
                nên Phiên và Nguồn xếp thành hai hàng; từ 400px giữ hai cột như cũ.
                P2-01 (26/12/2026): đo theo bề rộng khung form, vì trên máy tính form chỉ là cột hẹp bên phải. */}
            <section className="@container shrink-0" aria-label="Phiên và nguồn">
              <div className="grid grid-cols-1 gap-2 @min-[340px]:grid-cols-[auto_1fr]">
              <div className="flex min-w-0 flex-col gap-1.5">
                <span id="qf-session-label" className={label12}>
                  Phiên
                </span>
                <div role="radiogroup" aria-labelledby="qf-session-label" className="flex gap-1">
                  {sessionOptions.map((option) => {
                    const on = sessionNo === option.sessionNo
                    return (
                      <button
                        key={option.sessionNo}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        disabled={option.disabled && !on}
                        aria-label={`Phiên ${option.sessionNo} · ${option.label}`}
                        title={option.label}
                        className={cn(chip(on), "h-10 flex-1 px-0 disabled:opacity-45 @min-[340px]:w-8 @min-[340px]:flex-none")}
                        onClick={() => ui.setDraft({ sessionNo: option.sessionNo })}
                      >
                        {option.sessionNo}
                      </button>
                    )
                  })}
                </div>
              </div>
              <div className="flex min-w-0 flex-col gap-1.5 border-border @min-[340px]:border-l @min-[340px]:pl-2">
                <span id="qf-source-label" className={label12}>
                  Nguồn
                </span>
                {/* 13/12/2026: ô chọn nhỏ trên một dòng thay cho dropdown, chạm một lần là chọn. */}
                <div role="radiogroup" aria-labelledby="qf-source-label" className="grid grid-cols-4 gap-1">
                  {MAIN_SOURCE_BUTTONS.filter((b) => b.code).map((b) => {
                    const on = source === b.code
                    return (
                      <button
                        key={b.code}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        className={cn(chip(on), "h-10 min-w-0 px-0 text-[11px] leading-none tracking-tight whitespace-nowrap")}
                        onClick={() => changeSource(b.code!)}
                      >
                        {b.label}
                      </button>
                    )
                  })}
                </div>
                {socialPlatformSupported && source === "SOCIAL" ? (
                  <SocialPlatformSelect value={platform} onChange={setPlatform} invalid={!!shown.platform} />
                ) : null}
                <FieldError>{shown.platform}</FieldError>
              </div>
            </div>
            </section>

            {referrerKindOf(source) ? (
              <section className="flex shrink-0 flex-col" aria-label="Tag phụ của nguồn">
                <ReferrerPicker source={source} value={referrerIds} onChange={setReferrerIds} error={shown.referrers} />
              </section>
            ) : null}

            {/* Yêu cầu của khách xuống cuối form (13/12/2026), ngay trên dòng xác nhận và nút Đặt bàn. */}
            <section className="flex shrink-0 flex-col gap-1.5" aria-label="Yêu cầu">
              <label htmlFor="qf-note" className="sr-only">
                Yêu cầu của khách
              </label>
              <Textarea
                id="qf-note"
                aria-label="Ghi chú"
                rows={1}
                className="field-sizing-content min-h-11 resize-none text-base md:text-sm"
                placeholder="Yêu cầu của khách"
                value={note}
                aria-invalid={!!shown.note}
                onChange={(e) => setNote(e.target.value)}
              />
              <FieldError>{shown.note}</FieldError>
            </section>
          </>
        ) : null}

        {/* 13/12/2026: nút Đặt bàn không còn ghim dưới đáy; nó nằm cuối form, sau mục cuối cùng. */}
        <div className="flex shrink-0 flex-col gap-2 pt-1">{footerBody}</div>
      </div>

      {/* Khi đang chọn bàn trên sơ đồ (form thu gọn) khối nút vẫn nằm dưới cùng khung để còn bấm được. */}
      {collapsed ? (
        <div className="flex shrink-0 flex-col gap-2 border-t bg-popover px-4 pt-2.5 pb-[calc(12px+env(safe-area-inset-bottom))]">
          {footerBody}
        </div>
      ) : null}

      <AlertDialog open={confirmLeave} onOpenChange={setConfirmLeave}>
        <AlertDialogContent
          aria-label="Bỏ đơn đang nhập"
          size="sm"
          onCloseAutoFocus={(event) => {
            const target = resolveLeaveConfirmFocusTarget({
              discarded: discardedRef.current,
              invoker: returnFocusRef.current,
              findFallback: () => findVisibleFloorCreateControl(isB),
            })
            returnFocusRef.current = null
            discardedRef.current = false
            if (target) {
              event.preventDefault()
              target.focus()
            }
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Bỏ đơn đang nhập?</AlertDialogTitle>
            <AlertDialogDescription>Thông tin vừa nhập sẽ không được lưu.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus onClick={() => setConfirmLeave(false)}>
              Tiếp tục nhập
            </AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={discard}>
              Bỏ đơn
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
