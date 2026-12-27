import { ListPlus, MapPinned, UserPlus } from "lucide-react"
import { useMemo, useState } from "react"
import { useNavigate } from "react-router"
import { GuardedButton, SectionTitle } from "@/components/common"
import { GuestMixInput } from "@/components/guest-mix-input"
import { GUESTS_REQUIRED_TEXT, guestMixTotal, newGuestMix } from "@/domain/guest-mix"
import { CustomerSuggestions } from "@/components/customer-suggestions"
import { useCustomerLink } from "@/hooks/use-customer-link"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { useAction } from "@/hooks/use-action"
import { useIdempotencyKey } from "@/hooks/use-idempotency-key"
import { isPlausibleVnPhone } from "@/lib/text"
import { cn } from "@/lib/utils"
import { api } from "@/services"
import { useUi } from "@/state/ui"
import { CapacityWarning } from "./capacity-warning"
import { useFloorModel } from "./use-floor-model"

/**
 * Walk-in in two taps: party size -> suggested table (fits, free, not spare).
 * If nothing fits now: add to the WALK_IN waitlist instead of seating.
 */
export function WalkInSheet() {
  const open = useUi((s) => s.walkInOpen)
  const close = useUi((s) => s.closeWalkIn)
  const [sessionId, setSessionId] = useState(0)
  const [wasOpen, setWasOpen] = useState(false)
  if (open && !wasOpen) {
    setWasOpen(true)
    setSessionId((n) => n + 1)
  } else if (!open && wasOpen) {
    setWasOpen(false)
  }
  return (
    <Sheet open={open} onOpenChange={(o) => !o && close()}>
      <SheetContent className="w-full gap-0 p-0 sm:max-w-[440px]">
        {sessionId > 0 ? <WalkInBody key={sessionId} /> : null}
      </SheetContent>
    </Sheet>
  )
}

function WalkInBody() {
  const ui = useUi()
  const model = useFloorModel()
  const navigate = useNavigate()
  const { run, pending } = useAction()
  const [guestMix, setGuestMix] = useState(() => newGuestMix(2))
  const party = guestMixTotal(guestMix)
  const [name, setName] = useState("")
  const [phone, setPhone] = useState("")
  const customerLink = useCustomerLink(name, phone, (guest) => {
    setName(guest.name)
    setPhone(guest.phone)
  })
  const customerId = customerLink.linked?.id
  // null = not touched yet: follow the best-fitting suggestion automatically (2-tap walk-in).
  const [picked, setPicked] = useState<number[] | null>(() => (ui.walkInPrefill.length ? ui.walkInPrefill : null))

  const suggestions = useMemo(() => {
    const zoneOk = new Set(model.catalog?.zones.filter((z) => z.isBookable).map((z) => z.id))
    return model.tables
      .filter((t) => model.states.get(t.id)?.state === "free" && zoneOk.has(t.zoneId))
      .map((t) => ({ t, fit: t.capacity - party }))
      .sort((a, b) =>
        a.t.kind === b.t.kind ? a.fit - b.fit || a.t.code.localeCompare(b.t.code) : a.t.kind === "TABLE" ? -1 : 1,
      )
  }, [model.tables, model.states, model.catalog, party])

  const tables = suggestions.filter((s) => s.t.kind === "TABLE")
  const bar = suggestions.filter((s) => s.t.kind === "BAR_SEAT")
  const chosen = picked ?? (tables[0] ? [tables[0].t.id] : [])
  const capacity = chosen.reduce((s, id) => s + (model.byId.get(id)?.capacity ?? 0), 0)
  const phoneInvalid = !!phone.trim() && !isPlausibleVnPhone(phone)

  const toggle = (id: number) => setPicked(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id])

  // FX-04: 1 mã chống trùng cho lần mở form; đổi mã sau mỗi lần tạo thành công.
  const [idempotencyKey, renewIdempotencyKey] = useIdempotencyKey()
  const seat = async () => {
    const r = await run((o) =>
      api.seatWalkIn({
        tableIds: chosen,
        guestCount: party,
        guestMix,
        contactName: name || undefined,
        phone: phone.trim() || undefined,
        customerId,
        overrideReason: o,
        idempotencyKey,
      }),
    )
    if (r) {
      renewIdempotencyKey()
      ui.closeWalkIn()
      if (chosen[0]) ui.selectTable(chosen[0])
    }
  }

  const pickOnMap = () => {
    ui.closeWalkIn()
    navigate("/floor")
    ui.startPick({
      intent: "walkin",
      targetParty: party,
      title: `Walk-in ${party} khách`,
      hint: "Chạm bàn trống (có thể chọn nhiều bàn để ghép).",
      multi: true,
      confirmLabel: "Mở bàn",
      onConfirm: async (ids) =>
        !!(await run((o) =>
          api.seatWalkIn({
            tableIds: ids,
            guestCount: party,
            guestMix,
            contactName: name || undefined,
            phone: phone.trim() || undefined,
            customerId,
            overrideReason: o,
            idempotencyKey,
          }),
        )),
    })
  }

  const toWaitlist = async () => {
    const r = await run(() =>
      api.addWaitlist({
        kind: "WALK_IN",
        contactName: name.trim() || undefined,
        phone: phone.trim() || undefined,
        customerId,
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
      ui.closeWalkIn()
    }
  }

  return (
    <>
      <SheetHeader className="border-b px-5 pt-5 pb-4">
        <SheetTitle className="text-xl">Nhận khách Walk-in</SheetTitle>
        <SheetDescription>Mở bàn ngay khi có chỗ phù hợp. Không cần tạo booking.</SheetDescription>
      </SheetHeader>
      <div className="grid min-h-0 flex-1 scrollbar-thin content-start gap-5 overflow-y-auto px-5 py-5">
        <section className="grid gap-3">
          <SectionTitle>Số khách</SectionTitle>
          <GuestMixInput value={guestMix} onChange={setGuestMix} max={60} countLayout="stepper-quick" />
          {party === 0 ? <p className="text-sm text-tx-2">{GUESTS_REQUIRED_TEXT}</p> : null}
        </section>
        <section className="grid gap-1.5">
          <Label htmlFor="wi-name" className="text-muted-foreground">
            Tên hoặc đặc điểm nhận dạng (tùy chọn)
          </Label>
          <Input
            id="wi-name"
            className="h-11"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ví dụ: anh Minh, nhóm áo trắng"
          />
        </section>
        <section className="grid gap-1.5">
          <Label htmlFor="wi-phone" className="text-muted-foreground">
            Số điện thoại (không bắt buộc)
          </Label>
          <Input
            id="wi-phone"
            className="h-11"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="09xx xxx xxx"
            aria-invalid={phoneInvalid}
          />
          {phoneInvalid ? <p className="text-sm text-destructive">SĐT phải có 10 số và bắt đầu bằng 0.</p> : null}
          <CustomerSuggestions name={name} phone={phone} link={customerLink} />
        </section>
        <section className="grid gap-2">
          <SectionTitle>Bàn trống phù hợp · {tables.length}</SectionTitle>
          {tables.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Không có bàn{party ? ` đủ ${party} chỗ` : ""} đang trống. Có thể ghép bàn trên sơ đồ hoặc thêm vào danh sách chờ.
            </p>
          ) : null}
          <div className="grid grid-cols-4 gap-2 sm:grid-cols-5">
            {tables.map(({ t }) => (
              <TableChip
                key={t.id}
                label={t.code}
                sub={`${t.capacity} chỗ`}
                active={chosen.includes(t.id)}
                onClick={() => toggle(t.id)}
              />
            ))}
          </div>
        </section>
        {party <= 2 ? (
          <section className="grid gap-2">
            <SectionTitle>Ghế Bar trống · {bar.length}</SectionTitle>
            <div className="grid grid-cols-6 gap-2 sm:grid-cols-7">
              {bar.map(({ t }) => (
                <TableChip
                  key={t.id}
                  label={String(t.seqNo)}
                  active={chosen.includes(t.id)}
                  onClick={() => toggle(t.id)}
                />
              ))}
            </div>
          </section>
        ) : null}
      </div>
      <SheetFooter className="grid gap-2 border-t px-5 py-4">
        {chosen.length ? (
          <p className="text-sm text-muted-foreground">
            {chosen.map((id) => model.label(id)).join(" + ")} · {capacity} chỗ
          </p>
        ) : null}
        <CapacityWarning tableIds={chosen} byId={model.byId} party={party} />
        <GuardedButton
          permission="visit.walkin"
          size="lg"
          disabled={!chosen.length || pending || phoneInvalid || party === 0}
          onClick={seat}
        >
          <UserPlus /> Mở bàn{party ? ` cho ${party} khách` : ""}
        </GuardedButton>
        <div className="grid grid-cols-2 gap-2">
          <GuardedButton
            permission="visit.walkin"
            variant="outline"
            disabled={pending || phoneInvalid || party === 0}
            onClick={pickOnMap}
          >
            <MapPinned /> Chọn trên sơ đồ
          </GuardedButton>
          <GuardedButton
            permission="waitlist.create"
            variant="outline"
            disabled={pending || phoneInvalid || party === 0}
            onClick={toWaitlist}
          >
            <ListPlus /> Vào danh sách chờ
          </GuardedButton>
        </div>
      </SheetFooter>
    </>
  )
}

function TableChip({
  label,
  sub,
  active,
  onClick,
}: {
  label: string
  sub?: string
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "flex h-14 flex-col items-center justify-center rounded-xl border transition-[background-color,border-color,color,transform] duration-150 focus-visible:border-primary focus-visible:ring-[3px] focus-visible:ring-primary/25 focus-visible:outline-none active:scale-[0.97]",
        active
          ? "border-primary bg-primary text-primary-foreground shadow-xs"
          : "border-border bg-surface-1 hover:bg-surface-2",
      )}
    >
      <span className="tnum text-base leading-none font-semibold">{label}</span>
      {sub ? (
        <span className={cn("mt-1 text-[11px]", active ? "text-primary-foreground/80" : "text-muted-foreground")}>
          {sub}
        </span>
      ) : null}
    </button>
  )
}
