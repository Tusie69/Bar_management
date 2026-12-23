/**
 * Khu Social của Lễ tân: nút trên sơ đồ và danh sách nhóm khách đứng (22/12/2026).
 *
 * Quyền và luật thật nằm ở máy chủ; màn này chỉ ẩn nút người dùng không có quyền và nói trước lý do nhóm còn nợ chưa
 * về được. Xếp nhóm vào bàn dùng luồng chọn bàn sẵn có của từng khung (điện thoại, máy tính) qua `startPick`.
 */
import { ArrowLeft, UserPlus } from "lucide-react"
import { useState } from "react"
import { ConfirmAction } from "@/components/dialogs"
import { GuestMixField, GuestMixInput } from "@/components/guest-mix-input"
import { PurgeEntryButton } from "@/components/purge-entry"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { editedGuests, emptyGuestMix, guestMixTotal, type GuestMix } from "@/domain/guest-mix"
import { socialSummary, type SocialGroupView, type SocialView } from "@/domain/social"
import { useAction } from "@/hooks/use-action"
import { useIdempotencyKey } from "@/hooks/use-idempotency-key"
import { isPlausibleVnPhone, noteHasPhoneNumber } from "@/lib/text"
import type { BusinessDate } from "@/lib/time"
import { cn } from "@/lib/utils"
import { api } from "@/services"
import { useCan } from "@/state/session"
import { useStandingGuestsSupported } from "./social-venue"
import { SocialGroupLine } from "./social-group-line"
import { SocialTableButton } from "./social-table-button"

/** Phần chung của `TablePick` (điện thoại) và `PickRequest` (máy tính). */
export interface SocialSeatPick {
  title: string
  hint: string
  multi: true
  targetParty: number
  confirmLabel: string
  onConfirm: (tableIds: number[]) => Promise<boolean>
}

interface SocialProps {
  social: SocialView
  businessDate: BusinessDate
  startPick: (pick: SocialSeatPick) => void
}

export function ReceptionSocial({
  frame,
  className,
  ...props
}: SocialProps & {
  /** Khung điện thoại của Lễ tân: danh sách mở từ dưới lên và theo màu của khung đó. */
  frame?: "mobile" | "reception"
  className?: string
}) {
  const [open, setOpen] = useState(false)
  if (!useStandingGuestsSupported()) return null
  return (
    <>
      <SocialTableButton social={props.social} onOpen={() => setOpen(true)} className={className} />
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          {...(frame ? { "data-gm": "" } : {})}
          data-receptionist-frame={frame === "reception" ? "true" : undefined}
          side={frame ? "bottom" : "right"}
          className={cn(
            "gap-0 overflow-hidden p-0",
            frame ? "max-h-[88dvh] w-full rounded-t-[20px]" : "w-full sm:max-w-[440px]",
            frame === "reception" && "mx-auto max-w-[var(--gm-max-w)]",
          )}
        >
          <SheetHeader className="border-b px-4 pt-5 pb-3 text-left">
            <SheetTitle className="text-[19px] font-bold">Khách đứng</SheetTitle>
            <SheetDescription className="tnum">{socialSummary(props.social)}</SheetDescription>
          </SheetHeader>
          <SocialGroups {...props} onClose={() => setOpen(false)} />
        </SheetContent>
      </Sheet>
    </>
  )
}

/** Thân danh sách; tách khỏi cửa sổ để kiểm được bằng `renderToString`. */
export function SocialGroups({ social, businessDate, startPick, onClose }: SocialProps & { onClose: () => void }) {
  const { run, pending } = useAction()
  const canAdd = useCan("visit.walkin")
  const canMove = useCan("visit.move")
  const canEnd = useCan("visit.end")
  const [idempotencyKey, renewKey] = useIdempotencyKey()
  const [form, setForm] = useState<"new" | number | null>(null)
  const [leaving, setLeaving] = useState<SocialGroupView | null>(null)

  const editing = typeof form === "number" ? social.groups.find((group) => group.visitId === form) : undefined
  // Nhóm đang sửa vừa đóng ở máy khác thì quay về danh sách.
  if (form === "new" || editing)
    return (
      <SocialGroupForm
        // Bản mới từ máy khác thì mở lại form trên số mới, không ghi đè bằng số cũ.
        key={editing ? `${editing.visitId}:${editing.version}` : "new"}
        group={editing}
        businessDate={businessDate}
        onDone={() => setForm(null)}
      />
    )

  const addAnonymous = async () => {
    const added = await run(() => api.createSocialGroup({ partySize: 1, guestMix: emptyGuestMix(1), idempotencyKey }))
    if (added) renewKey()
  }
  const seat = (group: SocialGroupView) => {
    onClose()
    startPick({
      title: `Xếp ${group.label} vào bàn`,
      hint: `Chạm bàn trống cho ${group.partySize} khách. Món và bill của nhóm đi theo.`,
      multi: true,
      targetParty: group.partySize,
      confirmLabel: "Xếp vào bàn",
      onConfirm: async (tableIds) =>
        !!(await run((_reason, confirmations) =>
          api.seatSocialGroup({
            visitId: group.visitId,
            version: group.version,
            tableIds,
            capacityOverrideConfirmed: confirmations?.capacityOverrideConfirmed,
          }),
        )),
    })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {canAdd ? (
        <div className="grid shrink-0 grid-cols-2 gap-2 border-b px-4 py-3">
          <Button type="button" className="h-12" disabled={pending} onClick={addAnonymous}>
            <UserPlus /> Khách lẻ
          </Button>
          <Button type="button" variant="outline" className="h-12" disabled={pending} onClick={() => setForm("new")}>
            Thêm nhóm
          </Button>
        </div>
      ) : null}
      <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto px-4 pb-[max(12px,env(safe-area-inset-bottom))]">
        {social.groups.length === 0 ? (
          <li className="py-8 text-center text-sm text-tx-2">Chưa có nhóm khách đứng.</li>
        ) : null}
        {social.groups.map((group) => (
          <li key={group.visitId} className="grid gap-2 py-3">
            <SocialGroupLine group={group} />
            <div className="flex gap-2">
              {canAdd ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 flex-1 px-2"
                  disabled={pending}
                  onClick={() => setForm(group.visitId)}
                >
                  Sửa
                </Button>
              ) : null}
              {canMove ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 flex-1 px-2"
                  disabled={pending}
                  onClick={() => seat(group)}
                >
                  Xếp vào bàn
                </Button>
              ) : null}
              {canEnd ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 flex-1 px-2"
                  disabled={pending || group.payment === "OPEN"}
                  onClick={() => setLeaving(group)}
                >
                  Khách về
                </Button>
              ) : null}
            </div>
            {canEnd && group.payment === "OPEN" ? (
              <p className="text-xs text-tx-2">Còn món hoặc bill chưa thu, thu xong mới cho khách về được.</p>
            ) : null}
          </li>
        ))}
      </ul>
      <ConfirmAction
        open={leaving !== null}
        onOpenChange={(open) => !open && setLeaving(null)}
        title={`${leaving?.label ?? "Nhóm"} đã về?`}
        description="Nhóm khách đứng đã rời quán, vẫn được tính trong Tổng khách và text Zalo."
        confirmLabel="Khách về"
        onConfirm={async () => {
          if (leaving) await run(() => api.endVisit(leaving.visitId, leaving.version))
        }}
      />
    </div>
  )
}

/** Thêm nhóm (không có `group`) hoặc sửa nhóm. */
export function SocialGroupForm({
  group,
  businessDate,
  onDone,
}: {
  group?: SocialGroupView
  businessDate: BusinessDate
  onDone: () => void
}) {
  const { run, pending } = useAction()
  const [idempotencyKey] = useIdempotencyKey()
  const [name, setName] = useState(group?.guestName ?? "")
  const [phone, setPhone] = useState("")
  const [mix, setMix] = useState<GuestMix>(() => emptyGuestMix(1))
  const [edited, setEdited] = useState<GuestMix | null>(null)

  const trimmed = name.trim()
  const nameError = noteHasPhoneNumber(trimmed)
    ? "Không nhập số điện thoại vào ô tên."
    : group?.phoneLast3 && !trimmed
      ? "Khách này đã lưu số điện thoại nên cần có tên."
      : null
  const phoneInvalid = !!phone.trim() && !isPlausibleVnPhone(phone)

  const save = async () => {
    const done = await run(() => {
      if (!group)
        return api.createSocialGroup({
          guestName: trimmed || undefined,
          phone: phone.trim() || undefined,
          partySize: guestMixTotal(mix),
          guestMix: mix,
          idempotencyKey,
        })
      const guests = editedGuests(group, edited)
      return api.updateSocialGroup({
        visitId: group.visitId,
        version: group.version,
        guestName: trimmed || null,
        partySize: guests.partySize,
        guestMix: guests.guestMix ?? group.guestMix ?? null,
      })
    })
    if (done) onDone()
  }

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto px-4 py-3">
        <Button type="button" variant="ghost" className="justify-self-start px-2" onClick={onDone}>
          <ArrowLeft /> Danh sách nhóm
        </Button>
        <div className="grid gap-1.5">
          <Label htmlFor="social-name">Tên khách (không bắt buộc)</Label>
          <Input
            id="social-name"
            className="h-11"
            maxLength={150}
            value={name}
            aria-invalid={!!nameError}
            onChange={(event) => setName(event.target.value)}
          />
          {nameError ? <p className="text-sm text-destructive">{nameError}</p> : null}
        </div>
        {group ? null : (
          <div className="grid gap-1.5">
            <Label htmlFor="social-phone">Số điện thoại (không bắt buộc)</Label>
            <Input
              id="social-phone"
              className="h-11"
              type="tel"
              inputMode="tel"
              value={phone}
              aria-invalid={phoneInvalid}
              onChange={(event) => setPhone(event.target.value)}
            />
            {phoneInvalid ? <p className="text-sm text-destructive">SĐT phải có 10 số và bắt đầu bằng 0.</p> : null}
          </div>
        )}
        {group ? (
          <GuestMixField stored={group} edited={edited} onChange={setEdited} />
        ) : (
          <GuestMixInput value={mix} onChange={setMix} />
        )}
        {group ? (
          <PurgeEntryButton
            target={{ kind: "visit", id: group.visitId, version: group.version }}
            businessDate={businessDate}
            onPurged={onDone}
          />
        ) : null}
      </div>
      <div className="shrink-0 border-t px-4 pt-3 pb-[max(14px,env(safe-area-inset-bottom))]">
        <Button type="submit" size="lg" className="h-12 w-full" disabled={pending || !!nameError || phoneInvalid}>
          {group ? "Lưu nhóm" : "Thêm nhóm"}
        </Button>
      </div>
    </form>
  )
}
