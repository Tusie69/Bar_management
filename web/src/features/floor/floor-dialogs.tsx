/**
 * Small task dialogs. Each body mounts only while open, so its local state
 * starts fresh from props every time (no reset effects).
 */
import { useState } from "react"
import { GuestMixField } from "@/components/guest-mix-input"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { useGuestMixEnabled } from "@/domain/use-guest-mix-enabled"
import { editedGuests, GUESTS_REQUIRED_TEXT, guestCountText, guestMixTotal, type EditedGuests, type GuestMix, type StoredGuests } from "@/domain/guest-mix"
import { NOTE_PHONE_ERROR, noteHasPhoneNumber } from "@/lib/text"
import { fmtTime, MS } from "@/lib/time"

function useBusy() {
  const [busy, setBusy] = useState(false)
  const wrap = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await fn()
    } finally {
      setBusy(false)
    }
  }
  return [busy, wrap] as const
}

/* ---------------- guest count ---------------- */

interface GuestCountProps {
  title: string
  description: React.ReactNode
  /** Số khách đang lưu; nhận thẳng booking, phiên, chỗ giữ hoặc mục chờ. */
  guests: StoredGuests
  /** Chỉ dùng khi máy chủ không nhận sửa số khách trong thao tác này. */
  readOnly?: boolean
  confirmLabel: string
  /** "Sửa số khách": mở sẵn ô quốc tịch, chưa đủ quốc tịch thì chưa lưu được. */
  required?: boolean
  /** Tổng số ghế của bàn; vượt thì báo, không chặn. */
  capacity?: number
  onConfirm: (guests: EditedGuests) => Promise<unknown>
}

function useOpenSession(open: boolean) {
  const [sessionId, setSessionId] = useState(0)
  const [wasOpen, setWasOpen] = useState(false)
  if (open && !wasOpen) {
    setWasOpen(true)
    setSessionId((n) => n + 1)
  } else if (!open && wasOpen) {
    setWasOpen(false)
  }
  return sessionId
}

export function GuestCountDialog({
  open,
  onOpenChange,
  ...props
}: GuestCountProps & { open: boolean; onOpenChange: (o: boolean) => void }) {
  const sessionId = useOpenSession(open)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] scrollbar-thin overflow-y-auto">
        {sessionId > 0 ? <GuestCountBody key={sessionId} {...props} onCancel={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function GuestCountBody({
  title,
  description,
  guests,
  readOnly = false,
  confirmLabel,
  required = false,
  capacity,
  onConfirm,
  onCancel,
}: GuestCountProps & { onCancel: () => void }) {
  const guestMixEnabled = useGuestMixEnabled()
  // null = chưa chạm: hiện và gửi theo số đang lưu, kể cả khi máy khác vừa sửa lúc hộp đang mở.
  const [edited, setEdited] = useState<GuestMix | null>(null)
  const [busy, run] = useBusy()
  const current = edited ?? guests.guestMix
  const incomplete = required && (!current || guestMixTotal(current) === 0)
  const next = editedGuests(guests, edited)
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription asChild>
          <div className="text-[15px] text-muted-foreground">{description}</div>
        </DialogDescription>
      </DialogHeader>
      {readOnly || !guestMixEnabled ? (
        <div className="grid gap-1.5 py-1">
          <Label>Số khách</Label>
          <div className="flex items-center justify-between rounded-xl border bg-surface-2 px-3.5 py-2.5 text-sm">
            <span className="font-semibold text-foreground">{guestCountText(guests)}</span>
            <span className="text-xs text-muted-foreground">
              {readOnly ? "Lấy theo mục chờ" : "Đổi số khách cần sửa booking trước"}
            </span>
          </div>
        </div>
      ) : (
        <div className="grid gap-1.5">
          <Label>Số khách thực tế</Label>
          <GuestMixField
            stored={guests}
            edited={edited}
            onChange={setEdited}
            compact
            required={required}
            disabled={busy}
          />
          {incomplete ? <p className="text-sm text-tx-2">{GUESTS_REQUIRED_TEXT}</p> : null}
          {capacity && next.partySize > capacity ? (
            <p role="status" className="text-sm font-medium text-st-late-ink">
              {next.partySize} khách, vượt {capacity} chỗ của bàn. Vẫn lưu được.
            </p>
          ) : null}
        </div>
      )}
      <DialogFooter>
        <Button variant="ghost" onClick={onCancel}>
          Quay lại
        </Button>
        <Button disabled={busy || incomplete} onClick={() => run(() => onConfirm(next))}>
          {confirmLabel}
        </Button>
      </DialogFooter>
    </>
  )
}

/* ---------------- split ---------------- */

interface SplitProps {
  tables: { id: number; label: string }[]
  idle?: boolean
  onConfirm: (keepIds: number[]) => Promise<unknown>
}

export function SplitDialog({
  open,
  onOpenChange,
  ...props
}: SplitProps & { open: boolean; onOpenChange: (o: boolean) => void }) {
  const sessionId = useOpenSession(open)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {sessionId > 0 ? <SplitBody key={sessionId} {...props} onCancel={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function SplitBody({ tables, idle, onConfirm, onCancel }: SplitProps & { onCancel: () => void }) {
  const [keep, setKeep] = useState<number[]>(() => tables.map((t) => t.id))
  const [busy, run] = useBusy()
  const released = tables.filter((t) => !keep.includes(t.id))
  return (
    <>
      <DialogHeader>
        <DialogTitle>Tách bàn</DialogTitle>
        <DialogDescription>
          {idle
            ? "Tách cụm bàn trống thành các bàn đơn. Lịch sử booking và lượt khách cũ vẫn được giữ."
            : "Ký hiệu ghép sẽ biến mất. Chọn bàn giữ lại cho đoàn khách; bàn bỏ chọn sẽ được nhả. Phải nhả ít nhất một bàn. Lịch sử sử dụng vẫn được giữ."}
        </DialogDescription>
      </DialogHeader>
      {!idle ? (
        <div className="grid gap-2">
          {tables.map((t) => (
            <Label
              key={t.id}
              htmlFor={`keep-${t.id}`}
              className="flex h-12 cursor-pointer items-center gap-3 rounded-xl border border-border bg-surface-1 px-3.5 font-normal shadow-2xs transition-colors hover:bg-surface-2/60 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary-tint"
            >
              <Checkbox
                id={`keep-${t.id}`}
                checked={keep.includes(t.id)}
                onCheckedChange={(v) => setKeep((k) => (v ? [...k, t.id] : k.filter((x) => x !== t.id)))}
              />
              <span className="font-semibold text-foreground">{t.label}</span>
              <span className="ml-auto text-sm text-muted-foreground">
                {keep.includes(t.id) ? "Giữ cho đoàn" : "Nhả bàn"}
              </span>
            </Label>
          ))}
        </div>
      ) : null}
      {!idle && keep.length === 0 ? (
        <p className="text-sm text-destructive">Giữ ít nhất một bàn. Muốn trả hết bàn hãy dùng Nhả bàn.</p>
      ) : null}
      {!idle && released.length === 0 ? (
        <p className="text-sm text-destructive">Bỏ chọn ít nhất một bàn để nhả, nếu không thì không có gì để tách.</p>
      ) : null}
      <DialogFooter>
        <Button variant="ghost" onClick={onCancel}>
          Quay lại
        </Button>
        <Button
          disabled={busy || (!idle && (keep.length === 0 || released.length === 0))}
          onClick={() => run(() => onConfirm(idle ? [] : keep))}
        >
          {idle
            ? "Tách thành bàn đơn"
            : released.length
              ? `Tách và nhả ${released.map((t) => t.label).join(", ")}`
              : "Chọn bàn để nhả"}
        </Button>
      </DialogFooter>
    </>
  )
}

/* ---------------- extend hold ---------------- */

interface ExtendProps {
  deadline: Date
  onConfirm: (deadline: Date, reason: string) => Promise<unknown>
}

export function ExtendHoldDialog({
  open,
  onOpenChange,
  ...props
}: ExtendProps & { open: boolean; onOpenChange: (o: boolean) => void }) {
  const sessionId = useOpenSession(open)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {sessionId > 0 ? <ExtendBody key={sessionId} {...props} onCancel={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function ExtendBody({ deadline, onConfirm, onCancel }: ExtendProps & { onCancel: () => void }) {
  const [minutes, setMinutes] = useState(15)
  const [reason, setReason] = useState("")
  const [busy, run] = useBusy()
  const next = new Date(deadline.getTime() + minutes * MS.MIN)
  const invalid = noteHasPhoneNumber(reason)
  return (
    <>
      <DialogHeader>
        <DialogTitle>Gia hạn giữ bàn</DialogTitle>
        <DialogDescription>
          Hạn hiện tại {fmtTime(deadline)}. Gia hạn là thỏa thuận với khách (NEGOTIATED) và được ghi nhật ký.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Thêm thời gian">
        {[10, 15, 30, 45].map((m) => (
          <Button
            key={m}
            type="button"
            role="radio"
            aria-checked={minutes === m}
            variant={minutes === m ? "default" : "outline"}
            onClick={() => setMinutes(m)}
          >
            +{m}'
          </Button>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">
        Hạn mới: <span className="text-foreground">{fmtTime(next)}</span>
      </p>
      <div className="grid gap-1.5">
        <Label htmlFor="extend-reason">Lý do</Label>
        <Textarea
          id="extend-reason"
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Ví dụ: khách báo kẹt xe, tới trễ 15 phút"
          aria-invalid={invalid}
        />
        {invalid ? <p className="text-sm text-destructive">{NOTE_PHONE_ERROR}</p> : null}
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onCancel}>
          Quay lại
        </Button>
        <Button disabled={busy || !reason.trim() || invalid} onClick={() => run(() => onConfirm(next, reason.trim()))}>
          Gia hạn đến {fmtTime(next)}
        </Button>
      </DialogFooter>
    </>
  )
}
