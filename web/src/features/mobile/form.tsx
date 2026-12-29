import { CustomerSuggestions } from "@/components/customer-suggestions"
import { ReferrerPicker } from "@/components/referrer-picker"
import {
  iconKeysForSourceChange,
  referrerKindOf,
  starLockedBySource,
  validateReferrerSelection,
} from "@/domain/referrers"
import { GUESTS_REQUIRED_TEXT, guestMixTotal, newGuestMix } from "@/domain/guest-mix"
import { useGuestMixEnabled } from "@/domain/use-guest-mix-enabled"
import { chosenClassification, suggestedClassification, useCustomerLink } from "@/hooks/use-customer-link"
import { AlertTriangle, ChevronLeft } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type FocusEvent, type MutableRefObject } from "react"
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
import {
  bookingCalendarDate,
  bookingInstant,
  defaultBookingSlot,
  isAfterMidnight,
  slotLabel,
  validateBookingTime,
} from "@/domain/booking-rules"
import { GuestMixInput } from "@/components/guest-mix-input"
import { type BookingClassification, type BookingSourceCode } from "@/domain/enums"
import type { SessionNo } from "@/domain/models"
import { sessionChoices } from "@/features/floor/floor-visual-rules"
import {
  BookingTimePicker,
  SessionPicker,
  IconPicker,
  SourcePicker,
  HonorificPicker,
  honorificSupported,
  iconKeysSupported,
  socialPlatformSupported,
  type Honorific,
  type SocialPlatform,
} from "@/components/booking-pickers"
import { useAvailability, useVenueSettings } from "@/hooks/use-data"
import { useAction } from "@/hooks/use-action"
import { useIdempotencyKey } from "@/hooks/use-idempotency-key"
import { isPlausibleVnPhone, NOTE_PHONE_ERROR, noteHasPhoneNumber } from "@/lib/text"
import { addDays, fmtBusinessDate, fmtDayMonth } from "@/lib/time"
import { cn } from "@/lib/utils"
import { api } from "@/services"
import { bookingTableCanSelect } from "./booking-table-selection"
import { FloorCanvas } from "../floor/floor-canvas"
import { CapacityWarning } from "../floor/capacity-warning"
import { useM, type FormRequest } from "./context"
import { codesOf } from "./model"
import { useRestoreTriggerFocus } from "./overlay-focus"
import { BottleEventReminder } from "@/features/bottle-events/bottle-event-reminder"
import { useBackLayer } from "@/lib/use-back-layer"
import { selectedCapacity, walkInBlockReason, walkInPickableIds, walkInSelectionIssues } from "./walk-in-selection"
import { bookingSelectionIssues, bookingTableBadge, isTableAvailableForBooking } from "./booking-table-selection"

interface Option {
  key: string
  ids: number[]
  label: string
  sub: string
}

const field =
  "h-12 w-full rounded-xl border border-input bg-background px-3.5 text-base text-tx-1 shadow-[var(--shadow-xs)] outline-none transition-[border-color,box-shadow] hover:border-border-strong focus:border-primary focus:ring-[3px] focus:ring-primary/20"

function scrollFocusedIntoView(event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) {
  const el = event.currentTarget
  if (typeof window === "undefined") return
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
  window.requestAnimationFrame(() => {
    el.scrollIntoView({ block: "nearest", behavior: reduced ? "auto" : "smooth" })
  })
}

/** Full-screen "Tạo đơn đặt bàn": Đặt trước / Walk-in. Rules come from domain/booking-rules.ts (same as Desktop). */
export function FormScreen({
  req,
  onClose,
  parentOpen = true,
  requestCloseRef,
  onBackToTable,
}: {
  req: FormRequest
  onClose: () => void
  parentOpen?: boolean
  requestCloseRef?: MutableRefObject<(() => void) | null>
  /** Nút Back đóng form mở từ cửa sổ bàn: mở lại cửa sổ đó. */
  onBackToTable?: (tableId: number) => void
}) {
  const m = useM()
  const isReceptionist = m.role === "RECEPTIONIST"
  const { run, pending } = useAction()
  const quickTimes = useVenueSettings().data?.quickTimes ?? []
  const preset = useMemo(() => req.tableIds ?? [], [req.tableIds])
  const mode = req.mode
  const [guestMix, setGuestMix] = useState(() => newGuestMix(preset.length ? Math.min(8, preset.length * 4) : 4))
  const [dateIdx, setDateIdx] = useState(() =>
    req.date
      ? Math.max(0, Math.round((Date.parse(`${req.date}T00:00:00Z`) - Date.parse(`${m.today}T00:00:00Z`)) / 86_400_000))
      : 0,
  )
  const [slot, setSlot] = useState<string | null>(() => defaultBookingSlot(req.date ?? m.today, m.now))
  const [checked, setChecked] = useState(preset.length > 0)
  const [sessionNo, setSessionNo] = useState<SessionNo>(req.sessionNo ?? 1)
  const [choice, setChoice] = useState<Option | null>(
    preset.length ? { key: "preset", ids: preset, label: codesOf(preset, m.model), sub: "" } : null,
  )
  const [phone, setPhone] = useState("")
  const [name, setName] = useState("")
  const [source, setSource] = useState<BookingSourceCode>("HOTLINE")
  const [platform, setPlatform] = useState<SocialPlatform | "">("")
  // null = Lễ tân chưa chọn: hiện theo khách vừa gắn, và để máy chủ tự điền.
  const [pickedClass, setPickedClass] = useState<BookingClassification | null>(null)
  const [isBirthday, setIsBirthday] = useState(false)
  const [iconKeys, setIconKeys] = useState<string[]>([])
  // 20/12/2026: tag phụ của nguồn — cổ đông (nhiều) hoặc nhân viên (một).
  const [referrerIds, setReferrerIds] = useState<number[]>([])
  const [honorific, setHonorific] = useState<Honorific | null>(null)
  const [note, setNote] = useState("")
  const [tried, setTried] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [selectionMessage, setSelectionMessage] = useState<string | null>(null)
  const leaveFocus = useRestoreTriggerFocus(confirmLeave, { suppressRestore: !parentOpen })
  const leavingByBackRef = useRef(false)

  useEffect(() => {
    if (!requestCloseRef) return
    requestCloseRef.current = () => {
      leavingByBackRef.current = false
      if (dirty) setConfirmLeave(true)
      else onClose()
    }
    return () => {
      requestCloseRef.current = null
    }
  }, [dirty, onClose, requestCloseRef])

  const returnTableId = onBackToTable ? req.returnTableId : undefined
  const leaveByBack = () => {
    if (returnTableId !== undefined) onBackToTable?.(returnTableId)
    else onClose()
  }
  // Giữ sẵn chỗ của cửa sổ bàn dưới form, xem `use-back-layer.ts`.
  useBackLayer({ open: parentOpen && returnTableId !== undefined, onBack: () => "close" })
  useBackLayer({
    open: parentOpen,
    onBack: () => {
      if (pending) return "stay"
      if (dirty) {
        leavingByBackRef.current = true
        setConfirmLeave(true)
        return "stay"
      }
      leaveByBack()
      return "close"
    },
  })
  useBackLayer({
    open: parentOpen && confirmLeave,
    onBack: () => {
      setConfirmLeave(false)
      return "close"
    },
  })

  const isBooking = mode === "booking"
  const bd = addDays(m.today, dateIdx)
  const detailsRequired = useGuestMixEnabled()
  const guests = guestMixTotal(guestMix)
  const guestsMissing = guests === 0
  const guestsLabel = guestsMissing ? "chưa chọn số khách" : `${guests} khách`
  const customerLink = useCustomerLink(name, phone, (guest) => {
    setName(guest.name)
    setPhone(guest.phone)
    setDirty(true)
  })
  const { linked } = customerLink
  const classification = pickedClass ?? suggestedClassification(linked)
  const timeErr = isBooking ? validateBookingTime(bd, slot, m.now, undefined, quickTimes) : null
  const at = isBooking && slot && !timeErr ? bookingInstant(bd, slot) : null
  const nextDay = !!at && !!slot && isAfterMidnight(slot)
  const slotText =
    at && slot ? `${slotLabel(slot)}${nextDay ? ` (sáng ${fmtDayMonth(bookingCalendarDate(bd, slot))})` : ""}` : ""
  const phoneOk = !phone.trim() || isPlausibleVnPhone(phone)
  const nameMissing = isBooking && !name.trim() && (detailsRequired || (!phone.trim() && !linked))
  const noteBad = noteHasPhoneNumber(note)
  const referrerErr = isBooking ? validateReferrerSelection(source, referrerIds) : null
  const platformErr =
    isBooking && socialPlatformSupported && source === "SOCIAL" && !platform
      ? "Vui lòng chọn nền tảng mạng xã hội."
      : null
  const errTime = isBooking && !!timeErr && (tried || !!slot)
  const errGuest = tried && (nameMissing || !phoneOk)

  const isSameBusinessDate = m.model.floor?.businessDate ? bd === m.model.floor.businessDate : bd === m.today
  const bookableZoneIds = useMemo(
    () => new Set(m.model.catalog?.zones.filter((zone) => zone.isBookable).map((zone) => zone.id) ?? []),
    [m.model.catalog],
  )

  // Phiên 1/2/3 (chốt 05/12/2026): availability và booking đều đi theo phiên đang chọn.
  const availability = useAvailability(isBooking && checked ? at : null, guests, sessionNo)
  const avail = availability.isPlaceholderData || availability.isError ? undefined : availability.data
  const availMap = useMemo(() => new Map((avail?.tables ?? []).map((t) => [t.tableId, t])), [avail?.tables])

  const bookingIds = isBooking ? (choice?.ids ?? []) : []
  // Nút phiên tắt theo đúng những bàn đang chọn; chưa chọn bàn thì cả ba phiên còn mở.
  const sessionOptions = sessionChoices(bookingIds.map((id) => m.model.states.get(id)?.sessions))
  const bookingAnchor = m.model.byId.get(bookingIds[0])
  const bookingPickable = new Set(
    m.model.tables
      .filter((table) => bookingTableCanSelect(table, availMap.get(table.id), bookingAnchor))
      .map((table) => table.id),
  )
  const bookingSelectionError = !bookingIds.length
    ? null
    : !avail
      ? "Chưa xác minh được bàn cho giờ và ngày đã chọn."
      : bookingIds.some((id) => !bookingPickable.has(id))
        ? "Bàn đã chọn không còn khả dụng. Chọn lại trên sơ đồ."
        : null

  const presetIssues = useMemo(() => {
    if (!isBooking || !preset.length) return []
    return bookingSelectionIssues(
      preset,
      m.model.byId,
      m.model.states,
      availMap,
      bookableZoneIds,
      isSameBusinessDate,
      guests,
    )
  }, [isBooking, preset, guests, m.model.byId, m.model.states, availMap, bookableZoneIds, isSameBusinessDate])

  const presetBadge = useMemo(() => {
    if (!preset.length) return null
    const firstTable = m.model.byId.get(preset[0])
    if (!firstTable) return "Không khả dụng"
    return bookingTableBadge(firstTable, m.model.states.get(preset[0]), availMap.get(preset[0]), isSameBusinessDate)
  }, [preset, m.model.byId, m.model.states, availMap, isSameBusinessDate])

  const choiceIssues = useMemo(() => {
    if (!isBooking || !choice?.ids.length) return []
    return bookingSelectionIssues(
      choice.ids,
      m.model.byId,
      m.model.states,
      availMap,
      bookableZoneIds,
      isSameBusinessDate,
      guests,
    )
  }, [isBooking, choice, guests, m.model.byId, m.model.states, availMap, bookableZoneIds, isSameBusinessDate])

  const options = useMemo<Option[]>(() => {
    if (!checked || !isBooking) return []
    const fits = m.model.tables
      .filter((t) => t.kind === "TABLE" && bookableZoneIds.has(t.zoneId))
      .filter((t) =>
        isTableAvailableForBooking(
          t,
          m.model.states.get(t.id),
          availMap.get(t.id),
          bookableZoneIds,
          isSameBusinessDate,
          guests,
        ),
      )
      .sort((a, b) => a.capacity - b.capacity || a.code.localeCompare(b.code))
      .slice(0, 6)
      .map((t) => ({
        key: `t${t.id}`,
        ids: [t.id],
        label: t.code,
        sub: `${t.capacity} chỗ`,
      }))
    const combos = (avail?.combinations ?? [])
      .filter((c) => c.available)
      .slice(0, 2)
      .flatMap((c) => {
        const v = m.model.catalog?.combinations.find((x) => x.id === c.combinationId)
        return v
          ? [
              {
                key: `c${v.id}`,
                ids: v.memberIds,
                label: v.displayName,
                sub: `${codesOf(v.memberIds, m.model)}, ${c.capacity} chỗ`,
              },
            ]
          : []
      })
    const list = [...fits, ...combos]
    const isPresetFree = preset.length > 0 && presetIssues.length === 0
    if (isPresetFree && !list.some((o) => o.ids.join() === preset.join())) {
      const presetCap = selectedCapacity(preset, m.model.byId)
      list.unshift({
        key: "preset",
        ids: preset,
        label: codesOf(preset, m.model),
        sub: `${presetCap} chỗ, chọn từ sơ đồ`,
      })
    }
    return list
  }, [
    checked,
    guests,
    isBooking,
    avail?.combinations,
    availMap,
    m.model,
    preset,
    presetIssues.length,
    bookableZoneIds,
    isSameBusinessDate,
  ])

  const selectedWalkInIds = useMemo(() => (!isBooking ? (choice?.ids ?? []) : []), [choice, isBooking])
  const walkInPickable = useMemo(
    () => walkInPickableIds(m.model.tables, m.model.states, bookableZoneIds, selectedWalkInIds),
    [m.model.tables, m.model.states, bookableZoneIds, selectedWalkInIds],
  )
  const walkInCapacity = selectedCapacity(selectedWalkInIds, m.model.byId)
  const walkInIssues = walkInSelectionIssues(selectedWalkInIds, m.model.byId, m.model.states, bookableZoneIds)
  const walkInReady = selectedWalkInIds.length > 0 && walkInIssues.length === 0
  const activeIds = isBooking ? bookingIds : selectedWalkInIds

  const reset = () => {
    setChecked(!!choice)
    setSelectionMessage(null)
  }
  const touch = () => setDirty(true)
  const choiceIsBlocked = isBooking && choiceIssues.length > 0
  const tableLabel = choice
    ? `Bàn ${choice.label}${choiceIsBlocked ? " (không khả dụng)" : ""}`
    : isBooking
      ? "chưa chọn bàn"
      : "chưa có bàn"
  const dayOffsets = Array.from({ length: 7 }, (_, i) => i)
  if (dateIdx > 6) dayOffsets.push(dateIdx)
  const days = dayOffsets.map((i) => {
    const [wd, dm] = fmtBusinessDate(addDays(m.today, i), "short").split(", ")
    return { offset: i, top: i === 0 ? "Hôm nay" : wd, day: dm }
  })

  const toggleBookingTable = (id: number) => {
    const next = bookingIds.includes(id) ? bookingIds.filter((tableId) => tableId !== id) : [...bookingIds, id]
    setChoice(next.length ? { key: "booking-map", ids: next, label: codesOf(next, m.model), sub: "" } : null)
    setSelectionMessage(null)
    touch()
  }

  const toggleWalkInTable = (id: number) => {
    const current = selectedWalkInIds
    const selected = current.includes(id)
    const table = m.model.byId.get(id)
    if (!selected && table) {
      const anchor = current.length ? m.model.byId.get(current[0]) : undefined
      const reason = walkInBlockReason(table, m.model.states, bookableZoneIds, anchor)
      if (reason) {
        setSelectionMessage(reason)
        return
      }
    }
    const next = selected ? current.filter((tableId) => tableId !== id) : [...current, id]
    setChoice(next.length ? { key: "map", ids: next, label: codesOf(next, m.model), sub: "" } : null)
    setSelectionMessage(null)
    touch()
  }

  const explainBlockedWalkInTable = (id: number) => {
    const table = m.model.byId.get(id)
    if (!table) return setSelectionMessage(`Bàn #${id} không còn trong sơ đồ.`)
    const anchor = selectedWalkInIds.length ? m.model.byId.get(selectedWalkInIds[0]) : undefined
    setSelectionMessage(
      walkInBlockReason(table, m.model.states, bookableZoneIds, anchor) ?? `${m.model.label(id)} không thể chọn.`,
    )
  }

  const [idempotencyKey, renewIdempotencyKey] = useIdempotencyKey()
  const submit = async () => {
    if (
      (isBooking ? nameMissing || !at || !!bookingSelectionError || !!platformErr || !!referrerErr : false) ||
      guestsMissing ||
      !phoneOk ||
      noteBad
    ) {
      setTried(true)
      return
    }
    const ids = choice?.ids ?? []
    if (isBooking && ids.length) {
      if (choiceIssues.length) {
        setTried(true)
        setSelectionMessage(`${choiceIssues[0]} Vui lòng chọn bàn trống khác hoặc bỏ chọn bàn để lưu chưa xếp bàn.`)
        return
      }
    }
    if (!isBooking && ids.length && !walkInReady) {
      setTried(true)
      setSelectionMessage(walkInIssues[0] ?? null)
      return
    }
    const ok = isBooking
      ? await run((o) =>
          api.createReservation({
            contactName: name.trim() || undefined,
            phone: phone.trim() || undefined,
            customerId: linked?.id,
            partySize: guests,
            guestMix,
            expectedAt: at!,
            sourceCode: source,
            socialPlatform: socialPlatformSupported && source === "SOCIAL" && platform ? platform : undefined,
            ...chosenClassification(pickedClass),
            isBirthday,
            iconKeys: iconKeysSupported && iconKeys.length ? iconKeys : undefined,
            honorific: honorificSupported && honorific ? honorific : undefined,
            ...(referrerKindOf(source) ? { referrerIds } : {}),
            note: note.trim() || undefined,
            tableIds: ids,
            sessionNo: ids.length ? sessionNo : 1,
            overrideReason: o,
            idempotencyKey,
          }),
        )
      : ids.length
        ? await run((o) =>
            api.seatWalkIn({
              tableIds: ids,
              guestCount: guests,
              guestMix,
              contactName: name.trim() || undefined,
              phone: phone.trim() || undefined,
              customerId: linked?.id,
              overrideReason: o,
              idempotencyKey,
            }),
          )
        : await run(() =>
            api.addWaitlist({
              kind: "WALK_IN",
              contactName: name.trim() || undefined,
              phone: phone.trim() || undefined,
              customerId: linked?.id,
              partySize: guests,
              guestMix,
              channel: "IN_PERSON",
              preferenceMode: "ANY",
              preferences: [],
              note: note.trim() || undefined,
              idempotencyKey,
            }),
          )
    if (ok) {
      renewIdempotencyKey()
      onClose()
    }
  }

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-background">
      <header className="gm-glass-chrome shrink-0 border-b border-border/70 bg-[var(--glass-chrome)] px-4 pt-[var(--top-safe)] pb-2.5 backdrop-blur-md">
        <div className="-ml-2 flex h-12 items-center gap-1.5">
          <button
            type="button"
            onClick={() => (dirty ? setConfirmLeave(true) : onClose())}
            aria-label="Quay lại"
            className="gm-press grid size-11 shrink-0 place-items-center rounded-xl text-tx-1 hover:bg-surface-2"
          >
            <ChevronLeft className="size-[22px]" aria-hidden />
          </button>
          <h1 className="m-0 text-[20px] font-bold tracking-[-0.02em] text-tx-strong">
            {isBooking ? "Tạo đơn đặt bàn" : "Mở bàn Walk-in"}
          </h1>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pt-4 pb-6">
        <BottleEventReminder date={isBooking ? bd : m.today} />
        <section className="flex flex-col gap-2">
          <h2 className="m-0 px-0.5 text-[15.5px] font-semibold tracking-[-0.01em] text-tx-strong">
            {isBooking ? "Số khách" : "Khách vừa đến"}
          </h2>
          <div className="flex flex-col gap-3.5 rounded-2xl border border-border bg-surface-1 p-4 shadow-[var(--shadow-xs)]">
            <GuestMixInput
              value={guestMix}
              onChange={(mix) => {
                setGuestMix(mix)
                // Chỉ tổng khách mới đổi chỗ phù hợp; xếp lại nhóm thì giữ bàn đã chọn.
                if (guestMixTotal(mix) !== guests) reset()
                touch()
              }}
            />
            {tried && guestsMissing ? (
              <span role="alert" className="text-[13px] font-medium text-st-noshow-ink">
                {GUESTS_REQUIRED_TEXT}
              </span>
            ) : null}
          </div>
        </section>

        <section className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between px-0.5">
            <h2 className="m-0 text-[15.5px] font-semibold tracking-[-0.01em] text-tx-strong">Thông tin khách</h2>
            <span className="text-[12.5px] font-medium text-[var(--text-muted)]">
              {!isBooking ? "Không bắt buộc" : detailsRequired ? "Cần tên khách" : "Cần tên hoặc SĐT"}
            </span>
          </div>
          <div
            className={cn(
              "flex flex-col gap-3 rounded-2xl border bg-surface-1 p-4 shadow-[var(--shadow-xs)]",
              errGuest ? "border-st-noshow" : "border-border",
            )}
          >
            <div className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium text-tx-2">Tên khách</span>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  autoComplete="name"
                  value={name}
                  onFocus={scrollFocusedIntoView}
                  onChange={(e) => {
                    setName(e.target.value)
                    touch()
                  }}
                  placeholder={isBooking ? "Ví dụ: Chị Lan" : "Tên hoặc đặc điểm khách"}
                  className={cn(field, "min-w-0 flex-1")}
                />
                {isBooking ? (
                  <HonorificPicker
                    value={honorific}
                    onChange={(val) => {
                      setHonorific(val)
                      touch()
                    }}
                    size="lg"
                  />
                ) : null}
              </div>
            </div>
            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium text-tx-2">Số điện thoại (không bắt buộc)</span>
              <input
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                value={phone}
                onFocus={scrollFocusedIntoView}
                onChange={(e) => {
                  setPhone(e.target.value)
                  touch()
                }}
                placeholder="09xx xxx xxx"
                className={field}
              />
            </label>
            <CustomerSuggestions name={name} phone={phone} link={customerLink} />
            {errGuest ? (
              <span role="alert" className="text-[13px] font-medium text-st-noshow-ink">
                {!phoneOk
                  ? "SĐT chưa đúng định dạng (10 số, bắt đầu bằng 0)."
                  : detailsRequired
                    ? "Cần nhập tên khách."
                    : "Nhập ít nhất tên hoặc số điện thoại."}
              </span>
            ) : null}
            {isBooking ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-[13px] font-medium text-tx-2">Khách đã từng / chưa từng đặt bàn</span>
                <div
                  role="radiogroup"
                  aria-label="Khách đã từng / chưa từng đặt bàn"
                  className="grid grid-cols-2 gap-2"
                >
                  <button
                    type="button"
                    role="radio"
                    aria-checked={classification === "RETURNING"}
                    className={cn(
                      "gm-press h-12 rounded-xl border px-2 text-[13px] leading-tight font-medium",
                      classification === "RETURNING"
                        ? "border-primary bg-primary-tint font-semibold text-primary-ink"
                        : "border-border-strong bg-background text-tx-1 hover:bg-surface-2",
                    )}
                    onClick={() => {
                      setPickedClass(classification === "RETURNING" ? "UNCLASSIFIED" : "RETURNING")
                      touch()
                    }}
                  >
                    Đã từng đặt bàn
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={classification === "NEW"}
                    className={cn(
                      "gm-press h-12 rounded-xl border px-2 text-[13px] leading-tight font-medium",
                      classification === "NEW"
                        ? "border-primary bg-primary-tint font-semibold text-primary-ink"
                        : "border-border-strong bg-background text-tx-1 hover:bg-surface-2",
                    )}
                    onClick={() => {
                      setPickedClass(classification === "NEW" ? "UNCLASSIFIED" : "NEW")
                      touch()
                    }}
                  >
                    Chưa từng đặt bàn
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </section>

        {isBooking ? (
          <section className="flex flex-col gap-2">
            <h2 className="m-0 px-0.5 text-[15.5px] font-semibold tracking-[-0.01em] text-tx-strong">Thời gian</h2>
            <div className="flex flex-col gap-3.5 rounded-2xl border border-border bg-surface-1 p-4 shadow-[var(--shadow-xs)]">
              <div className="flex flex-col gap-2">
                <span className="text-[13px] font-medium text-tx-2">Ngày</span>
                <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-0.5">
                  {days.map((d) => {
                    const on = dateIdx === d.offset
                    return (
                      <button
                        key={d.offset}
                        type="button"
                        aria-pressed={on}
                        onClick={() => {
                          setDateIdx(d.offset)
                          reset()
                          touch()
                        }}
                        className={cn(
                          "gm-press flex h-14 min-w-[68px] shrink-0 flex-col items-center justify-center gap-px rounded-xl border px-2.5",
                          on
                            ? "border-tx-strong bg-tx-strong text-background shadow-[var(--shadow-xs)]"
                            : "border-border bg-background text-tx-1 hover:border-border-strong",
                        )}
                      >
                        <span className="text-[11.5px] opacity-85">{d.top}</span>
                        <span className="tnum text-[15px] font-semibold">{d.day}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
              <div className="border-t border-border pt-3.5">
                <SessionPicker
                  value={sessionNo}
                  onChange={(next) => {
                    setSessionNo(next)
                    touch()
                  }}
                  choices={sessionOptions}
                />
              </div>
              <div className="border-t border-border pt-3.5">
                <BookingTimePicker
                  date={bd}
                  value={slot ?? ""}
                  now={m.now}
                  error={errTime ? timeErr : null}
                  quickTimes={quickTimes}
                  onChange={(time) => {
                    setSlot(time)
                    reset()
                    touch()
                  }}
                />
              </div>
              <Button
                type="button"
                variant="outline"
                size="lg"
                onClick={() => (timeErr ? setTried(true) : setChecked(true))}
                className="h-12 w-full rounded-xl border-primary/60 bg-primary-tint text-[15px] font-semibold text-primary-ink hover:bg-primary-tint"
              >
                Kiểm tra bàn trống
              </Button>
            </div>
          </section>
        ) : null}

        {checked ? (
          <section className="flex flex-col gap-2.5">
            <div className="flex items-baseline justify-between px-0.5">
              <h2 className="m-0 text-[15.5px] font-semibold tracking-[-0.01em] text-tx-strong">Chọn bàn</h2>
              <span className="tnum text-[13px] font-medium text-[var(--text-muted)]">
                {isBooking ? slotText : "Lúc này"}, {guestsLabel}
              </span>
            </div>
            {isBooking && m.model.catalog ? (
              <>
                <div className="relative h-[min(50dvh,440px)] min-h-64 overflow-hidden rounded-2xl border border-border bg-floor shadow-[var(--shadow-xs)]">
                  <FloorCanvas
                    className="absolute inset-0"
                    tables={m.model.tables}
                    zones={m.model.catalog.zones}
                    mode="availability"
                    availability={availMap}
                    selectedIds={bookingIds}
                    pickable={bookingPickable}
                    now={m.now}
                    onTableClick={toggleBookingTable}
                    onBlockedTableClick={(id) =>
                      setSelectionMessage(availMap.get(id)?.reason ?? "Bàn này chưa khả dụng cho lịch đã chọn.")
                    }
                    ariaLabel="Sơ đồ chọn bàn đặt trước"
                  />
                </div>
                {bookingSelectionError || selectionMessage ? (
                  <p role="status" className="m-0 text-sm font-medium text-st-late-ink">
                    {bookingSelectionError ?? selectionMessage}
                  </p>
                ) : null}
                {availability.isError ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-11 rounded-xl"
                    onClick={() => void availability.refetch()}
                  >
                    Tải lại bàn khả dụng
                  </Button>
                ) : null}
              </>
            ) : null}
            {isBooking ? (
              <>
                {presetIssues.length > 0 ? (
                  <div
                    role="status"
                    aria-label={`Bàn ${codesOf(preset, m.model)} không khả dụng`}
                    className="flex flex-col gap-1.5 rounded-2xl border border-st-reserved/30 bg-st-reserved-tint px-4 py-3 text-tx-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[15px] font-semibold text-tx-strong">Bàn {codesOf(preset, m.model)}</span>
                      <span className="rounded-full bg-st-reserved/20 px-2.5 py-0.5 text-xs font-semibold text-st-reserved-ink">
                        {presetBadge}
                      </span>
                    </div>
                    <span className="text-[13px] text-tx-2">
                      {presetIssues[0]} Vui lòng chọn bàn trống khác bên dưới hoặc lưu booking chưa xếp bàn.
                    </span>
                    {choice?.key === "preset" ? (
                      <button
                        type="button"
                        onClick={() => {
                          setChoice(null)
                          setSelectionMessage(null)
                          touch()
                        }}
                        className="gm-press inline-flex min-h-11 items-center self-start text-[13px] font-semibold text-primary-ink underline"
                      >
                        Bỏ chọn bàn này
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {options.length ? (
                  <div role="radiogroup" aria-label="Bàn trống" className="flex flex-wrap gap-2">
                    {options.map((o) => {
                      const on =
                        choice?.key === o.key || (choice?.key === "preset" && o.ids.join() === choice.ids.join())
                      return (
                        <button
                          key={o.key}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          onClick={() => {
                            setChoice(on ? null : o)
                            setSelectionMessage(null)
                            touch()
                          }}
                          className={cn(
                            "gm-press flex min-h-12 flex-col items-start justify-center rounded-xl border px-3.5 py-1.5 text-tx-1 shadow-[var(--shadow-xs)]",
                            on
                              ? "border-primary bg-primary-tint"
                              : "border-border bg-surface-1 hover:border-border-strong",
                          )}
                        >
                          <span className={cn("text-[15px] font-semibold", on ? "text-primary-ink" : "text-tx-strong")}>
                            {o.label}
                          </span>
                          {o.sub ? <span className="tnum text-xs text-[var(--text-muted)]">{o.sub}</span> : null}
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <div className="rounded-2xl border border-st-late/25 bg-st-late-tint px-4 py-3.5 text-[14px] text-pretty text-tx-1">
                    Không còn bàn trống{guestsMissing ? "" : ` cho ${guests} khách`} lúc {slotText}. Vẫn có thể lưu booking chưa có bàn.
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-col gap-3">
                <p className="m-0 text-[13px] text-pretty text-tx-2">
                  Chạm trực tiếp lên bàn hoặc ghế trống. Có thể chọn thêm bàn ở khu khác (bàn thường không ghép với ghế Bar).
                </p>
                <div className="relative h-[min(58dvh,500px)] min-h-[360px] overflow-hidden rounded-2xl border border-border bg-floor shadow-[var(--shadow-xs)]">
                  {m.model.catalog ? (
                    <FloorCanvas
                      className="absolute inset-0"
                      tables={m.model.tables}
                      zones={m.model.catalog.zones}
                      mode="live"
                      states={m.model.states}
                      groups={m.model.floor?.groups}
                      selectedIds={selectedWalkInIds}
                      pickable={walkInPickable}
                      now={m.now}
                      onTableClick={toggleWalkInTable}
                      onBlockedTableClick={explainBlockedWalkInTable}
                      onBackgroundClick={() => setSelectionMessage(null)}
                      ariaLabel="Sơ đồ bàn để chọn trực tiếp cho khách Walk-in"
                    />
                  ) : (
                    <div className="grid h-full place-items-center px-6 text-center text-sm text-subtle">
                      Đang tải sơ đồ bàn…
                    </div>
                  )}
                </div>
                <div
                  className={cn(
                    "flex flex-col gap-1 rounded-2xl border px-4 py-3",
                    walkInReady ? "border-primary bg-primary-tint" : "border-border bg-surface-1",
                  )}
                  role="status"
                  aria-live="polite"
                >
                  <span className="text-[14px] font-semibold text-tx-strong">
                    {selectedWalkInIds.length ? `Đã chọn: ${codesOf(selectedWalkInIds, m.model)}` : "Chưa chọn bàn"}
                  </span>
                  <span className={cn("tnum text-[13px]", walkInReady ? "text-primary-ink" : "text-tx-2")}>
                    Sức chứa: {walkInCapacity} chỗ{guestsMissing ? "" : ` cho ${guests} khách`}
                  </span>
                  {walkInIssues[0] || selectionMessage ? (
                    <span className="text-[13px] font-medium text-st-noshow-ink" role="alert">
                      {walkInIssues[0] ?? selectionMessage}
                    </span>
                  ) : walkInPickable.size === 0 ? (
                    <span className="text-[13px] font-medium text-st-late-ink">
                      Không có bàn hợp lệ lúc này. Không chọn bàn để thêm khách vào danh sách chờ.
                    </span>
                  ) : null}
                </div>
              </div>
            )}
            <span className="text-xs leading-relaxed text-pretty text-subtle">
              {isBooking
                ? "Bàn chỉ được giữ khi máy chủ xác nhận lưu. Chọn bàn không có nghĩa là bàn đã bị khóa."
                : "Chọn bàn để mở ngay. Không chọn bàn thì khách vào danh sách chờ."}
            </span>
          </section>
        ) : null}

        {isBooking ? (
          <section className="flex flex-col gap-2">
            <h2 className="m-0 px-0.5 text-[15.5px] font-semibold tracking-[-0.01em] text-tx-strong">
              Yêu cầu & Nguồn đặt
            </h2>
            <div className="flex flex-col gap-3.5 rounded-2xl border border-border bg-surface-1 p-4 shadow-[var(--shadow-xs)]">
              <label className="flex flex-col gap-1.5">
                <span className="text-[13px] font-medium text-tx-2">Yêu cầu của khách (Ghi chú)</span>
                <textarea
                  rows={3}
                  value={note}
                  onFocus={scrollFocusedIntoView}
                  onChange={(e) => {
                    setNote(e.target.value)
                    touch()
                  }}
                  aria-invalid={noteBad}
                  placeholder="Sinh nhật, ghế trẻ em, khu yên tĩnh..."
                  className={cn(field, "h-auto resize-none py-3 leading-[1.45]", noteBad && "border-st-noshow")}
                />
                {noteBad ? (
                  <span className="text-[13px] font-medium text-st-noshow-ink">{NOTE_PHONE_ERROR}</span>
                ) : null}
              </label>

              <div className="flex flex-col gap-2">
                <span className="text-[13px] font-medium text-tx-2">Nguồn</span>
                <SourcePicker
                  source={source}
                  onSourceChange={(s) => {
                    setIconKeys((keys) => iconKeysForSourceChange(source, s, keys))
                    setReferrerIds([])
                    setSource(s)
                    touch()
                  }}
                  platform={platform}
                  onPlatformChange={(p) => {
                    setPlatform(p)
                    touch()
                  }}
                  error={tried ? platformErr : null}
                />
                <ReferrerPicker
                  source={source}
                  value={referrerIds}
                  onChange={(ids) => {
                    setReferrerIds(ids)
                    touch()
                  }}
                  error={tried ? referrerErr : null}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-[13px] font-medium text-tx-2">Icon</span>
                <IconPicker
                  isBirthday={isBirthday}
                  onBirthdayChange={(b) => {
                    setIsBirthday(b)
                    touch()
                  }}
                  iconKeys={iconKeys}
                  onIconKeysChange={(keys) => {
                    setIconKeys(keys)
                    touch()
                  }}
                  starLocked={starLockedBySource(source)}
                />
              </div>
            </div>
          </section>
        ) : !choice ? (
          <section className="flex flex-col gap-2">
            <h2 className="m-0 px-0.5 text-[15.5px] font-semibold tracking-[-0.01em] text-tx-strong">Ghi chú</h2>
            <div className="flex flex-col gap-3 rounded-2xl border border-border bg-surface-1 p-4 shadow-[var(--shadow-xs)]">
              <label className="flex flex-col gap-1.5">
                <span className="text-[13px] font-medium text-tx-2">Ghi chú</span>
                <textarea
                  rows={3}
                  value={note}
                  onFocus={scrollFocusedIntoView}
                  onChange={(e) => {
                    setNote(e.target.value)
                    touch()
                  }}
                  aria-invalid={noteBad}
                  placeholder="Ghi chú thêm..."
                  className={cn(field, "h-auto resize-none py-3 leading-[1.45]", noteBad && "border-st-noshow")}
                />
                {noteBad ? (
                  <span className="text-[13px] font-medium text-st-noshow-ink">{NOTE_PHONE_ERROR}</span>
                ) : null}
              </label>
            </div>
          </section>
        ) : null}
      </div>

      <footer className="gm-glass-chrome flex shrink-0 flex-col gap-2 border-t border-border/70 bg-surface-1/95 px-4 pt-3 pb-[calc(12px+var(--bottom-safe))] backdrop-blur-md">
        <span className="tnum truncate text-[13px] font-medium text-[var(--text-muted)]">
          {isBooking
            ? `${dateIdx === 0 ? "Hôm nay" : fmtBusinessDate(bd, "short")}, ${slotText || "chưa chọn giờ"}, ${guestsLabel}, ${tableLabel}`
            : `Walk-in, ${guestsLabel}, ${tableLabel}`}
        </span>
        {tried && (guestsMissing || nameMissing) ? (
          <span role="alert" className="text-[13px] font-medium text-st-noshow-ink">
            {guestsMissing ? GUESTS_REQUIRED_TEXT : detailsRequired ? "Cần nhập tên khách." : "Cần tên hoặc số điện thoại."}
          </span>
        ) : null}
        {isBooking && selectionMessage ? (
          <span role="alert" className="text-[13px] font-medium text-st-noshow-ink">
            {selectionMessage}
          </span>
        ) : null}
        <CapacityWarning tableIds={activeIds} byId={m.model.byId} party={guests} />
        <Button
          type="button"
          size="lg"
          onClick={() => void submit()}
          disabled={pending || (isBooking ? !!bookingSelectionError : selectedWalkInIds.length > 0 && !walkInReady)}
          aria-busy={pending}
          className="h-12 w-full rounded-xl text-[15px] font-semibold"
        >
          {pending
            ? "Đang gửi..."
            : isBooking
              ? "Đặt bàn"
              : choice
                ? `Mở bàn ${choice.label}`
                : "Thêm vào danh sách chờ"}
        </Button>
      </footer>

      <AlertDialog open={confirmLeave} onOpenChange={setConfirmLeave}>
        <AlertDialogContent
          data-gm
          data-gm-overlay-id={leaveFocus.overlayId}
          data-receptionist-frame={isReceptionist ? "true" : undefined}
          size="sm"
          onCloseAutoFocus={leaveFocus.onCloseAutoFocus}
          aria-label="Bỏ đơn đang nhập"
          className="max-w-[min(calc(100%-2rem),380px)] gap-4 rounded-2xl border-border bg-surface-1 p-5 shadow-[var(--shadow-float)]"
        >
          <AlertDialogHeader>
            <AlertDialogMedia className="size-11 rounded-xl bg-st-late-tint text-st-late-ink">
              <AlertTriangle className="size-5" aria-hidden />
            </AlertDialogMedia>
            <AlertDialogTitle className="text-[17px] font-semibold tracking-[-0.015em] text-tx-strong">
              Bỏ thông tin đã nhập?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[14px] leading-relaxed text-[var(--text-muted)]">
              Thông tin vừa nhập sẽ không được lưu.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="grid grid-cols-2 gap-2.5 pt-1">
            <AlertDialogCancel className="h-12 rounded-xl border-border-strong text-[15px] font-medium">
              Ở lại
            </AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setConfirmLeave(false)
                if (leavingByBackRef.current) leaveByBack()
                else onClose()
              }}
              className="h-12 rounded-xl text-[15px] font-semibold"
            >
              Bỏ
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
