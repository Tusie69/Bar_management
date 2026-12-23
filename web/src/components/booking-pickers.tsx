/**
 * Shared booking pickers for every booking form (Điều phối inline form, Đặt bàn sheet, mobile).
 * Rules live in domain/booking-rules.ts:
 * - GuestPicker: 1–8 in one tap, "9+" opens the input for whole numbers above 8. One row of 9.
 * - BookingTimePicker: venue quick times + hour/minute wheels (19:00 → 01:00, 5-minute step). R6, NA-13, TU-16.
 */
import { ChevronDown, ChevronLeft, ChevronRight, Clock } from "lucide-react"
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { SocialPlatformIcon } from "@/components/social-platform-icon"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { SOURCE_LABEL, type BookingSourceCode } from "@/domain/enums"
import {
  BOOKING_FIRST_SLOT,
  BOOKING_HOURS,
  BOOKING_LAST_SLOT,
  BOOKING_MINUTE_STEP,
  BOOKING_MINUTES,
  GUEST_OTHER_MIN,
  GUEST_QUICK,
  bookingCalendarDate,
  bookingInstant,
  isAfterMidnight,
  isBookingTime,
  isWithinBookingReceptionWindow,
  parseOtherGuests,
  snapToStrip,
  stripSlots,
  type GuestValue,
  usableQuickTimes,
} from "@/domain/booking-rules"
import { fmtDayMonth, type BusinessDate } from "@/lib/time"
import { cn } from "@/lib/utils"
import { EVENT_GUEST_EMOJI, EVENT_GUEST_LABEL, EventStickerIcon } from "@/features/floor/event-sticker"
import type { SessionNo } from "@/domain/models"

const chip = (on: boolean) =>
  cn(
    "tnum h-11 min-w-0 rounded-md border px-2 text-sm whitespace-nowrap outline-none select-none",
    "transition-[transform,background-color,border-color,color,box-shadow] duration-[var(--duration-hover)] ease-[var(--ease-spring-default)]",
    "active:scale-[0.97] active:duration-[var(--duration-press)] active:ease-[var(--ease-press)]",
    "focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/25",
    on
      ? "border-primary bg-primary-tint font-semibold text-primary-ink shadow-xs"
      : "border-border bg-surface-1 font-medium hover:border-border-strong hover:bg-surface-2",
    "disabled:cursor-not-allowed disabled:border-dashed disabled:border-border disabled:bg-transparent disabled:font-normal disabled:text-tx-3 disabled:active:scale-100",
  )

/**
 * Các nút phiên 1–5 của một bàn (feedback 04/12/2026, chốt 05/12/2026 — a Hưng; 5 phiên từ 14/12/2026).
 *
 * Số phiên là TÊN, không phải thứ tự vào: khách phiên 2 được phép đến trước phiên 1. Nút nào
 * đã có khách thì tắt, kèm trạng thái của khách đó, để Lễ tân không chọn rồi mới nhận lỗi 409.
 * `choices` do `sessionChoices` dựng từ sơ đồ, nên form nào cũng nói cùng một câu.
 */
export function SessionPicker({
  value,
  onChange,
  choices,
  note = "Số phiên là tên, không phải thứ tự vào",
}: {
  value: SessionNo
  onChange: (sessionNo: SessionNo) => void
  choices: ReadonlyArray<{ sessionNo: SessionNo; label: string; disabled: boolean }>
  note?: string
}) {
  const id = useId()
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <span id={`${id}-label`} className="text-xs text-tx-2">
          Phiên
        </span>
        <span className="text-xs text-tx-2">{note}</span>
      </div>
      <div role="radiogroup" aria-labelledby={`${id}-label`} className="flex flex-wrap gap-1.5">
        {choices.map((choice) => {
          const on = value === choice.sessionNo
          return (
            <button
              key={choice.sessionNo}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={choice.disabled && !on}
              aria-label={`Phiên ${choice.sessionNo} · ${choice.label}`}
              title={choice.label}
              className={cn(chip(on), "px-3")}
              onClick={() => onChange(choice.sessionNo)}
            >
              {choice.sessionNo}
              <span className="ml-1 text-[11px] font-normal">{choice.label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function GuestPicker({
  value,
  onChange,
  showErrors = false,
}: {
  value: GuestValue
  onChange: (v: GuestValue) => void
  /** Show "Số khác" errors even when the field is empty (after a submit attempt). */
  showErrors?: boolean
}) {
  const id = useId()
  const parsed = value.mode === "other" ? parseOtherGuests(value.otherText) : null
  const error = parsed && !parsed.ok && (showErrors || value.otherText.trim()) ? parsed.error : null
  const other = value.mode === "other"
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <span id={`${id}-label`} className="text-xs text-tx-2">
          Số khách
        </span>
      </div>
      <div role="radiogroup" aria-labelledby={`${id}-label`} className="grid grid-cols-9 gap-1 sm:gap-1.5">
        {GUEST_QUICK.map((n) => {
          const on = value.mode === "quick" && value.party === n
          return (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={`${n} khách`}
              className={chip(on)}
              onClick={() => onChange({ mode: "quick", party: n, otherText: "" })}
            >
              {n}
            </button>
          )
        })}
        {/* "9+" giữ cả hàng số khách trên một dòng; ô nhập chỉ hiện khi cần. */}
        <button
          type="button"
          role="radio"
          aria-checked={other}
          aria-label={`${GUEST_OTHER_MIN} khách trở lên`}
          className={chip(other)}
          onClick={() => {
            if (!other) onChange({ mode: "other", party: value.party, otherText: "" })
            requestAnimationFrame(() => document.getElementById(`${id}-other`)?.focus())
          }}
        >
          {GUEST_OTHER_MIN}+
        </button>
      </div>
      {other ? (
        <div className="flex flex-col gap-1.5">
          <input
            id={`${id}-other`}
            aria-label={`Số khách (${GUEST_OTHER_MIN} trở lên)`}
            className="tnum h-11 w-full rounded-md border border-input bg-surface-1 px-3 text-base shadow-xs transition-[border-color,box-shadow] outline-none placeholder:text-tx-3 focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/20 aria-[invalid=true]:border-st-noshow md:text-sm"
            inputMode="numeric"
            pattern="[0-9]*"
            enterKeyHint="done"
            autoComplete="off"
            placeholder={`Nhập số khách, từ ${GUEST_OTHER_MIN} trở lên`}
            value={value.mode === "other" ? value.otherText : ""}
            aria-invalid={!!error}
            aria-describedby={error ? `${id}-err` : undefined}
            onChange={(e) => {
              const text = e.target.value
              const p = parseOtherGuests(text)
              onChange({
                mode: "other",
                otherText: text,
                party: p.ok ? p.value : value.party,
              })
            }}
          />
          {error ? (
            <span id={`${id}-err`} role="alert" className="text-xs text-st-noshow-ink">
              {error}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

const WHEEL_ITEM = 44

/**
 * One wheel column on native scroll-snap. The column is the spinbutton (keyboard and screen readers);
 * the numbers are only touch targets. Scrolling picks a value only after the user touched the wheel,
 * so opening it never changes a saved time.
 */
function Wheel({
  label,
  items,
  value,
  onPick,
  isDisabled,
}: {
  label: string
  items: readonly string[]
  value: string
  onPick: (item: string) => void
  isDisabled: (item: string) => boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  const touched = useRef(false)
  const settle = useRef<number | undefined>(undefined)
  const index = items.indexOf(value)

  useLayoutEffect(() => {
    const el = ref.current
    if (el && index >= 0 && Math.round(el.scrollTop / WHEEL_ITEM) !== index) el.scrollTop = index * WHEEL_ITEM
  }, [index])
  useEffect(() => () => window.clearTimeout(settle.current), [])

  const onScroll = () => {
    if (!touched.current) return
    window.clearTimeout(settle.current)
    settle.current = window.setTimeout(() => {
      const el = ref.current
      if (!el) return
      const next = items[Math.min(items.length - 1, Math.max(0, Math.round(el.scrollTop / WHEEL_ITEM)))]
      if (isDisabled(next)) {
        if (index >= 0) el.scrollTo({ top: index * WHEEL_ITEM })
      } else {
        touched.current = false
        if (next !== value) onPick(next)
      }
    }, 90)
  }
  const step = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return
    event.preventDefault()
    const enabled = items.filter((item) => !isDisabled(item))
    const at = enabled.indexOf(value)
    const next =
      event.key === "ArrowDown"
        ? enabled[at + 1]
        : event.key === "ArrowUp"
          ? enabled[at - 1]
          : event.key === "Home"
            ? enabled[0]
            : enabled[enabled.length - 1]
    if (next && next !== value) onPick(next)
  }

  return (
    <div className="relative min-w-0 flex-1 overflow-hidden rounded-xl border border-border bg-surface-1 shadow-xs">
      <span className="block pt-1.5 text-center text-xs font-medium text-tx-2">{label}</span>
      <div className="relative h-[132px]">
        <span aria-hidden className="pointer-events-none absolute inset-x-0 top-11 h-11 bg-primary-tint" />
        <div
          ref={ref}
          role="spinbutton"
          tabIndex={0}
          aria-label={label}
          aria-valuenow={Number(value) || 0}
          aria-valuetext={value}
          data-wheel={label}
          onKeyDown={step}
          onScroll={onScroll}
          onPointerDown={() => (touched.current = true)}
          onWheel={() => (touched.current = true)}
          onTouchStart={() => (touched.current = true)}
          className="relative no-scrollbar h-full snap-y snap-mandatory overflow-y-auto overscroll-contain py-11 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          {items.map((item) => {
            const on = item === value
            const off = isDisabled(item)
            return (
              <button
                key={item}
                type="button"
                tabIndex={-1}
                aria-hidden
                data-value={item}
                disabled={off}
                onClick={() => {
                  if (!off && item !== value) onPick(item)
                }}
                className={cn(
                  "tnum block h-11 w-full snap-center text-center text-xl",
                  on ? "font-semibold text-tx-strong" : "text-tx-2",
                  off && "text-tx-3 line-through decoration-1",
                )}
              >
                {item}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

export function BookingTimePicker({
  date,
  value,
  now,
  onChange,
  error,
  legacyValue,
  quickTimes = [],
  compact = false,
}: {
  date: BusinessDate
  value: string
  now: Date
  onChange: (time: string) => void
  /** From validateBookingTime; shown under the picker. */
  error?: string | null
  /** catalog.venue.settings.quick_times. Without settings no quick button is shown. */
  quickTimes?: readonly string[]
  /** Existing out-of-window value: display it explicitly and preserve it until staff selects a valid time. */
  legacyValue?: string | null
  /** Phone sheet: put the quick times and the wheel toggle on one row. */
  compact?: boolean
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const quick = usableQuickTimes(quickTimes)
  const [hour = "", minute = ""] = value.split(":")
  const isPast = (hhmm: string) => bookingInstant(date, hhmm).getTime() < now.getTime()
  // Giờ đầu/cuối của khung chỉ nhận một phần số phút (MID9: 19 từ :30, 23 tới :30): lỡ chọn phút
  // ngoài khung thì kẹp về mép khung gần nhất.
  const pick = (h: string, m: string) => {
    const time = `${h}:${BOOKING_MINUTES.includes(m) ? m : "00"}`
    if (isWithinBookingReceptionWindow(time)) return onChange(time)
    onChange(h === BOOKING_FIRST_SLOT.slice(0, 2) ? BOOKING_FIRST_SLOT : BOOKING_LAST_SLOT)
  }
  const valid = isBookingTime(value)

  return (
    <div className={cn("flex flex-col", compact ? "gap-1.5" : "gap-2")}>
      <div className="flex items-baseline justify-between gap-2">
        {/* Bản gọn (khung đặt bàn trên điện thoại, 13/12/2026): chỉ nhãn "Giờ". Khung 19:00–01:00 đã do
            nút và con lăn tự giới hạn, còn ngày · giờ được đọc lại ở dòng xác nhận cạnh nút Đặt bàn. */}
        <span id={`${id}-label`} className="text-xs text-tx-2">
          {compact ? "Giờ" : "Giờ khách dự kiến đến"}
        </span>
        {compact ? null : (
          <span className="tnum text-xs text-tx-2">{`${BOOKING_FIRST_SLOT} đến ${BOOKING_LAST_SLOT} · phút cách ${BOOKING_MINUTE_STEP}`}</span>
        )}
      </div>
      {legacyValue ? (
        <p className="rounded-sm border border-st-late/40 bg-st-late-tint px-3 py-2 text-xs text-st-late-ink">
          Giờ hiện tại {legacyValue} nằm ngoài khung chọn. Giờ này được giữ nguyên nếu chỉ sửa thông tin khác; chọn giờ
          bên dưới nếu muốn đổi lịch.
        </p>
      ) : null}
      {quick.length ? (
        <div
          role="group"
          aria-label="Giờ nhanh"
          className={cn("grid gap-1.5", compact && quick.length <= 4 ? "grid-cols-5" : "grid-cols-4")}
        >
          {quick.map((time) => (
            <button
              key={time}
              type="button"
              aria-pressed={value === time}
              disabled={isPast(time)}
              className={chip(value === time)}
              onClick={() => onChange(time)}
            >
              {time}
            </button>
          ))}
          {compact && quick.length <= 4 ? (
            <button
              type="button"
              aria-expanded={open}
              aria-label={`Chọn giờ bằng con lăn, đang chọn ${value || "chưa có"}`}
              onClick={() => setOpen((v) => !v)}
              className="flex h-11 items-center justify-center gap-1 rounded-md border border-border bg-surface-1 text-sm font-medium shadow-xs transition-[transform,background-color,border-color] duration-[var(--duration-hover)] hover:border-border-strong hover:bg-surface-2 focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none active:scale-[0.97]"
            >
              {/* Giờ chọn bằng con lăn không có nút nhanh nào sáng: hiện ngay trên nút này. */}
              {valid && !quick.includes(value) ? (
                <span className="tnum font-semibold text-primary-ink">{value}</span>
              ) : (
                <Clock className="size-4 text-tx-2" aria-hidden />
              )}
              <ChevronDown
                className={cn("size-3.5 text-tx-2 transition-transform", open && "rotate-180")}
                aria-hidden
              />
            </button>
          ) : null}
        </div>
      ) : null}
      {compact && quick.length <= 4 ? null : (
        <button
          type="button"
          aria-expanded={open}
          aria-label={`Chọn giờ bằng con lăn, đang chọn ${value || "chưa có"}`}
          onClick={() => setOpen((v) => !v)}
          className="flex h-11 items-center justify-between rounded-md border border-border bg-surface-1 px-3 text-sm font-medium shadow-xs transition-[transform,background-color,border-color] duration-[var(--duration-hover)] hover:border-border-strong hover:bg-surface-2 focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none active:scale-[0.985]"
        >
          <div className="flex items-center gap-2">
            <Clock className="size-4 text-tx-2" aria-hidden />
            <span className="tnum text-base font-semibold">{value || "--:--"}</span>
            <span className="text-tx-2">Chọn bằng con lăn</span>
          </div>
          <ChevronDown className={cn("size-4 text-tx-2 transition-transform", open && "rotate-180")} aria-hidden />
        </button>
      )}
      {open ? (
        <div className="flex gap-2">
          <Wheel
            label="Giờ"
            items={BOOKING_HOURS}
            value={hour}
            onPick={(h) => pick(h, minute || "00")}
            isDisabled={(h) =>
              isPast(
                h === BOOKING_LAST_SLOT.slice(0, 2)
                  ? BOOKING_LAST_SLOT
                  : `${h}:${BOOKING_MINUTES[BOOKING_MINUTES.length - 1]}`,
              )
            }
          />
          <Wheel
            label="Phút"
            items={BOOKING_MINUTES}
            value={minute}
            onPick={(m) => pick(hour || BOOKING_HOURS[0]!, m)}
            isDisabled={(m) =>
              (!!hour && !isWithinBookingReceptionWindow(`${hour}:${m}`)) || (!!hour && isPast(`${hour}:${m}`))
            }
          />
        </div>
      ) : null}
      {/* Bản gọn chỉ nhắc khi qua nửa đêm, lúc ngày trên lịch khác ngày kinh doanh. */}
      {valid && !error && (!compact || isAfterMidnight(value)) ? (
        <p className="tnum text-xs text-pretty text-tx-2" aria-live="polite">
          {compact
            ? `Sáng ${fmtDayMonth(bookingCalendarDate(date, value))}, vẫn tính ca ${fmtDayMonth(date)}`
            : isAfterMidnight(value)
              ? `${value} là sáng ${fmtDayMonth(bookingCalendarDate(date, value))}, vẫn thuộc ngày kinh doanh ${fmtDayMonth(date)}.`
              : `${value} tối ${fmtDayMonth(date)}.`}
        </p>
      ) : null}
      {error && value ? (
        <span role="alert" className="text-xs text-st-noshow-ink">
          {error}
        </span>
      ) : null}
    </div>
  )
}

/** Số mốc nhìn thấy cùng lúc: mốc giữa + 2 mốc mỗi bên (13/12/2026). */
const STRIP_VISIBLE = 5

/**
 * Dải giờ vuốt ngang của form đặt bàn trên sơ đồ (13/12/2026), thay cho nút giờ nhanh và con lăn.
 *
 * Mốc 15 phút từ 19:00 tới 01:00, giờ đã qua bị ẩn. Mốc nằm giữa khung là giờ được chọn: vuốt rồi
 * thả, dải hít vào mốc gần nhất (scroll-snap) và chọn mốc đó; chạm một mốc thì mốc ấy trượt vào
 * giữa. Mũi tên trái/phải lùi/tiến 15 phút. Giờ không rơi đúng mốc (21:35, hay đã qua) được đưa
 * về mốc kế tiếp, để giờ trong form luôn là giờ đang nằm giữa dải.
 */
export function BookingTimeStrip({
  date,
  value,
  now,
  onChange,
}: {
  date: BusinessDate
  value: string
  now: Date
  onChange: (time: string) => void
}) {
  const id = useId()
  const ref = useRef<HTMLDivElement>(null)
  const settle = useRef<number | undefined>(undefined)
  const placed = useRef(false)
  /** Đích của lần trượt do máy (chạm mốc, phím): chưa tới đích thì chưa chốt giờ theo vị trí cuộn. */
  const target = useRef<number | null>(null)
  const slots = useMemo(() => stripSlots(date, now), [date, now])
  const index = slots.indexOf(value)
  const [center, setCenter] = useState(Math.max(0, index))
  const clamp = (i: number) => Math.min(slots.length - 1, Math.max(0, i))
  // Bề rộng một mốc = khung chia 5, để luôn thấy đúng 5 mốc dù khung rộng hay hẹp.
  const frame = useRef<HTMLDivElement>(null)
  const [itemW, setItemW] = useState(48)
  const hasSlots = slots.length > 0
  useLayoutEffect(() => {
    const el = frame.current
    if (!el) return
    const measure = () => setItemW(Math.max(40, Math.floor(el.clientWidth / STRIP_VISIBLE)))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [hasSlots])

  useEffect(() => {
    if (index >= 0) return
    const next = snapToStrip(value, slots)
    if (next && next !== value) onChange(next)
  }, [index, value, slots, onChange])

  useLayoutEffect(() => {
    const el = ref.current
    if (!el || index < 0) return
    const left = index * itemW
    // Lần đầu đặt thẳng vào chỗ, những lần sau (chạm mốc, phím mũi tên) trượt mượt.
    if (Math.abs(el.scrollLeft - left) > 1) {
      target.current = left
      el.scrollTo({ left, behavior: placed.current ? "smooth" : "instant" })
    }
    placed.current = true
  }, [index, itemW])
  useEffect(() => () => window.clearTimeout(settle.current), [])

  // Lăn chuột (13/12/2026): bánh xe chuột chỉ cuộn dọc, nên mỗi nấc lăn được đổi thành một mốc
  // sang trái/phải. Gắn tay vì React gắn `wheel` ở chế độ passive, không chặn được trang cuộn theo.
  const latest = useRef({ index, slots, value, onChange })
  useLayoutEffect(() => {
    latest.current = { index, slots, value, onChange }
  })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    let acc = 0
    const onWheel = (event: WheelEvent) => {
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return // touchpad vuốt ngang: để trình duyệt cuộn
      event.preventDefault()
      target.current = null
      acc += event.deltaY
      if (Math.abs(acc) < 40) return
      const { index: at, slots: list, value: current, onChange: pick } = latest.current
      const next = list[Math.min(list.length - 1, Math.max(0, at + Math.sign(acc)))]
      acc = 0
      if (next && next !== current) pick(next)
    }
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [slots.length])

  // Kéo bằng chuột (13/12/2026): trình duyệt chỉ tự cuộn ngang khi vuốt tay/touchpad, nhấn giữ chuột
  // rồi kéo thì không. Kéo quá 4px mới tính là kéo, để một cú bấm thường vẫn chọn mốc như cũ.
  const drag = useRef<{ x: number; left: number; moved: boolean; pointer: number } | null>(null)
  const justDragged = useRef(false)
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    target.current = null
    if (event.pointerType !== "mouse" || event.button !== 0 || !ref.current) return
    drag.current = { x: event.clientX, left: ref.current.scrollLeft, moved: false, pointer: event.pointerId }
  }
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    const el = ref.current
    if (!d || !el) return
    const dx = event.clientX - d.x
    if (!d.moved) {
      if (Math.abs(dx) < 4) return
      d.moved = true
      el.setPointerCapture(d.pointer)
      el.style.scrollSnapType = "none"
    }
    el.scrollLeft = d.left - dx
  }
  const endDrag = () => {
    const d = drag.current
    const el = ref.current
    drag.current = null
    if (!d?.moved || !el) return
    justDragged.current = true
    el.style.scrollSnapType = ""
    el.scrollTo({ left: clamp(Math.round(el.scrollLeft / itemW)) * itemW, behavior: "smooth" })
  }

  const onScroll = () => {
    const el = ref.current
    if (!el || !slots.length) return
    setCenter(clamp(Math.round(el.scrollLeft / itemW)))
    window.clearTimeout(settle.current)
    settle.current = window.setTimeout(() => {
      if (target.current !== null) {
        if (Math.abs(el.scrollLeft - target.current) > 1) return
        target.current = null
      }
      const slot = slots[clamp(Math.round(el.scrollLeft / itemW))]
      if (slot && slot !== value) onChange(slot)
    }, 120)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next =
      event.key === "ArrowRight"
        ? slots[index + 1]
        : event.key === "ArrowLeft"
          ? slots[index - 1]
          : event.key === "Home"
            ? slots[0]
            : event.key === "End"
              ? slots[slots.length - 1]
              : undefined
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return
    event.preventDefault()
    if (next && next !== value) onChange(next)
  }

  return (
    <div className="flex flex-col gap-1.5">
      <span id={`${id}-label`} className="text-xs text-tx-2">
        Giờ
      </span>
      {slots.length === 0 ? (
        <p className="m-0 text-sm text-tx-2">Ngày này đã hết giờ nhận đặt (đến {BOOKING_LAST_SLOT}).</p>
      ) : (
        // 13/12/2026: chỉ hiện 3 mốc (giữa + hai bên); hai mép là nút ‹ › to, để người tay to không
        // chạm nhầm vào mốc sát mép.
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label="Lùi 15 phút"
            disabled={index <= 0}
            onClick={() => index > 0 && onChange(slots[index - 1])}
            className={cn(chip(false), "grid h-12 w-11 shrink-0 place-items-center px-0")}
          >
            <ChevronLeft className="size-5" aria-hidden />
          </button>
          <div ref={frame} className="relative min-w-0 flex-1">
            <span
              aria-hidden
              style={{ width: itemW }}
              className="pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 rounded-md border border-primary bg-primary-tint"
            />
            <div
              ref={ref}
              role="slider"
              tabIndex={0}
              aria-labelledby={`${id}-label`}
              aria-valuemin={0}
              aria-valuemax={slots.length - 1}
              aria-valuenow={Math.max(0, index)}
              aria-valuetext={value}
              onScroll={onScroll}
              onKeyDown={onKeyDown}
              // Người dùng tự vuốt thì bỏ đích trượt cũ: vị trí họ thả tay mới là giờ được chọn.
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onClickCapture={(event) => {
                // Thả chuột sau khi kéo không được tính là bấm vào mốc nằm dưới con trỏ.
                if (!justDragged.current) return
                justDragged.current = false
                event.preventDefault()
                event.stopPropagation()
              }}
              onTouchStart={() => (target.current = null)}
              className="relative no-scrollbar flex cursor-grab snap-x snap-mandatory overflow-x-auto overscroll-x-contain rounded-md outline-none select-none focus-visible:ring-[3px] focus-visible:ring-primary/25 active:cursor-grabbing"
              style={{
                paddingInline: `calc(50% - ${itemW / 2}px)`,
              }}
            >
              {slots.map((slot, i) => {
                const on = i === center
                return (
                  <button
                    key={slot}
                    type="button"
                    tabIndex={-1}
                    aria-label={`Chọn ${slot}`}
                    onClick={() => slot !== value && onChange(slot)}
                    style={{ width: itemW }}
                    className={cn(
                      "tnum flex h-12 shrink-0 snap-center flex-col items-center justify-center leading-none transition-[color,font-size,opacity] duration-150",
                      on ? "text-[15px] font-semibold text-primary-ink" : "text-[13px] text-tx-2",
                      // Hai mốc ngoài cùng mờ một nửa để dải trông như còn lăn tiếp được (13/12/2026).
                      Math.abs(i - center) >= 2 && "opacity-50",
                    )}
                  >
                    {slot}
                    {isAfterMidnight(slot) ? <span className="mt-0.5 text-[10px] font-normal">sáng</span> : null}
                  </button>
                )
              })}
            </div>
          </div>
          <button
            type="button"
            aria-label="Tiến 15 phút"
            disabled={index < 0 || index >= slots.length - 1}
            onClick={() => index >= 0 && index < slots.length - 1 && onChange(slots[index + 1])}
            className={cn(chip(false), "grid h-12 w-11 shrink-0 place-items-center px-0")}
          >
            <ChevronRight className="size-5" aria-hidden />
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * The HTTP backend now stores reservations.social_platform (migration 0016) and
 * returns it in the booking payload, so the select is shown and required in both
 * modes. The server clears the platform whenever the source is not SOCIAL.
 */
export const socialPlatformSupported = true

export type SocialPlatform = "FB" | "IG" | "TIKTOK" | "THREADS" | "GG_REVIEW"

export const SOCIAL_PLATFORMS: ReadonlyArray<{ value: SocialPlatform; label: string }> = [
  { value: "FB", label: "FB" },
  { value: "IG", label: "IG" },
  { value: "TIKTOK", label: "TikTok" },
  { value: "THREADS", label: "Threads" },
  { value: "GG_REVIEW", label: "GG review" },
]

export const MAIN_SOURCE_BUTTONS: ReadonlyArray<{
  code: BookingSourceCode | null
  label: string
  disabled?: boolean
  disabledReason?: string
}> = [
  { code: null, label: "WK", disabled: true, disabledReason: "Chưa có mã nguồn WK từ API" },
  { code: "HOTLINE", label: "Hotline" },
  { code: "SOCIAL", label: "Social" },
  { code: "SHAREHOLDER", label: "Cổ đông" },
  { code: "STAFF", label: "Nhân sự" },
]

export function handleSourceChange(
  newSource: BookingSourceCode,
  currentSource: BookingSourceCode,
  onSourceChange: (s: BookingSourceCode) => void,
  onPlatformChange: (p: SocialPlatform | "") => void,
) {
  if (newSource === currentSource) return
  onSourceChange(newSource)
  onPlatformChange("")
}

export function validateSocialPlatform(
  source: BookingSourceCode,
  platform?: string | null,
  supported = socialPlatformSupported,
): string | null {
  if (supported && source === "SOCIAL" && !platform) {
    return "Vui lòng chọn nền tảng mạng xã hội."
  }
  return null
}

/** Ô chọn nền tảng khi nguồn là Social. Dùng chung cho mọi form đặt bàn. */
export function SocialPlatformSelect({
  value,
  onChange,
  invalid = false,
  id,
  describedBy,
  className,
}: {
  value?: SocialPlatform | string | null
  onChange: (platform: SocialPlatform) => void
  invalid?: boolean
  id?: string
  describedBy?: string
  className?: string
}) {
  const selected = SOCIAL_PLATFORMS.find((p) => p.value === value)
  const triggerRef = useRef<HTMLButtonElement>(null)
  // Danh sách mở ra ngoài form nên không thừa hưởng phông chữ của form: lấy theo ô chọn.
  const [fontFamily, setFontFamily] = useState<string>()
  return (
    <Select
      value={selected?.value ?? ""}
      onValueChange={(next) => next && onChange(next as SocialPlatform)}
      onOpenChange={(open) => {
        if (open && triggerRef.current) setFontFamily(getComputedStyle(triggerRef.current).fontFamily)
      }}
    >
      <SelectTrigger
        ref={triggerRef}
        id={id}
        aria-label="Chọn nền tảng"
        aria-invalid={invalid}
        aria-describedby={describedBy}
        data-platform={selected?.value ?? ""}
        className={cn("w-full font-medium data-[size=default]:h-11", className)}
      >
        <SelectValue placeholder="Chọn nền tảng">
          {selected ? (
            <>
              <SocialPlatformIcon platform={selected.value} />
              {selected.label}
            </>
          ) : undefined}
        </SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" align="start" style={{ fontFamily }}>
        {SOCIAL_PLATFORMS.map((p) => (
          <SelectItem key={p.value} value={p.value} className="min-h-11 font-medium">
            <SocialPlatformIcon platform={p.value} />
            {p.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export interface SourcePickerProps {
  source: BookingSourceCode
  onSourceChange: (source: BookingSourceCode) => void
  platform?: SocialPlatform | string | null
  onPlatformChange: (platform: SocialPlatform | "") => void
  error?: string | null
  supported?: boolean
  id?: string
  className?: string
}

export function SourcePicker({
  source,
  onSourceChange,
  platform,
  onPlatformChange,
  error,
  supported = socialPlatformSupported,
  id: explicitId,
  className,
}: SourcePickerProps) {
  const generatedId = useId()
  const id = explicitId ?? generatedId

  const isMainSource = MAIN_SOURCE_BUTTONS.some((b) => b.code === source)
  const showSelect = supported && source === "SOCIAL"

  const handleSourceClick = (code: BookingSourceCode) => {
    handleSourceChange(code, source, onSourceChange, onPlatformChange)
  }

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div role="radiogroup" aria-label="Nguồn" className="flex flex-wrap gap-1.5">
        {MAIN_SOURCE_BUTTONS.map((btn) => {
          if (!btn.code) {
            return (
              <button
                key="WK"
                type="button"
                disabled
                title={btn.disabledReason}
                className={cn(chip(false), "cursor-not-allowed border-dashed opacity-60")}
                aria-label="WK (chưa hỗ trợ)"
              >
                {btn.label}
              </button>
            )
          }
          const on = source === btn.code
          return (
            <button
              key={btn.code}
              type="button"
              role="radio"
              aria-checked={on}
              className={chip(on)}
              onClick={() => handleSourceClick(btn.code!)}
            >
              {btn.label}
            </button>
          )
        })}

        {/* Old bookings with FANPAGE, ZALO or OTHER keep their value: show as an extra selected chip */}
        {!isMainSource && source ? (
          <button key={source} type="button" role="radio" aria-checked={true} className={chip(true)} onClick={() => {}}>
            {SOURCE_LABEL[source] ?? source}
          </button>
        ) : null}
      </div>

      {showSelect ? (
        <div className="flex flex-col gap-1.5 pt-0.5">
          <SocialPlatformSelect
            id={`${id}-platform`}
            value={platform}
            onChange={onPlatformChange}
            invalid={!!error}
            describedBy={error ? `${id}-platform-error` : undefined}
          />
          {error ? (
            <span id={`${id}-platform-error`} role="alert" className="text-xs text-st-noshow-ink">
              {error}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * The HTTP backend now stores star as reservations.is_boss_table and pin as
 * reservations.is_designated (migration 0016), and returns both as iconKeys, so
 * the chips are live in both modes. Sinh nhật still saves through isBirthday.
 */
export const iconKeysSupported = true

/**
 * The HTTP backend now stores reservations.honorific (migration 0016) and returns
 * it in the booking payload and in the floor claim, so Mr/Ms is live in both modes.
 */
export const honorificSupported = true

export type Honorific = "MR" | "MS"

export interface HonorificPickerProps {
  value: Honorific | null | undefined
  onChange: (value: Honorific | null) => void
  disabled?: boolean
  supported?: boolean
  className?: string
  size?: "default" | "lg"
}

export function HonorificPicker({
  value,
  onChange,
  disabled = false,
  supported = honorificSupported,
  className,
  size = "default",
}: HonorificPickerProps) {
  const isMr = value === "MR"
  const isMs = value === "MS"
  const isDisabled = disabled || !supported

  const handleSelect = (choice: Honorific) => {
    if (isDisabled) return
    onChange(value === choice ? null : choice)
  }

  const disabledTitle = !supported ? "Chưa hỗ trợ danh xưng trên HTTP" : undefined

  const btnCls = (on: boolean) =>
    cn(
      "tnum inline-flex shrink-0 items-center justify-center font-medium transition-[transform,background-color,border-color,color,box-shadow] duration-[var(--duration-hover)] ease-[var(--ease-spring-default)] select-none focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none active:scale-[0.97]",
      size === "lg"
        ? "h-12 min-w-[44px] rounded-xl border px-3 text-base"
        : "h-11 min-w-[44px] rounded-md border px-2.5 text-sm",
      on
        ? "border-foreground bg-foreground font-semibold text-background shadow-xs"
        : "border-border bg-surface-1 text-tx-1 hover:border-border-strong hover:bg-surface-2",
      isDisabled && "cursor-not-allowed border-dashed bg-transparent text-tx-3 opacity-50 active:scale-100",
    )

  return (
    <div className={cn("flex shrink-0 items-center gap-1.5", className)} role="group" aria-label="Danh xưng">
      <button
        type="button"
        role="radio"
        aria-checked={isMr}
        disabled={isDisabled}
        title={disabledTitle ?? (isMr ? "Bỏ chọn Mr" : "Chọn Mr")}
        onClick={() => handleSelect("MR")}
        className={btnCls(isMr)}
      >
        Mr
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={isMs}
        disabled={isDisabled}
        title={disabledTitle ?? (isMs ? "Bỏ chọn Ms" : "Chọn Ms")}
        onClick={() => handleSelect("MS")}
        className={btnCls(isMs)}
      >
        Ms
      </button>
    </div>
  )
}

export interface IconPickerProps {
  isBirthday: boolean
  onBirthdayChange: (birthday: boolean) => void
  iconKeys: string[]
  onIconKeysChange: (keys: string[]) => void
  supported?: boolean
  className?: string
  /**
   * Một hàng nút chỉ có ký hiệu (form đặt bàn trên sơ đồ, 13/12/2026) thay cho lưới 2 cột có chữ:
   * 5 nút cao 44px chiếm 3 hàng, bản gọn chỉ còn 1 hàng.
   */
  compact?: boolean
  /** 20/12/2026: nguồn Cổ đông — ⭐ Sếp đặt luôn bật, không bỏ được. */
  starLocked?: boolean
}

export function formatBookingIcons(isBirthday?: boolean, iconKeys?: string[]): string {
  const parts: string[] = []
  if (iconKeys?.includes("star")) parts.push("⭐ Sếp đặt")
  if (iconKeys?.includes("shareholder")) parts.push("💎 Khách cổ đông")
  if (iconKeys?.includes("pin")) parts.push("📌 Chỉ định")
  if (isBirthday) parts.push("🎂 Sinh nhật")
  if (iconKeys?.includes("event")) parts.push(`${EVENT_GUEST_EMOJI} ${EVENT_GUEST_LABEL}`)
  return parts.length ? parts.join(" · ") : "Không có"
}

export function IconPicker({
  isBirthday,
  onBirthdayChange,
  iconKeys,
  onIconKeysChange,
  supported = iconKeysSupported,
  className,
  compact = false,
  starLocked = false,
}: IconPickerProps) {
  // Bản gọn chỉ còn ký hiệu (13/12/2026): chữ vẫn có cho trình đọc màn hình và hiện khi rê chuột (title).
  const size = compact ? "h-10 px-0 text-lg" : "h-11 gap-1.5 px-2 text-sm"
  const labelCls = compact ? "sr-only" : "truncate"
  const hasStar = starLocked || iconKeys.includes("star")
  const hasPin = iconKeys.includes("pin")
  const hasShareholder = iconKeys.includes("shareholder")
  const hasEvent = iconKeys.includes("event")

  const toggleStar = () => {
    if (!supported || starLocked) return
    onIconKeysChange(hasStar ? iconKeys.filter((k) => k !== "star") : [...iconKeys, "star"])
  }

  const toggleShareholder = () => {
    if (!supported) return
    onIconKeysChange(hasShareholder ? iconKeys.filter((k) => k !== "shareholder") : [...iconKeys, "shareholder"])
  }

  const toggleEvent = () => {
    if (!supported) return
    onIconKeysChange(hasEvent ? iconKeys.filter((k) => k !== "event") : [...iconKeys, "event"])
  }

  const togglePin = () => {
    if (!supported) return
    onIconKeysChange(hasPin ? iconKeys.filter((k) => k !== "pin") : [...iconKeys, "pin"])
  }

  return (
    // 12/12/2026: thêm 💎 Cổ đông và Khách sự kiện — nút xếp 2 cột để chữ không bị cắt trên điện thoại.
    <div
      className={cn(compact ? "grid grid-cols-5 gap-1.5" : "grid grid-cols-2 gap-1.5", className)}
      role="group"
      aria-label="Icon"
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={hasStar}
        aria-disabled={starLocked || undefined}
        disabled={!supported}
        title={!supported ? "Chưa hỗ trợ Sếp đặt trên HTTP" : starLocked ? "Nguồn Cổ đông luôn là Sếp đặt" : "Sếp đặt"}
        className={cn(
          chip(hasStar),
          "flex items-center justify-center font-medium",
          size,
          hasStar && "border-amber-500 bg-amber-500/15 font-semibold text-amber-900 dark:text-amber-200",
          starLocked && "cursor-default ring-1 ring-amber-500/60",
          !supported && "cursor-not-allowed border-dashed opacity-50",
        )}
        onClick={toggleStar}
      >
        <span aria-hidden>⭐</span>
        <span className={labelCls}>Sếp đặt</span>
      </button>

      <button
        type="button"
        role="checkbox"
        aria-checked={hasPin}
        disabled={!supported}
        title={!supported ? "Chưa hỗ trợ Chỉ định trên HTTP" : "Chỉ định"}
        className={cn(
          chip(hasPin),
          "flex items-center justify-center font-medium",
          size,
          hasPin && "border-blue-500 bg-blue-500/15 font-semibold text-blue-900 dark:text-blue-200",
          !supported && "cursor-not-allowed border-dashed opacity-50",
        )}
        onClick={togglePin}
      >
        <span aria-hidden>📌</span>
        <span className={labelCls}>Chỉ định</span>
      </button>

      <button
        type="button"
        role="checkbox"
        aria-checked={hasShareholder}
        disabled={!supported}
        title="Khách cổ đông"
        aria-label={compact ? "Khách cổ đông" : undefined}
        className={cn(
          chip(hasShareholder),
          "flex items-center justify-center font-medium",
          size,
          hasShareholder && "border-sky-500 bg-sky-500/15 font-semibold text-sky-900 dark:text-sky-200",
          !supported && "cursor-not-allowed border-dashed opacity-50",
        )}
        onClick={toggleShareholder}
      >
        <span aria-hidden>💎</span>
        <span className={labelCls}>{compact ? "Cổ đông" : "Khách cổ đông"}</span>
      </button>

      <button
        type="button"
        role="checkbox"
        aria-checked={isBirthday}
        aria-label="Sinh nhật"
        title="Sinh nhật"
        className={cn(
          chip(isBirthday),
          "flex items-center justify-center font-medium",
          size,
          isBirthday && "border-amber-500 bg-amber-500/15 font-semibold text-amber-900 dark:text-amber-200",
        )}
        onClick={() => onBirthdayChange(!isBirthday)}
      >
        <span aria-hidden>🎂</span>
        <span className={labelCls}>Sinh nhật</span>
      </button>

      {/* 12/12/2026: Khách sự kiện — khách được áp dụng sự kiện; nút thứ năm trải hết hàng cuối. */}
      <button
        type="button"
        role="checkbox"
        aria-checked={hasEvent}
        disabled={!supported}
        title={EVENT_GUEST_LABEL}
        aria-label={compact ? EVENT_GUEST_LABEL : undefined}
        className={cn(
          chip(hasEvent),
          "flex items-center justify-center font-medium",
          size,
          !compact && "col-span-2",
          hasEvent && "border-violet-500 bg-violet-500/15 font-semibold text-violet-900 dark:text-violet-200",
          !supported && "cursor-not-allowed border-dashed opacity-50",
        )}
        onClick={toggleEvent}
      >
        <EventStickerIcon className={compact ? "size-4" : "size-5"} />
        <span className={labelCls}>{compact ? "Sự kiện" : EVENT_GUEST_LABEL}</span>
      </button>
    </div>
  )
}
