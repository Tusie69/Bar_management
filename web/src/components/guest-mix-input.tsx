import { Minus, Plus } from "lucide-react"
import { useId, useState } from "react"
import { Button } from "@/components/ui/button"
import { GuestCountInput, type GuestCountLayout } from "./guest-count-input"
import { shownCount, typeCount, type CountDraft } from "./guest-count-draft"
import {
  asianUnsplit,
  emptyGuestMix,
  GUEST_GROUP_LABEL,
  GUEST_GROUPS,
  guestGroupCount,
  guestMixText,
  guestMixTotal,
  setGuestGroup,
  type GuestGroup,
  type GuestMix,
  type StoredGuests,
} from "@/domain/guest-mix"
import { useGuestMixEnabled } from "@/domain/use-guest-mix-enabled"
import { cn } from "@/lib/utils"

/** Giới hạn số khách một booking của máy chủ; form nào đang chặn thấp hơn thì truyền `max` của nó. */
const MAX_PARTY = 500

/**
 * Ô nhập số khách theo quốc tịch, dùng chung cho mọi form (27/12/2026).
 *
 * Mọi ô bắt đầu từ 0 (`newGuestMix`), nên tổng có thể là 0: form gửi đi phải tự chặn. Tổng không vượt `max`.
 * Mỹ, Úc tính vào Âu.
 *
 * Quán không chia quốc tịch (21GAM): hiện ô số khách cũ theo `countLayout`, cả tổng nằm ở `local` và không gửi đi.
 */
export function GuestMixInput({ countLayout, ...props }: GuestMixInputProps) {
  const guestMixEnabled = useGuestMixEnabled()
  const { compact, ...groups } = props
  if (guestMixEnabled) return <GuestMixGroups {...groups} />
  const { value, onChange, max = MAX_PARTY, disabled } = props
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
  /** Chỉ cho quán không chia quốc tịch: bỏ hàng nút nhanh. */
  compact?: boolean
  /** Kiểu ô nhập ở quán không chia quốc tịch; mặc định theo `compact`. */
  countLayout?: GuestCountLayout
  disabled?: boolean
}

function GuestMixGroups({
  value,
  onChange,
  max = MAX_PARTY,
  disabled = false,
}: Omit<GuestMixInputProps, "countLayout" | "compact">) {
  const id = useId()
  const total = guestMixTotal(value)
  const unsplit = asianUnsplit(value)
  /** Trả về số thật sự được nhận sau khi chặn giới hạn. */
  const set = (group: GuestGroup, count: number) => {
    const next = setGuestGroup(value, group, count, max)
    onChange(next)
    return guestGroupCount(next, group)
  }
  return (
    <div className="flex w-full min-w-0 flex-col gap-2" role="group" aria-label="Số khách theo quốc tịch">
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 text-xs text-tx-3">Mỹ, Úc tính vào Âu</span>
        <span
          className={cn("tnum shrink-0 text-base font-semibold", total === 0 && "text-tx-3")}
          aria-live="polite"
        >{`${total} khách`}</span>
      </div>
      <div className="grid grid-cols-4 gap-1">
        {[...GUEST_GROUPS, ...(value.foreignUnknown > 0 ? (["foreignUnknown"] as const) : [])].map((group) => (
          <GroupCell
            key={group}
            id={`${id}-${group}`}
            name={group === "otherAsian" && unsplit ? "Á chưa tách" : GUEST_GROUP_LABEL[group]}
            count={guestGroupCount(value, group)}
            disabled={disabled}
            // "Chưa rõ" chỉ còn ở bản ghi cũ: bớt đi được, không thêm vào.
            canIncrease={total < max && group !== "foreignUnknown"}
            onCount={(count) => set(group, group === "foreignUnknown" ? Math.min(count, value.foreignUnknown) : count)}
          />
        ))}
      </div>
    </div>
  )
}

function GroupCell({
  id,
  name,
  count,
  disabled,
  canIncrease,
  onCount,
}: {
  id: string
  name: string
  count: number
  disabled: boolean
  canIncrease: boolean
  onCount: (count: number) => number
}) {
  return (
    <div
      data-filled={count > 0 || undefined}
      className={cn(
        "relative flex min-w-0 flex-col rounded-lg border bg-surface-1",
        count > 0 && "border-primary bg-primary-tint",
      )}
    >
      {/* Bốn ô một hàng ở màn 360px: tên nằm trong vùng chạm của ô số, dưới là hai nút chia đôi bề ngang. */}
      <label
        htmlFor={id}
        className={cn(
          "pointer-events-none absolute inset-x-0 top-1 text-center text-[13px] leading-tight font-medium",
          count > 0 ? "text-primary-ink" : "text-tx-2",
        )}
      >
        {name}
      </label>
      <CountInput id={id} value={count} disabled={disabled} onCount={onCount} />
      <div className="grid grid-cols-2">
        <Button
          type="button"
          variant="ghost"
          className="h-10 w-full min-w-0 px-0"
          aria-label={`Giảm khách ${name}`}
          disabled={disabled || count === 0}
          onClick={() => onCount(count - 1)}
        >
          <Minus />
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="h-10 w-full min-w-0 px-0"
          aria-label={`Tăng khách ${name}`}
          disabled={disabled || !canIncrease}
          onClick={() => onCount(count + 1)}
        >
          <Plus />
        </Button>
      </div>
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
      className="tnum h-11 w-full min-w-0 rounded-lg bg-transparent px-0 pt-5 text-center text-base leading-none font-semibold outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:ring-inset"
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

/** Dòng nhỏ dưới số khách ở màn chi tiết; toàn khách Local hoặc chưa phân loại thì không hiện gì. */
export function GuestMixLine({ mix, className }: { mix: GuestMix | null | undefined; className?: string }) {
  const text = guestMixText(mix)
  return text ? <span className={cn("tnum block text-xs text-muted-foreground", className)}>{text}</span> : null
}

/**
 * Ô nhập cho bản ghi đã có. Bản ghi cũ chưa có quốc tịch: lúc check-in chỉ mời phân loại, chạm "Phân loại" mới bắt đầu
 * đếm; form sửa (`required`) thì mở sẵn các ô. `edited` là null khi chưa chạm: form không gửi `guestMix`.
 */
export function GuestMixField({
  stored,
  edited,
  onChange,
  required = false,
  ...props
}: Omit<React.ComponentProps<typeof GuestMixInput>, "value" | "onChange"> & {
  stored: StoredGuests
  edited: GuestMix | null
  onChange: (edited: GuestMix | null) => void
  required?: boolean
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
  const value = edited ?? stored.guestMix ?? (required ? emptyGuestMix(0) : null)
  if (value)
    return (
      <div className="grid gap-1.5">
        {stored.guestMix ? null : (
          <p className="tnum text-sm text-tx-2">{`Đang ghi ${stored.partySize} khách, chưa có quốc tịch.`}</p>
        )}
        <GuestMixInput value={value} onChange={onChange} {...props} />
        {stored.guestMix || required ? null : (
          <Button
            type="button"
            variant="ghost"
            className="justify-self-start px-2 text-tx-2"
            disabled={props.disabled}
            onClick={() => onChange(null)}
          >
            Để sau
          </Button>
        )}
      </div>
    )
  return (
    <div className="flex min-h-11 flex-wrap items-center justify-between gap-2">
      <span className="tnum text-sm font-medium">{`${stored.partySize} khách, chưa có quốc tịch`}</span>
      <Button type="button" variant="outline" disabled={props.disabled} onClick={() => onChange(emptyGuestMix(0))}>
        Phân loại
      </Button>
    </div>
  )
}
