import { ChevronDown, Minus, Plus } from "lucide-react"
import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { GUEST_QUICK } from "@/domain/booking-rules"
import { GuestCountInput, type GuestCountLayout } from "./guest-count-input"
import { shownCount, typeCount, type CountDraft } from "./guest-count-draft"
import {
  emptyGuestMix,
  FOREIGN_GUEST_KEYS,
  foreignGuests,
  GUEST_MIX_LABEL,
  guestMixText,
  guestMixTotal,
  setGuestGroup,
  type GuestMix,
  type StoredGuests,
} from "@/domain/guest-mix"
import { useGuestMixEnabled } from "@/domain/use-guest-mix-enabled"
import { cn } from "@/lib/utils"

/** Giới hạn số khách một booking của máy chủ; form nào đang chặn thấp hơn thì truyền `max` của nó. */
const MAX_PARTY = 500

/**
 * Ô nhập số khách theo tệp, dùng chung cho mọi form (22/12/2026).
 *
 * Bàn toàn khách Việt là đa số nên phần nước ngoài thu gọn; có khách nước ngoài thì mở sẵn.
 * `value` luôn là số hợp lệ (tổng từ 1 đến `max`), nên form không phải kiểm lại.
 * `compact` bỏ hàng nút nhanh 1–8 cho hộp thoại và form ngắn.
 *
 * 21GAM không chia tệp: hiện ô số khách cũ theo `countLayout`, cả tổng nằm ở `local` và không gửi đi.
 */
export function GuestMixInput({ countLayout, ...props }: GuestMixInputProps) {
  const guestMixEnabled = useGuestMixEnabled()
  if (guestMixEnabled) return <GuestMixGroups {...props} />
  const { value, onChange, max = MAX_PARTY, compact, disabled } = props
  return (
    <GuestCountInput
      value={guestMixTotal(value)}
      onChange={(count) => onChange(emptyGuestMix(count))}
      max={max}
      layout={countLayout ?? (compact ? "stepper" : "picker")}
      disabled={disabled}
    />
  )
}

interface GuestMixInputProps {
  value: GuestMix
  onChange: (value: GuestMix) => void
  max?: number
  compact?: boolean
  /** Kiểu ô nhập ở quán không chia tệp; mặc định theo `compact`. */
  countLayout?: GuestCountLayout
  disabled?: boolean
}

function GuestMixGroups({
  value,
  onChange,
  max = MAX_PARTY,
  compact = false,
  disabled = false,
}: Omit<GuestMixInputProps, "countLayout">) {
  const id = useId()
  const foreign = foreignGuests(value)
  // Người dùng tự thu gọn được, nhưng số nước ngoài đến từ bên ngoài (đổi booking) thì phải thấy ngay.
  const [open, setOpen] = useState(foreign > 0)
  const [seenForeign, setSeenForeign] = useState(foreign > 0)
  if (foreign > 0 !== seenForeign) {
    setSeenForeign(foreign > 0)
    if (foreign > 0) setOpen(true)
  }
  const total = guestMixTotal(value)
  /** Trả về số thật sự được nhận sau khi chặn giới hạn. */
  const set = (key: keyof GuestMix, count: number) => {
    const next = setGuestGroup(value, key, count, max)
    onChange(next)
    return next[key]
  }
  const steps = (key: keyof GuestMix) => ({
    name: key === "foreignUnknown" ? "chưa rõ" : GUEST_MIX_LABEL[key],
    canDecrease: !disabled && value[key] > 0 && total > 1,
    canIncrease: !disabled && total < max,
    onStep: (by: 1 | -1) => set(key, value[key] + by),
  })

  return (
    <div className="@container flex w-full min-w-0 flex-col gap-2" role="group" aria-label="Số khách">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={`${id}-local`} className="min-w-0 text-sm font-medium">
          Khách Việt
        </label>
        <Steps {...steps("local")}>
          <CountInput id={`${id}-local`} value={value.local} disabled={disabled} onCount={(n) => set("local", n)} />
        </Steps>
      </div>
      {compact ? null : (
        <div
          role="radiogroup"
          aria-label="Chọn nhanh số khách Việt"
          // Máy hẹp 360px chỉ đủ sáu nút rộng trên 40px một hàng; 7 và 8 bấm + hoặc gõ.
          className="grid grid-cols-6 gap-1 @min-[372px]:grid-cols-8"
        >
          {GUEST_QUICK.map((n) => {
            const on = value.local === n
            return (
              <Button
                key={n}
                type="button"
                variant="outline"
                role="radio"
                aria-checked={on}
                aria-label={`${n} khách Việt`}
                disabled={disabled || foreign + n > max}
                className={cn(
                  "tnum min-w-0 px-0",
                  n > 6 && "hidden @min-[372px]:inline-flex",
                  on && "border-primary bg-primary-tint font-semibold text-primary-ink",
                )}
                onClick={() => set("local", n)}
              >
                {n}
              </Button>
            )
          })}
        </div>
      )}
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${id}-foreign`}
        onClick={() => setOpen(!open)}
        className="flex min-h-11 w-full items-center gap-2 rounded-md text-left text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-primary/25"
      >
        <span className="min-w-0 flex-1">Khách nước ngoài</span>
        <span className={cn("tnum text-base font-semibold", foreign === 0 && "text-tx-3")}>{foreign}</span>
        <ChevronDown
          className={cn("size-4 shrink-0 text-tx-3 transition-transform", open && "rotate-180")}
          aria-hidden
        />
      </button>
      {open ? (
        <div id={`${id}-foreign`} className="flex flex-col gap-1.5 border-l-2 border-border pl-3">
          {FOREIGN_GUEST_KEYS.map((key) => (
            <div key={key} className="flex items-center justify-between gap-2">
              <span className="min-w-0 text-sm">{GUEST_MIX_LABEL[key]}</span>
              <Steps {...steps(key)}>
                <output className="tnum w-12 text-center text-base font-semibold" aria-live="polite">
                  {value[key]}
                </output>
              </Steps>
            </div>
          ))}
          <p className="text-xs text-pretty text-tx-3">Mỹ, Úc tính vào Âu. Hàn, Nhật, Trung tính vào Á.</p>
        </div>
      ) : null}
      {/* Đang mở phần nước ngoài thì giữ sẵn chỗ cho nút, để nút hiện ra không đẩy form dưới ngón tay. */}
      <div className={cn("flex items-center justify-between gap-2", open && "min-h-11")}>
        <span className="tnum text-sm font-semibold" aria-live="polite">{`Tổng: ${total} khách`}</span>
        {foreign > 0 && value.local > 0 ? (
          <Button
            type="button"
            variant="ghost"
            className="px-2 text-primary-ink"
            disabled={disabled}
            onClick={() => set("local", 0)}
          >
            Không có khách Việt
          </Button>
        ) : null}
      </div>
    </div>
  )
}

function Steps({
  name,
  canDecrease,
  canIncrease,
  onStep,
  children,
}: {
  name: string
  canDecrease: boolean
  canIncrease: boolean
  onStep: (by: 1 | -1) => void
  children: React.ReactNode
}) {
  return (
    <div className="inline-flex shrink-0 items-center rounded-xl border bg-surface-2">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Giảm khách ${name}`}
        disabled={!canDecrease}
        onClick={() => onStep(-1)}
      >
        <Minus />
      </Button>
      {children}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={`Tăng khách ${name}`}
        disabled={!canIncrease}
        onClick={() => onStep(1)}
      >
        <Plus />
      </Button>
    </div>
  )
}

/** Gõ thẳng số lớn. Ô trống hoặc chữ thì giữ số cũ, rời ô là hiện lại số đang có hiệu lực. */
function CountInput({
  id,
  value,
  disabled,
  onCount,
}: {
  id: string
  value: number
  disabled: boolean
  onCount: (count: number) => number
}) {
  const [draft, setDraft] = useState<CountDraft | null>(null)
  if (draft && draft.count !== value) setDraft(null)
  return (
    <input
      id={id}
      className="tnum h-11 w-12 bg-transparent text-center text-base font-semibold outline-none focus-visible:rounded-md focus-visible:ring-[3px] focus-visible:ring-primary/25"
      inputMode="numeric"
      pattern="[0-9]*"
      enterKeyHint="done"
      autoComplete="off"
      maxLength={3}
      disabled={disabled}
      value={shownCount(draft, value)}
      onFocus={(e) => e.target.select()}
      onBlur={() => setDraft(null)}
      onChange={(e) => setDraft(typeCount(e.target.value, value, onCount))}
    />
  )
}

/** Dòng nhỏ dưới số khách ở màn chi tiết; toàn khách Việt hoặc chưa phân loại thì không hiện gì. */
export function GuestMixLine({ mix, className }: { mix: GuestMix | null | undefined; className?: string }) {
  const text = guestMixText(mix)
  return text ? <span className={cn("tnum block text-xs text-muted-foreground", className)}>{text}</span> : null
}

/**
 * Ô nhập cho bản ghi đã có: booking cũ chưa phân loại chỉ hiện số khách, chạm "Phân loại" mới bắt đầu
 * đếm theo tệp. `edited` là null khi chưa chạm: form không gửi `guestMix` và bản ghi giữ nguyên.
 */
export function GuestMixField({
  stored,
  edited,
  onChange,
  ...props
}: Omit<React.ComponentProps<typeof GuestMixInput>, "value" | "onChange"> & {
  stored: StoredGuests
  edited: GuestMix | null
  onChange: (edited: GuestMix | null) => void
}) {
  const guestMixEnabled = useGuestMixEnabled()
  if (!guestMixEnabled)
    return (
      <GuestMixInput
        value={edited ?? emptyGuestMix(stored.partySize)}
        // Quay về đúng số đang lưu thì coi như chưa sửa.
        onChange={(mix) => onChange(guestMixTotal(mix) === stored.partySize ? null : mix)}
        {...props}
      />
    )
  const value = edited ?? stored.guestMix
  if (value)
    return (
      <div className="grid gap-1">
        <GuestMixInput value={value} onChange={onChange} {...props} />
        {stored.guestMix ? null : (
          <Button
            type="button"
            variant="ghost"
            className="justify-self-start px-2 text-tx-2"
            disabled={props.disabled}
            onClick={() => onChange(null)}
          >
            Bỏ phân loại
          </Button>
        )}
      </div>
    )
  return (
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
      <span className="tnum text-sm font-medium">{`Chưa phân loại ${stored.partySize} khách`}</span>
      <Button
        type="button"
        variant="outline"
        disabled={props.disabled}
        onClick={() => onChange(emptyGuestMix(stored.partySize))}
      >
        Phân loại
      </Button>
    </div>
  )
}
