import { Check, ChevronUp, Minus, Pencil, Plus, Users, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet"
import { AUTO_COUNT_KEYS, AUTO_COUNT_LABEL, autoCountsOf, countValue, type AutoCountKey } from "@/domain/auto-counts"
import type {
  ReceptionGuestCount,
  ReceptionGuestCountValues,
  ReceptionLiveCounts,
  ReceptionOutCancelled,
} from "@/domain/models"
import { useReceptionGuestCount, useUpdateReceptionGuestCount } from "@/hooks/use-data"
import { useMediaQuery } from "@/hooks/use-media"
import type { BusinessDate } from "@/lib/time"
import { cn } from "@/lib/utils"
import { ApiError } from "@/services/contracts"
import { useCan } from "@/state/session"
import { useBackLayer } from "@/lib/use-back-layer"
import {
  draftGuestCountTotal,
  guestCountDraft,
  guestCountDraftKeys,
  guestCountKeys,
  guestCountTotal,
  parseGuestCountDraft,
  stepGuestCountValue,
  type GuestCountDraft,
  type GuestCountEditKey,
} from "./guest-count-values"
import { useGuestCountStep, type GuestCountStep } from "./use-guest-count-step"
import { GUEST_COUNT_SPLIT_LABEL as K } from "./guest-count"

const emptyCount = (businessDate: BusinessDate): ReceptionGuestCount => ({
  businessDate,
  arrivedBefore: 0,
  arrivedAfter: 0,
  arrivedTotal: 0,
  bookedTables: 0,
  bookedGuests: 0,
  returningGuests: 0,
  newGuests: 0,
  version: 0,
  updatedAt: null,
  live: { walkInTables: 0, bookedTables: 0, inUseTables: 0 },
})

interface FieldMeta {
  key: Exclude<keyof ReceptionGuestCountValues, "manual">
  label: string
  shortLabel: string
  /** Nhãn trên thẻ nổi ở MỌI cỡ màn hình khi nhãn đầy đủ không vừa cột (thẻ chỉ rộng 296px). */
  cardLabel?: string
  highlighted?: boolean
}

/**
 * Thứ tự đọc hai cột trên thẻ: cột trái là khách đã tới, cột phải là khách đặt. Ô N (08/12/2026)
 * nằm ngay dưới ô O ở cột phải; ô cột trái của hàng đó để trống.
 * Ký hiệu khách từng / chưa từng đặt bàn là chữ O / N in hoa, không icon (a Hưng 08/12/2026).
 */
const FIELDS: FieldMeta[] = [
  { key: "arrivedBefore", label: `Trước ${K}`, shortLabel: `Trước ${K}` },
  { key: "bookedTables", label: "Tổng bàn đặt", shortLabel: "Bàn đặt" },
  { key: "arrivedAfter", label: `Sau ${K}`, shortLabel: `Sau ${K}` },
  { key: "bookedGuests", label: "Tổng khách đặt", shortLabel: "Khách đặt" },
  // Yêu cầu 12/12/2026: tự cộng = Trước 21:30 + Sau 21:30.
  { key: "arrivedTotal", label: "Tổng đã tới", shortLabel: "Tổng đã tới", highlighted: true },
  { key: "returningGuests", label: "Đã từng đặt bàn (O)", shortLabel: "Từng đặt (O)", cardLabel: "Từng đặt (O)" },
  { key: "newGuests", label: "Chưa từng đặt bàn (N)", shortLabel: "Chưa đặt (N)", cardLabel: "Chưa đặt (N)" },
]

const fieldOf = (key: FieldMeta["key"]) => FIELDS.find((field) => field.key === key)!

/** Hai ô Lễ tân gõ tay, theo thứ tự trong ô sửa. Tổng đã tới tự cộng, không sửa được. */
const EDIT_FIELDS = guestCountKeys.map((key) => ({ ...fieldOf(key), key }))

/** Một nhóm số trong bảng Đếm khách. */
interface CountGroup {
  title: string
  testId: string
  columns: string
  fields: { key: AutoCountKey; label: string; testId: string }[]
}

/**
 * Ba nhóm số của bảng. Yêu cầu 21/12/2026: từng số bật/tắt tự đếm riêng trong Cài đặt; số nào tắt thì Lễ tân điền
 * ở ô sửa phía trên, còn trong nhóm nó mang chữ "tự điền".
 */
const COUNT_GROUPS: CountGroup[] = [
  {
    title: "Khách đặt",
    testId: "guest-count-booked",
    columns: "grid-cols-2",
    fields: (["bookedTables", "bookedGuests", "returningGuests", "newGuests"] as const).map((key) => ({
      key,
      label: fieldOf(key).label,
      testId: `guest-count-booked-${key}`,
    })),
  },
  {
    title: "Bàn",
    testId: "guest-count-live",
    columns: "grid-cols-3",
    fields: [
      { key: "walkInTables", label: "Walk-in", testId: "guest-count-live-walkInTables" },
      { key: "reservedTables", label: "Đã đặt", testId: "guest-count-live-bookedTables" },
      { key: "inUseTables", label: "Đang sử dụng", testId: "guest-count-live-inUseTables" },
    ],
  },
  {
    title: "Bàn out, bàn hủy",
    testId: "guest-count-exits",
    columns: "grid-cols-2",
    fields: [
      { key: "outTables", label: "Bàn out", testId: "guest-count-exit-outTables" },
      { key: "cancelledTables", label: "Bàn hủy", testId: "guest-count-exit-cancelledTables" },
    ],
  },
]

function FloorTableCount({ value }: { value: ReceptionGuestCount["floorTables"] }) {
  if (!value) return null
  return (
    <div className="flex items-center justify-between gap-2 border-t border-border py-1.5 text-sm font-medium">
      Tổng số bàn hiện tại
      <strong className="tnum text-base text-tx-strong">{`${value.current}/${value.total}`}</strong>
    </div>
  )
}

/** Các nhóm số chỉ đọc. Đang sửa (`draft`) thì bỏ những số đã có ô nhập phía trên. */
function CountGroups({ count, draft }: { count: ReceptionGuestCount; draft?: GuestCountDraft | null }): ReactElement {
  const auto = autoCountsOf(count)
  return (
    <>
      <FloorTableCount value={count.floorTables} />
      {COUNT_GROUPS.map((group) => {
        // Máy chủ chưa nâng cấp không trả `exits`: không vẽ hai số đó.
        if (group.testId === "guest-count-exits" && !count.exits) return null
        const fields = group.fields.filter((field) => draft?.[field.key] === undefined)
        if (!fields.length) return null
        const counted = fields.filter((field) => auto[field.key]).length
        const source =
          counted === fields.length ? "hệ thống tự đếm" : counted === 0 ? "Lễ tân tự điền" : "tự đếm và tự điền"
        return (
          <div key={group.testId} data-testid={group.testId} className="mt-3">
            <div className="mb-1.5 text-xs font-medium text-tx-2">{`${group.title} · ${source}`}</div>
            <div className={cn("grid gap-2.5", group.columns)}>
              {fields.map((field) => (
                <div key={field.key} className="rounded-xl border border-border bg-surface-2 px-3 py-2.5">
                  <div className="text-xs font-medium whitespace-nowrap text-tx-2">{field.label}</div>
                  <div className="mt-1 flex items-baseline justify-between gap-1">
                    <span data-testid={field.testId} className="tnum text-xl leading-tight font-bold text-tx-strong">
                      {countValue(count, field.key)}
                    </span>
                    {auto[field.key] ? null : <span className="text-xs text-tx-2">tự điền</span>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )
      })}
    </>
  )
}

/** 08/12/2026: ba số bàn theo tốp khách trên thẻ nổi, cùng nguồn với ba dòng trong text xuất. */
const LIVE_FIELDS: { key: keyof ReceptionLiveCounts; label: string; cardLabel: string }[] = [
  { key: "walkInTables", label: "Walk-in", cardLabel: "Walk-in" },
  { key: "bookedTables", label: "Đã đặt", cardLabel: "Đã đặt" },
  // Thẻ nổi chỉ rộng 254–296px: ba cột không đủ chỗ cho "Đang sử dụng" kèm số.
  { key: "inUseTables", label: "Đang sử dụng", cardLabel: "Đang dùng" },
]

function LiveRow({ live }: { live: ReceptionLiveCounts }): ReactElement {
  return (
    <div data-testid="guest-count-live" className="border-t border-border pt-1">
      <span className="sr-only">Bàn: </span>
      <div className="grid grid-cols-3 gap-x-2 md:gap-x-3">
        {LIVE_FIELDS.map((field) => (
          <div key={field.key} className="flex min-w-0 items-center justify-between gap-1">
            <span className="text-xs leading-[1.35] whitespace-nowrap text-tx-2" title={field.label}>
              {field.cardLabel}
            </span>
            <span
              data-testid={`guest-count-live-${field.key}`}
              className="tnum shrink-0 text-xs leading-[1.35] font-bold text-tx-strong"
            >
              {live[field.key]}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * 21/12/2026: Bàn out / Bàn hủy, đúng hai số in trong text xuất. Trên thẻ nổi chỉ đọc.
 */
const EXIT_FIELDS = [
  { key: "outTables", label: "Bàn out" },
  { key: "cancelledTables", label: "Bàn hủy" },
] as const

function ExitRow({ exits }: { exits: ReceptionOutCancelled }): ReactElement {
  return (
    <div data-testid="guest-count-exits" className="border-t border-border pt-1">
      <span className="sr-only">{"Bàn out, bàn hủy: "}</span>
      <div className="grid grid-cols-2 gap-x-2.5 md:gap-x-3">
        {EXIT_FIELDS.map((field) => (
          <div key={field.key} className="flex min-w-0 items-center justify-between gap-1">
            <span className="text-xs leading-[1.35] whitespace-nowrap text-tx-2">{field.label}</span>
            <span
              data-testid={`guest-count-exit-${field.key}`}
              className="tnum shrink-0 text-xs leading-[1.35] font-bold text-tx-strong"
            >
              {exits[field.key]}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

/** Tổng đã tới: chỉ đọc, luôn = Trước 21:30 + Sau 21:30 (yêu cầu 12/12/2026). */
function TotalTile({ value }: { value: number }): ReactElement {
  return (
    <div
      data-testid="guest-count-total"
      className="col-span-2 flex items-center justify-between gap-2 rounded-xl border border-primary/25 bg-primary/5 px-3.5 py-2.5"
    >
      <span className="text-xs leading-snug">
        <span className="block font-semibold text-tx-strong">Tổng đã tới</span>
        <span className="block text-tx-2">{`Tự cộng: Trước ${K} + Sau ${K}`}</span>
      </span>
      <span data-testid="guest-count-total-value" className="tnum text-2xl leading-tight font-bold text-tx-strong">
        {value}
      </span>
    </div>
  )
}

function StatCell({ field, value }: { field: FieldMeta; value: number }): ReactElement {
  return (
    // Ô N nằm ở cột phải, ngay dưới ô O (cột khách đặt).
    <div className={cn("flex min-w-0 items-center justify-between gap-1", field.key === "newGuests" && "col-start-2")}>
      <span
        data-testid={`guest-count-label-${field.key}`}
        className={cn(
          "text-xs leading-[1.35] whitespace-nowrap",
          field.highlighted ? "font-semibold text-tx-strong" : "text-tx-2",
        )}
      >
        {field.cardLabel ? (
          field.cardLabel
        ) : (
          <>
            <span className="md:hidden">{field.shortLabel}</span>
            <span className="hidden md:inline">{field.label}</span>
          </>
        )}
      </span>
      <span
        data-testid={`guest-count-value-${field.key}`}
        className="tnum shrink-0 text-right text-xs leading-[1.35] font-bold text-tx-strong"
      >
        {value}
      </span>
    </div>
  )
}

const WIDE_EXPANDED_KEY = "gm.guestCountCard.wideExpanded"

function readWideExpanded(): boolean {
  try {
    return globalThis.localStorage?.getItem(WIDE_EXPANDED_KEY) !== "0"
  } catch {
    return true
  }
}

function writeWideExpanded(next: boolean) {
  try {
    globalThis.localStorage?.setItem(WIDE_EXPANDED_KEY, next ? "1" : "0")
  } catch {
    // Trình duyệt chặn localStorage: vẫn thu gọn được trong phiên này.
  }
}

const CARD_DOUBLE_TAP_MS = 250

/**
 * 13/12/2026: một nút + hoặc − đếm khách. − nền đỏ nhạt, + nền xanh lá (không trùng xanh dương của nút
 * Xuất Text). `size="sm"` cỡ 36px cho cột nút bên phải sơ đồ điện thoại.
 */
export function GuestCountStepButton({
  businessDate,
  step,
  delta,
  size = "sm",
}: {
  businessDate: BusinessDate
  step: GuestCountStep
  delta: 1 | -1
  size?: "sm" | "lg"
}): ReactElement | null {
  const query = useReceptionGuestCount(businessDate)
  const canEdit = useCan("reservation.update")
  if (!canEdit || !query.data) return null
  const box =
    size === "sm"
      ? "size-9 min-h-[36px] min-w-[36px] rounded-lg shadow-[var(--shadow-xs)]"
      : "min-h-[44px] min-w-[44px] rounded-xl shadow-xs"
  const icon = size === "sm" ? "size-[18px]" : "size-5"
  if (delta === -1) {
    return (
      <button
        type="button"
        onClick={() => step.step(-1)}
        disabled={guestCountTotal(step.shown(query.data)) === 0}
        aria-label="Bớt 1 khách đã tới"
        data-testid="guest-count-minus"
        data-guest-count-step=""
        className={cn(
          "gm-press grid shrink-0 place-items-center border border-destructive/40 bg-destructive/10 text-destructive disabled:opacity-40",
          box,
        )}
      >
        <Minus className={icon} strokeWidth={2.5} aria-hidden />
      </button>
    )
  }
  return (
    <button
      type="button"
      onClick={() => step.step(1)}
      aria-label="Thêm 1 khách đã tới"
      data-testid="guest-count-plus"
      data-guest-count-step=""
      className={cn(
        "gm-press grid shrink-0 place-items-center border border-st-seated bg-st-seated text-white dark:text-black",
        box,
      )}
    >
      <Plus className={icon} strokeWidth={2.5} aria-hidden />
    </button>
  )
}

export function GuestCountCard({
  businessDate,
  onOpen,
  onEdit,
  defaultExpanded = false,
  className,
  step,
  popover = false,
}: {
  businessDate: BusinessDate
  onOpen?: () => void
  onEdit?: () => void
  defaultExpanded?: boolean
  className?: string
  /** Bộ đếm + − dùng chung với `GuestCountStepButton` đặt ngoài thẻ. Có thì thẻ không vẽ nút. */
  step?: GuestCountStep
  /**
   * 17/12/2026 (dock phải): nút hình người giữ nguyên chỗ, bảng đếm khách bật ra bên trái nút.
   * Nhấn giữ → mở, thả tay → thu vào nút; chạm một lần → mở / chạm lần nữa → thu.
   */
  popover?: boolean
}): ReactElement {
  const query = useReceptionGuestCount(businessDate)
  const canEdit = useCan("reservation.update")
  const isWide = useMediaQuery("(min-width: 768px)")
  const [phoneExpanded, setPhoneExpanded] = useState(defaultExpanded)
  // Feedback 12/12/2026: màn rộng trước đây luôn mở thẻ, không có chỗ tắt. Giờ thu gọn được như
  // điện thoại; mặc định vẫn mở, và máy nhớ lựa chọn cho lần sau.
  const [wideExpanded, setWideExpandedState] = useState(readWideExpanded)
  const setWideExpanded = (next: boolean) => {
    setWideExpandedState(next)
    writeWideExpanded(next)
  }
  const toggleRef = useRef<HTMLButtonElement>(null)
  const collapseRef = useRef<HTMLButtonElement>(null)
  const expanded = isWide ? wideExpanded : phoneExpanded
  const setExpanded = isWide ? setWideExpanded : setPhoneExpanded
  const serverCount = query.data ?? emptyCount(businessDate)
  const ownStep = useGuestCountStep(businessDate)
  const quick = step ?? ownStep
  const count = { ...serverCount, ...quick.shown(serverCount) }
  const shell = "rounded-xl border border-border bg-surface-1 shadow-xs"
  // 13/12/2026: nút + − ngay trên sơ đồ, cộng vào Trước/Sau 21:30 theo giờ thật lúc bấm. Màn truyền
  // `step` thì tự đặt hai nút chỗ khác (sơ đồ điện thoại: cột nút bên phải), thẻ không vẽ nữa.
  const stepButtons = (pos: "before" | "after") =>
    step ? null : (
      <GuestCountStepButton businessDate={businessDate} step={quick} delta={pos === "before" ? -1 : 1} size="lg" />
    )
  // 13/12/2026: chạm đúp vào thẻ đang mở để thu gọn. Chạm một lần vẫn mở bảng chi tiết, nhưng chờ
  // 250 ms để biết có chạm lần hai hay không.
  const openTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const collapse = () => {
    setExpanded(false)
    window.requestAnimationFrame(() => toggleRef.current?.focus({ preventScroll: true }))
  }
  const onCardTap = () => {
    if (openTimer.current) {
      clearTimeout(openTimer.current)
      openTimer.current = null
      collapse()
      return
    }
    openTimer.current = setTimeout(() => {
      openTimer.current = null
      onOpen?.()
    }, CARD_DOUBLE_TAP_MS)
  }

  // Feedback 13/12/2026: thẻ đang mở thì bấm bất kì chỗ nào ngoài thẻ (và ngoài nút + −) cũng thu
  // gọn. Nghe ở pha capture để sơ đồ bàn có chặn sự kiện cũng vẫn bắt được.
  const expandedRef = useRef<HTMLDivElement>(null)
  const collapseOnOutside = useRef(setExpanded)
  useEffect(() => {
    collapseOnOutside.current = setExpanded
  })
  useEffect(() => {
    if (!expanded) return
    const onPointerDown = (event: PointerEvent) => {
      const root = expandedRef.current
      if (!root || !(event.target instanceof Node) || root.contains(event.target)) return
      // Nút + − đặt ngoài thẻ: bấm đếm khách không thu gọn thẻ.
      if (event.target instanceof Element && event.target.closest("[data-guest-count-step]")) return
      collapseOnOutside.current(false)
    }
    document.addEventListener("pointerdown", onPointerDown, true)
    return () => document.removeEventListener("pointerdown", onPointerDown, true)
  }, [expanded])

  const panelBody = (
    <>
        <div className="flex items-center justify-between gap-1">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <Users className="size-3.5 shrink-0" aria-hidden />
            <span className="text-xs leading-tight font-bold whitespace-nowrap text-tx-strong">Đếm khách</span>
          </span>
          <div className="flex items-center gap-1">
            {canEdit ? (
              <button
                type="button"
                onClick={onEdit ?? onOpen}
                aria-label="Sửa bộ đếm khách"
                title="Sửa"
                className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1 rounded-lg px-2 text-xs font-semibold text-tx-2 transition-colors hover:bg-surface-2 hover:text-tx-strong focus-visible:ring-2 focus-visible:ring-primary/30 focus-visible:outline-none active:scale-95"
              >
                <Pencil className="size-3" aria-hidden />
                Sửa
              </button>
            ) : null}
            <button
              ref={collapseRef}
              type="button"
              onClick={() => {
                setExpanded(false)
                window.requestAnimationFrame(() => toggleRef.current?.focus({ preventScroll: true }))
              }}
              aria-label="Thu gọn đếm khách"
              data-testid="guest-count-collapse"
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-lg text-tx-2 transition-colors hover:bg-surface-2 hover:text-tx-strong focus-visible:ring-2 focus-visible:ring-primary/30 focus-visible:outline-none active:scale-95"
            >
              <ChevronUp className="size-4" aria-hidden />
            </button>
          </div>
        </div>
        <button
          type="button"
          onClick={onCardTap}
          title="Chạm để mở bảng, chạm đúp để thu gọn"
          className="grid min-h-[44px] grid-cols-2 gap-x-2.5 gap-y-1 text-left active:scale-[0.98] md:gap-x-3"
        >
          <span className="sr-only">Đếm khách chi tiết. Chạm để mở bảng: </span>
          {FIELDS.map((field) => (
            <StatCell
              key={field.key}
              field={field}
              value={field.key === "arrivedTotal" ? guestCountTotal(count) : count[field.key]}
            />
          ))}
        </button>
        <LiveRow live={count.live} />
        <FloorTableCount value={count.floorTables} />
        {count.exits ? <ExitRow exits={count.exits} /> : null}
    </>
  )

  if (popover) {
    return (
      <GuestCountPopover
        total={guestCountTotal(count)}
        className={className}
        panelClassName={shell}
        toggleClassName={shell}
      >
        {panelBody}
      </GuestCountPopover>
    )
  }

  if (!expanded) {
    return (
      <div data-testid="guest-count-card" className={cn("flex items-center gap-1.5", className)}>
        <button
          ref={toggleRef}
          type="button"
          onClick={() => {
            setExpanded(true)
            window.requestAnimationFrame(() => collapseRef.current?.focus({ preventScroll: true }))
          }}
          aria-expanded={false}
          aria-label={`Đếm khách, ${guestCountTotal(count)} đã tới. Chạm để mở rộng`}
          data-testid="guest-count-toggle"
          className={cn(
            shell,
            // 13/12/2026: thu gọn chỉ còn icon + số khách đã tới; chữ nằm trong aria-label.
            "gm-press inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 px-2.5 py-1 text-sm text-tx-strong",
            "animate-in duration-150 fade-in motion-reduce:animate-none",
          )}
        >
          <Users className="size-4 shrink-0" aria-hidden />
          <span className="tnum font-bold whitespace-nowrap">{guestCountTotal(count)}</span>
        </button>
        {/* 13/12/2026: − + cùng nằm bên phải số khách. */}
        {stepButtons("before")}
        {stepButtons("after")}
      </div>
    )
  }

  return (
    <div ref={expandedRef} className={cn("flex items-start gap-1.5", className)}>
      <div
        data-testid="guest-count-card"
        className={cn(
          shell,
          "flex w-[268px] max-w-[calc(100vw-16px)] flex-col gap-1 px-2.5 py-1.5 text-left md:w-[296px] md:px-3 md:py-2",
          // Mở ra mượt từ góc nút thu gọn (13/12/2026).
          "origin-top-left animate-in duration-200 ease-out zoom-in-90 fade-in slide-in-from-top-1 motion-reduce:animate-none",
        )}
      >
        {panelBody}
      </div>
      {/* Thẻ mở rộng đã kín bề ngang: + − đứng thành cột ngay bên phải thẻ. */}
      <div className="flex flex-col gap-1.5">
        {stepButtons("after")}
        {stepButtons("before")}
      </div>
    </div>
  )
}

export function GuestCountSheetPanel({
  count,
  editing,
  canEdit,
  draft,
  valid,
  remoteChanged,
  pending,
  onStartEdit,
  onDraftChange,
  onReload,
  onCancel,
  onSave,
}: {
  count: ReceptionGuestCount
  editing: boolean
  canEdit: boolean
  draft: GuestCountDraft | null
  valid: boolean
  remoteChanged: boolean
  pending: boolean
  onStartEdit: () => void
  onDraftChange: (key: GuestCountEditKey, value: string) => void
  onReload: () => void
  onCancel: () => void
  onSave: () => void
}): ReactElement {
  if (!editing) {
    return (
      <>
        <div className="grid grid-cols-2 gap-2.5" data-testid="guest-count-summary">
          {EDIT_FIELDS.map((field) => (
            <div key={field.key} className="rounded-xl border border-border bg-surface-1 px-3.5 py-3 shadow-xs">
              <div className="text-xs font-medium text-tx-2">{field.label}</div>
              <div className="tnum mt-1 text-2xl leading-tight font-bold tracking-[-0.02em] text-tx-strong">
                {count[field.key]}
              </div>
            </div>
          ))}
          <TotalTile value={guestCountTotal(count)} />
        </div>
        <CountGroups count={count} />
        {canEdit ? (
          <Button
            type="button"
            variant="outline"
            onClick={onStartEdit}
            aria-label="Sửa bộ đếm khách"
            className="mt-4 w-full font-semibold"
          >
            <Pencil aria-hidden />
            Sửa bộ đếm khách
          </Button>
        ) : null}
      </>
    )
  }

  // Số nào tắt tự đếm trong Cài đặt thì có trong bản nháp, thành một ô gõ.
  const editFields: { key: GuestCountEditKey; label: string; highlighted?: boolean }[] = [
    ...EDIT_FIELDS,
    ...AUTO_COUNT_KEYS.filter((key) => draft?.[key] !== undefined).map((key) => ({
      key,
      label: AUTO_COUNT_LABEL[key],
    })),
  ]
  return (
    <>
      {/*
        Một ô mỗi dòng: ô cũ xếp hai cột, số nằm sát mép phải và không có cách
        nào sửa ngoài bàn phím số. Lễ tân đếm khách bằng cách cộng từng người,
        nên hai nút − + phải ở ngay cạnh, còn con số đọc từ trái sang.
      */}
      {remoteChanged ? (
        /*
          09/12/2026: báo ở ĐẦU ô sửa và dính trên cùng khi cuộn — trước đây dòng này nằm cuối form,
          trên điện thoại phải cuộn xuống mới thấy, trong khi nút Lưu đã bị khoá.
        */
        // Lớp nền cùng màu sheet phủ cả phần đệm trên (pt-5 của sheet) để ô số cuộn bên dưới không
        // lộ ra phía trên thông báo khi nó dính đầu màn hình.
        <div className="sticky -top-5 z-10 -mt-3 bg-popover pt-5 pb-3">
          <div
            role="alert"
            data-testid="guest-count-remote-changed"
            className="flex items-center gap-2.5 rounded-xl border border-st-upcoming-ink/40 bg-surface-1 px-3 py-2.5 shadow-sm"
          >
            <p className="min-w-0 flex-1 text-xs leading-snug font-medium text-st-upcoming-ink">
              Máy khác vừa lưu số mới. Bấm Tải lại để lấy số mới — các ô bạn đã sửa được giữ nguyên.
            </p>
            <Button type="button" size="sm" onClick={onReload} className="shrink-0 font-semibold">
              Tải lại
            </Button>
          </div>
        </div>
      ) : null}
      <div className="grid gap-2.5" data-testid="guest-count-editor">
        {editFields.map((field) => {
          const value = draft?.[field.key] ?? ""
          const step = (delta: number) => onDraftChange(field.key, stepGuestCountValue(value, delta))
          return (
            <label
              key={field.key}
              className="flex flex-col gap-1.5 rounded-xl border border-border bg-surface-1 px-3 py-2.5 shadow-xs"
            >
              <span className={cn("text-xs", field.highlighted ? "font-semibold text-tx-strong" : "text-tx-2")}>
                {field.label}
              </span>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min={0}
                  step={1}
                  inputMode="numeric"
                  aria-label={field.label}
                  value={value}
                  onChange={(event) => {
                    const next = event.target.value
                    if (/^\d*$/.test(next)) onDraftChange(field.key, next)
                  }}
                  // Đã có hai nút − + nên giấu mũi tên tăng giảm mặc định của trình duyệt.
                  className="tnum h-11 min-w-0 flex-1 [appearance:textfield] text-left text-base font-bold text-tx-strong [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-11 shrink-0"
                  aria-label={`Bớt 1 · ${field.label}`}
                  disabled={!/^[1-9]\d*$/.test(value)}
                  onClick={() => step(-1)}
                >
                  <Minus aria-hidden />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="size-11 shrink-0"
                  aria-label={`Thêm 1 · ${field.label}`}
                  onClick={() => step(1)}
                >
                  <Plus aria-hidden />
                </Button>
              </div>
            </label>
          )
        })}
      </div>
      <div className="mt-2.5">
        <TotalTile value={draft ? draftGuestCountTotal(draft) : guestCountTotal(count)} />
      </div>
      {!valid ? (
        <p role="status" className="mt-2.5 text-xs font-medium text-destructive">
          Nhập số nguyên không âm (≥ 0) cho mọi ô.
        </p>
      ) : null}
      <CountGroups count={count} draft={draft} />
      <div className="mt-4 grid grid-cols-2 gap-2.5">
        <Button type="button" variant="outline" size="lg" onClick={onCancel} disabled={pending}>
          <X aria-hidden /> Hủy
        </Button>
        <Button type="button" size="lg" onClick={onSave} disabled={!valid || remoteChanged || pending}>
          <Check aria-hidden /> Lưu
        </Button>
      </div>
    </>
  )
}

function GuestCountSheetInner({
  businessDate,
  initialMode,
  onClose,
  isReceptionist,
  closeRef,
}: {
  businessDate: BusinessDate
  initialMode: "view" | "edit"
  onClose: () => void
  isReceptionist: boolean
  closeRef: { current: (() => boolean) | null }
}): ReactElement {
  const query = useReceptionGuestCount(businessDate)
  const update = useUpdateReceptionGuestCount()
  const canEdit = useCan("reservation.update")
  const count = query.data ?? emptyCount(businessDate)
  const startInEdit = initialMode === "edit" && canEdit
  const [editing, setEditing] = useState(startInEdit)
  const [draft, setDraft] = useState<GuestCountDraft | null>(() => (startInEdit ? guestCountDraft(count) : null))
  const [baseVersion, setBaseVersion] = useState(() => count.version)
  // Bộ số làm gốc cho bản nháp: biết Lễ tân đã TỰ GÕ ô nào khi máy khác vừa lưu (09/12/2026).
  const [base, setBase] = useState<GuestCountDraft>(() => guestCountDraft(count))
  const parsed = draft ? parseGuestCountDraft(draft) : null
  const dirty = useMemo(
    () => {
      if (!editing || !draft) return false
      const saved = guestCountDraft(count)
      return guestCountDraftKeys(draft).some((key) => draft[key] !== saved[key])
    },
    [count, draft, editing],
  )
  const typedKeys = useMemo(
    () => (editing && draft ? guestCountDraftKeys(draft).filter((key) => draft[key] !== base[key]) : []),
    [base, draft, editing],
  )
  const remoteChanged = editing && count.version !== baseVersion

  // Feedback 09/12/2026: mở ô sửa khi số trên máy còn cũ (kênh realtime chậm/bị chặn) rồi số mới
  // về — nếu Lễ tân CHƯA gõ gì thì tự lấy số mới, không bắt bấm "Tải lại".
  useEffect(() => {
    if (!remoteChanged || typedKeys.length > 0) return
    setDraft(guestCountDraft(count))
    setBase(guestCountDraft(count))
    setBaseVersion(count.version)
  }, [count, remoteChanged, typedKeys.length])

  useEffect(() => {
    if (!editing || !dirty) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [dirty, editing])

  const discard = () => !dirty || window.confirm("Bỏ các thay đổi bộ đếm khách chưa lưu?")
  const startEdit = () => {
    setDraft(guestCountDraft(count))
    setBase(guestCountDraft(count))
    setBaseVersion(count.version)
    setEditing(true)
    // Lấy số mới nhất ngay khi mở sửa; nếu khác, hiệu ứng ở trên tự cập nhật bản nháp chưa gõ.
    void query.refetch()
  }
  const requestClose = () => {
    if (editing && !discard()) return false
    setEditing(false)
    setDraft(null)
    onClose()
    return true
  }
  useEffect(() => {
    closeRef.current = requestClose
  })
  /**
   * Feedback 09/12/2026: "Tải lại" lấy số mới của máy khác cho các ô Lễ tân CHƯA sửa, và GIỮ
   * nguyên ô Lễ tân đã gõ — trước đây bấm "Tải lại" là mất hết số vừa gõ.
   */
  const reload = () => {
    const fresh = guestCountDraft(count)
    setDraft((current) =>
      current
        ? (Object.fromEntries(
            guestCountDraftKeys(fresh).map((key) => [
              key,
              current[key] !== undefined && current[key] !== base[key] ? current[key] : fresh[key],
            ]),
          ) as GuestCountDraft)
        : fresh,
    )
    setBase(fresh)
    setBaseVersion(count.version)
  }
  const save = async () => {
    if (!parsed || remoteChanged) return
    try {
      await update.mutateAsync({ businessDate, version: baseVersion, ...parsed })
      setEditing(false)
      setDraft(null)
      toast.success("Đã lưu bộ đếm khách")
      onClose()
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        void query.refetch()
        toast.error("Dữ liệu đã thay đổi trên máy khác. Bản nháp của bạn vẫn được giữ.")
      } else {
        toast.error(error instanceof Error ? error.message : "Không thể lưu bộ đếm khách.")
      }
    }
  }

  return (
    <SheetContent
      data-gm
      data-receptionist-frame={isReceptionist ? "true" : undefined}
      side="bottom"
      className={cn(
        "w-full gap-0 rounded-t-[24px] px-4 pt-5 pb-[calc(24px+env(safe-area-inset-bottom))]",
        isReceptionist && "mx-auto max-w-[var(--gm-max-w)]",
      )}
    >
      <SheetTitle className="text-lg">{editing ? "Sửa bộ đếm khách" : "Đếm khách"}</SheetTitle>
      <SheetDescription className="pb-3 text-xs">
        {editing ? "Cập nhật số liệu đếm khách trong ngày đang xem." : "Tổng hợp khách và bàn đặt trong ngày đang xem."}
      </SheetDescription>
      <GuestCountSheetPanel
        count={count}
        editing={editing}
        canEdit={canEdit}
        draft={draft}
        valid={Boolean(parsed)}
        remoteChanged={remoteChanged}
        pending={update.isPending}
        onStartEdit={startEdit}
        onDraftChange={(key, value) => setDraft((current) => (current ? { ...current, [key]: value } : current))}
        onReload={reload}
        onCancel={requestClose}
        onSave={() => void save()}
      />
    </SheetContent>
  )
}

export function GuestCountSheet({
  businessDate,
  open,
  initialMode,
  onClose,
  isReceptionist,
}: {
  businessDate: BusinessDate
  open: boolean
  initialMode: "view" | "edit"
  onClose: () => void
  isReceptionist: boolean
}): ReactElement {
  const closeRef = useRef<(() => boolean) | null>(null)
  const [sessionId, setSessionId] = useState(0)
  const [wasOpen, setWasOpen] = useState(false)

  if (open && !wasOpen) {
    setWasOpen(true)
    setSessionId((n) => n + 1)
  } else if (!open && wasOpen) {
    setWasOpen(false)
  }

  useBackLayer({
    open: open,
    onBack: () => {
      if (closeRef.current) return closeRef.current() ? "close" : "stay"
      onClose()
      return "close"
    },
  })

  return (
    <Sheet open={open} onOpenChange={(next) => !next && (closeRef.current ?? onClose)()}>
      {sessionId > 0 ? (
        <GuestCountSheetInner
          key={`${sessionId}-${businessDate}-${initialMode}`}
          businessDate={businessDate}
          initialMode={initialMode}
          onClose={onClose}
          isReceptionist={isReceptionist}
          closeRef={closeRef}
        />
      ) : null}
    </Sheet>
  )
}


/**
 * 17/12/2026: nút hình người + bảng đếm khách bật ra bên trái nút.
 * - Nhấn giữ ≥ 300 ms: bảng mọc ra từ nút, rõ dần; thả ngón tay: bảng thu vào dưới nút và mờ dần.
 * - Chạm một lần: mở và giữ nguyên; chạm lần nữa (hoặc chạm ra ngoài): thu vào.
 */
const HOLD_MS = 300
const POP_OUT_MS = 200
function GuestCountPopover({
  total,
  className,
  panelClassName,
  toggleClassName,
  children,
}: {
  total: number
  className?: string
  panelClassName: string
  toggleClassName: string
  children: ReactNode
}) {
  const [phase, setPhase] = useState<"closed" | "open" | "closing">("closed")
  const rootRef = useRef<HTMLDivElement>(null)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const heldOpen = useRef(false)
  const openNow = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current)
    setPhase("open")
  }
  const closeNow = () => {
    setPhase((p) => (p === "closed" ? p : "closing"))
    if (closeTimer.current) clearTimeout(closeTimer.current)
    closeTimer.current = setTimeout(() => setPhase("closed"), POP_OUT_MS)
  }
  useEffect(
    () => () => {
      if (holdTimer.current) clearTimeout(holdTimer.current)
      if (closeTimer.current) clearTimeout(closeTimer.current)
    },
    [],
  )
  // Đang mở do chạm: chạm ra ngoài (trừ nút + −) thì thu vào.
  useEffect(() => {
    if (phase !== "open") return
    const onDown = (event: PointerEvent) => {
      if (heldOpen.current) return
      const root = rootRef.current
      if (!root || !(event.target instanceof Node) || root.contains(event.target)) return
      if (event.target instanceof Element && event.target.closest("[data-guest-count-step]")) return
      closeNow()
    }
    document.addEventListener("pointerdown", onDown, true)
    return () => document.removeEventListener("pointerdown", onDown, true)
  }, [phase])
  const endPress = () => {
    if (holdTimer.current) {
      // Nhả trước khi đủ giữ = một lần chạm: bật / tắt.
      clearTimeout(holdTimer.current)
      holdTimer.current = null
      if (phase === "open") closeNow()
      else openNow()
      return
    }
    if (heldOpen.current) {
      heldOpen.current = false
      closeNow()
    }
  }
  return (
    <div ref={rootRef} data-testid="guest-count-card" className={cn("relative", className)}>
      <button
        type="button"
        data-testid="guest-count-toggle"
        aria-expanded={phase === "open"}
        aria-label={`Đếm khách, ${total} đã tới. Chạm để mở, nhấn giữ để xem nhanh`}
        onContextMenu={(event) => event.preventDefault()}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture?.(event.pointerId)
          heldOpen.current = false
          holdTimer.current = setTimeout(() => {
            holdTimer.current = null
            heldOpen.current = true
            openNow()
          }, HOLD_MS)
        }}
        onPointerUp={endPress}
        onPointerCancel={() => {
          if (holdTimer.current) clearTimeout(holdTimer.current)
          holdTimer.current = null
          if (heldOpen.current) {
            heldOpen.current = false
            closeNow()
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault()
            if (phase === "open") closeNow()
            else openNow()
          }
        }}
        className={cn(
          toggleClassName,
          "gm-press relative z-[1] inline-flex min-h-[44px] w-9 touch-none flex-col items-center justify-center gap-0.5 px-0 text-[13px] text-tx-strong select-none",
          phase === "open" && "ring-2 ring-primary/40",
        )}
      >
        <Users className="size-4 shrink-0" aria-hidden />
        <span className="tnum font-bold">{total}</span>
      </button>
      {phase !== "closed" ? (
        <div
          role="dialog"
          aria-label="Đếm khách"
          data-pop={phase}
          className={cn(
            panelClassName,
            "gm-count-pop absolute top-1/2 right-[calc(100%+8px)] flex w-[268px] max-w-[calc(100vw-72px)] flex-col gap-1 px-2.5 py-1.5 text-left shadow-[var(--shadow-float)]",
          )}
        >
          {children}
        </div>
      ) : null}
    </div>
  )
}
