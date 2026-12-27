import { ReferrerPicker } from "@/components/referrer-picker"
import {
  iconKeysForSourceChange,
  referrerKindOf,
  starLockedBySource,
  validateReferrerSelection,
} from "@/domain/referrers"
import { formatBookingSource } from "@/domain/enums"
import { formatHonorificName } from "@/domain/booking-identity"
import { GUESTS_REQUIRED_TEXT, guestCountText, guestMixTotal, newGuestMix } from "@/domain/guest-mix"
import { guestMixEnabled } from "@/domain/guest-mix-venue"
import { chosenClassification, suggestedClassification, useCustomerLink } from "@/hooks/use-customer-link"
/**
 * Booking flow (OpenTable/Eat App pattern, adapted):
 * 1 Ngày giờ + số khách -> 2 Khả dụng + vị trí -> 3 Thông tin khách -> 4 Xác nhận.
 * The server re-checks availability on confirm; a 409 sends the user back to
 * step 2 with fresh availability.
 * Guest count (GuestMixInput) and arrival slots (19:00 → 01:00, 30') come from domain/booking-rules
 * through components/booking-pickers, shared with the inline form on Điều phối.
 */
import { zodResolver } from "@hookform/resolvers/zod"
import { ArrowLeft, ArrowRight, Check, Link2 } from "lucide-react"
import { useMemo, useState } from "react"
import { useForm, useWatch } from "react-hook-form"
import { z } from "zod"
import {
  BookingTimePicker,
  IconPicker,
  SessionPicker,
  SourcePicker,
  HonorificPicker,
  honorificSupported,
  iconKeysSupported,
  socialPlatformSupported,
  type SocialPlatform,
} from "@/components/booking-pickers"
import { GuestMixInput } from "@/components/guest-mix-input"
import { MaskedPhone, PendingTag, SectionTitle } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Textarea } from "@/components/ui/textarea"
import {
  bookingCalendarDate,
  bookingInstant,
  isAfterMidnight,
  slotLabel,
  validateBookingTime,
} from "@/domain/booking-rules"
import { type BookingSourceCode } from "@/domain/enums"
import type { SessionNo } from "@/domain/models"
import { sessionChoices } from "@/features/floor/floor-visual-rules"
import { useAction } from "@/hooks/use-action"
import { useAvailability, useBusinessShift, useNow, useVenueSettings } from "@/hooks/use-data"
import { useIdempotencyKey } from "@/hooks/use-idempotency-key"
import { NOTE_PHONE_ERROR, isPlausibleVnPhone, noteHasPhoneNumber } from "@/lib/text"
import { BottleEventReminder } from "@/features/bottle-events/bottle-event-reminder"
import { addDays, businessDateOf, fmtBusinessDate, fmtDayMonth, shiftHour, type BusinessDate } from "@/lib/time"
import { cn } from "@/lib/utils"
import { api } from "@/services"
import { useUi } from "@/state/ui"
import { toast } from "sonner"
import { FloorCanvas } from "../floor/floor-canvas"
import { DateField } from "../floor/floor-toolbar"
import { checkDirectTableCompatibility } from "../floor/quick-form"
import { CustomerSuggestions } from "@/components/customer-suggestions"
import { CapacityWarning } from "../floor/capacity-warning"
import { useFloorModel } from "../floor/use-floor-model"

const STEPS = ["Thời gian", "Vị trí", "Khách", "Xác nhận"] as const

const guestSchema = z
  .object({
    contactName: z.string().trim().max(120, "Tối đa 120 ký tự"),
    phone: z
      .string()
      .trim()
      .refine((v) => v === "" || isPlausibleVnPhone(v), "Số điện thoại 10 số, bắt đầu bằng 0"),
    sourceCode: z.string().min(1, "Chọn nguồn đặt"),
    socialPlatform: z.string().optional(),
    /** null = Lễ tân chưa chọn, máy chủ tự điền theo khách vừa gắn. */
    classification: z.enum(["RETURNING", "NEW", "UNCLASSIFIED"]).nullable(),
    isBirthday: z.boolean(),
    iconKeys: z.array(z.string()).optional(),
    referrerIds: z.array(z.number()).optional(),
    honorific: z.enum(["MR", "MS"]).nullable().optional(),
    note: z
      .string()
      .max(500, "Tối đa 500 ký tự")
      .refine((v) => !noteHasPhoneNumber(v), NOTE_PHONE_ERROR),
  })
  .refine((v) => v.contactName !== "" || !guestMixEnabled, { message: "Cần nhập tên khách", path: ["contactName"] })
  .refine((v) => guestMixEnabled || v.contactName !== "" || v.phone !== "", {
    message: "Cần ít nhất tên hoặc số điện thoại",
    path: ["contactName"],
  })
  .refine((v) => !socialPlatformSupported || v.sourceCode !== "SOCIAL" || !!v.socialPlatform, {
    message: "Vui lòng chọn nền tảng mạng xã hội.",
    path: ["socialPlatform"],
  })
  // 20/12/2026: nguồn Cổ đông bắt buộc chọn ít nhất một cổ đông.
  .superRefine((v, ctx) => {
    const message = validateReferrerSelection(v.sourceCode as BookingSourceCode, v.referrerIds ?? [])
    if (message) ctx.addIssue({ code: "custom", message, path: ["referrerIds"] })
  })

type GuestForm = z.infer<typeof guestSchema>

export function BookingSheet() {
  const open = useUi((s) => s.bookingOpen)
  const close = useUi((s) => s.closeBooking)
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
      <SheetContent className="w-full gap-0 p-0 sm:max-w-[560px]">
        {sessionId > 0 ? <BookingBody key={sessionId} /> : null}
      </SheetContent>
    </Sheet>
  )
}

function BookingBody() {
  const ui = useUi()
  const model = useFloorModel()
  const now = useNow(30_000)
  // TU-38: mốc cắt ca lấy từ cấu hình địa điểm, không mặc định 05:00.
  const shiftCutoff = shiftHour(useBusinessShift().cutoffLocal)
  const quickTimes = useVenueSettings().data?.quickTimes ?? []
  const today = businessDateOf(now, shiftCutoff)
  const { run, pending } = useAction()

  const prefill = ui.bookingPrefill
  const [step, setStep] = useState(0)
  const [date, setDate] = useState<BusinessDate>(prefill.date ?? today)
  // Preserve the caller's value while venue settings load; validation can update without mutating the draft.
  const [time, setTime] = useState(() => prefill.time ?? ui.availTime)
  const [guestMix, setGuestMix] = useState(() =>
    newGuestMix(prefill.party ?? (prefill.tableIds?.length ? Math.min(8, prefill.tableIds.length * 4) : 2)),
  )
  const party = guestMixTotal(guestMix)
  const [tables, setTables] = useState<number[]>(prefill.tableIds ?? [])
  const [later, setLater] = useState(false)
  // Phiên 1/2/3 (chốt 05/12/2026): availability trả lời theo phiên, nên phiên phải nằm ngay
  // cạnh ngày/giờ/số khách — chọn phiên là đổi luôn sơ đồ khả dụng ở bước chọn bàn.
  const [sessionNo, setSessionNo] = useState<SessionNo>(prefill.sessionNo ?? 1)

  const form = useForm<GuestForm>({
    resolver: zodResolver(guestSchema),
    defaultValues: {
      contactName: "",
      phone: "",
      sourceCode: "HOTLINE",
      socialPlatform: "",
      classification: null,
      isBirthday: false,
      iconKeys: [],
      referrerIds: [],
      honorific: null,
      note: "",
    },
    mode: "onTouched",
  })

  // Re-derived every render: changing the date re-checks the slot without silently replacing it.
  const timeError = validateBookingTime(date, time, now, undefined, quickTimes)
  const at = useMemo(() => bookingInstant(date, time), [date, time])
  const nextDayNote = isAfterMidnight(time) ? ` (sáng ${fmtDayMonth(bookingCalendarDate(date, time))})` : ""
  const availability = useAvailability(step >= 1 ? at : null, party, sessionNo)
  const sessionOptions = sessionChoices(tables.map((id) => model.states.get(id)?.sessions))
  const availMap = useMemo(
    () => new Map((availability.data?.tables ?? []).map((t) => [t.tableId, t])),
    [availability.data],
  )
  const capacity = tables.reduce((s, id) => s + (model.byId.get(id)?.capacity ?? 0), 0)
  const blockedSelected = tables.filter((id) => {
    const s = availMap.get(id)?.status
    return s && s !== "available" && s !== "too_small"
  })
  const compatError = checkDirectTableCompatibility(tables, model.byId)

  const selectedFirst = tables.length > 0 ? model.byId.get(tables[0]) : null
  const suggestions = useMemo(
    () =>
      (availability.data?.tables ?? [])
        .filter((t) => t.status === "available")
        .map((t) => model.byId.get(t.tableId)!)
        .filter(
          (t) =>
            t &&
            t.kind === "TABLE" &&
            (!selectedFirst || t.kind === selectedFirst.kind),
        )
        .sort((a, b) => a.capacity - b.capacity || a.code.localeCompare(b.code))
        .slice(0, 10),
    [availability.data, model.byId, selectedFirst],
  )

  const toggle = (id: number) => {
    const s = availMap.get(id)?.status
    if (s && s !== "available" && s !== "too_small") return
    if (!tables.includes(id) && tables.length > 0) {
      const first = model.byId.get(tables[0])
      const target = model.byId.get(id)
      if (first && target) {
        if (target.kind !== first.kind) {
          toast.info("Không thể ghép bàn thường với ghế Bar")
          return
        }
      }
    }
    setLater(false)
    setTables((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]))
  }

  const sheetPickable = useMemo(() => {
    if (tables.length === 0) {
      const set = new Set<number>()
      for (const t of model.tables) {
        const s = availMap.get(t.id)?.status
        if (s === "available" || s === "too_small") {
          set.add(t.id)
        }
      }
      return set
    }
    const first = model.byId.get(tables[0])
    if (!first) return null
    const set = new Set<number>()
    for (const t of model.tables) {
      if (t.kind === first.kind) {
        const s = availMap.get(t.id)?.status
        if (s === "available" || s === "too_small" || tables.includes(t.id)) {
          set.add(t.id)
        }
      }
    }
    return set
  }, [tables, model.byId, model.tables, availMap])

  const canNext = [
    !timeError && party > 0,
    later || (tables.length > 0 && blockedSelected.length === 0 && !compatError),
    true,
    true,
  ]

  const next = async () => {
    if (step === 2) {
      const ok = await form.trigger()
      if (!ok) return
    }
    setStep((s) => Math.min(3, s + 1))
  }

  // FX-04: 1 mã chống trùng cho lần mở form; đổi mã sau mỗi lần tạo thành công.
  const [idempotencyKey, renewIdempotencyKey] = useIdempotencyKey()
  const submit = async () => {
    if (!later && compatError) {
      toast.error(compatError)
      return
    }
    const v = form.getValues()
    const r = await run((o) =>
      api.createReservation({
        contactName: v.contactName || undefined,
        phone: v.phone || undefined,
        customerId: customerLink.linked?.id,
        partySize: party,
        guestMix,
        expectedAt: at,
        sourceCode: v.sourceCode as BookingSourceCode,
        socialPlatform:
          socialPlatformSupported && v.sourceCode === "SOCIAL" && v.socialPlatform ? v.socialPlatform : undefined,
        ...chosenClassification(v.classification),
        isBirthday: v.isBirthday,
        iconKeys: iconKeysSupported && v.iconKeys?.length ? v.iconKeys : undefined,
        honorific: honorificSupported && v.honorific ? v.honorific : undefined,
        ...(referrerKindOf(v.sourceCode as BookingSourceCode) ? { referrerIds: v.referrerIds ?? [] } : {}),
        note: v.note || undefined,
        tableIds: later ? [] : tables,
        sessionNo: later ? 1 : sessionNo,
        overrideReason: o,
        idempotencyKey,
      }),
    )
    if (r) {
      renewIdempotencyKey()
      ui.closeBooking()
    } else setStep((s) => (s === 3 ? 1 : s))
  }

  const v = useWatch({ control: form.control }) as GuestForm
  const customerLink = useCustomerLink(v.contactName, v.phone, (guest) => {
    const options = { shouldDirty: true, shouldValidate: true }
    form.setValue("contactName", guest.name, options)
    form.setValue("phone", guest.phone, options)
  })
  const classification = v.classification ?? suggestedClassification(customerLink.linked)

  return (
    <>
      <SheetHeader className="border-b border-border-subtle px-5 pt-5 pb-4">
        <SheetTitle className="text-[20px] font-semibold tracking-[-0.015em]">Đặt bàn mới</SheetTitle>
        <SheetDescription>
          {guestMixEnabled
            ? "Cần tên khách, số khách và quốc tịch."
            : "Đặt trước cần ít nhất tên hoặc số điện thoại."}{" "}
          Máy chủ sẽ kiểm tra lại bàn khi xác nhận.
        </SheetDescription>
        <ol className="mt-3 grid grid-cols-4 gap-1.5" aria-label="Các bước">
          {STEPS.map((s, i) => (
            <li key={s}>
              <button
                type="button"
                disabled={i > step}
                onClick={() => setStep(i)}
                aria-current={i === step ? "step" : undefined}
                className={cn(
                  "flex w-full flex-col items-start gap-1.5 rounded-md pt-1.5 text-left text-xs font-medium transition-colors disabled:cursor-default",
                  i === step ? "font-semibold text-primary-ink" : i < step ? "text-foreground" : "text-subtle",
                )}
              >
                <span
                  className={cn(
                    "h-1.5 w-full rounded-full transition-colors",
                    i <= step ? "bg-primary" : "bg-surface-3",
                  )}
                />
                <span>
                  <span className="tnum">{i + 1}</span> {s}
                </span>
              </button>
            </li>
          ))}
        </ol>
      </SheetHeader>

      <div className="min-h-0 flex-1 scrollbar-thin overflow-y-auto px-5 py-5">
        {step === 0 ? (
          <div className="grid gap-6">
            <BottleEventReminder date={date} />
            <section className="grid gap-2">
              <SectionTitle>Ngày</SectionTitle>
              <div className="flex flex-wrap gap-2">
                {[0, 1, 2].map((d) => {
                  const bd = addDays(today, d)
                  return (
                    <Button key={d} variant={date === bd ? "default" : "outline"} onClick={() => setDate(bd)}>
                      {d === 0 ? "Tối nay" : d === 1 ? "Ngày mai" : fmtBusinessDate(bd, "short")}
                    </Button>
                  )
                })}
                <DateField
                  value={date}
                  minDate={today}
                  onChange={setDate}
                  label={[0, 1, 2].some((d) => addDays(today, d) === date) ? "Ngày khác" : undefined}
                />
              </div>
            </section>
            <section className="grid gap-2">
              <SectionTitle>Số khách</SectionTitle>
              <GuestMixInput value={guestMix} onChange={setGuestMix} />
              {party === 0 ? <p className="text-sm text-tx-2">{GUESTS_REQUIRED_TEXT}</p> : null}
            </section>
            <section className="grid gap-2">
              <SectionTitle>Giờ đến</SectionTitle>
              <BookingTimePicker
                date={date}
                value={time}
                now={now}
                quickTimes={quickTimes}
                onChange={setTime}
                error={timeError}
              />
            </section>
          </div>
        ) : null}

        {step === 1 ? (
          <div className="grid gap-4">
            <p className="text-sm text-muted-foreground">
              Khả dụng lúc{" "}
              <b className="text-foreground">
                {slotLabel(time)}
                {nextDayNote}
              </b>
              , {fmtBusinessDate(date)} cho <b className="text-foreground">{party} khách</b>. Chính sách giữ bàn:{" "}
              {availability.data?.policy ?? "..."} <PendingTag />
            </p>
            <SessionPicker value={sessionNo} onChange={setSessionNo} choices={sessionOptions} />
            <div className="h-[340px] overflow-hidden rounded-xl border border-border bg-surface-1 shadow-xs">
              {model.catalog ? (
                <FloorCanvas
                  tables={model.tables}
                  zones={model.catalog.zones}
                  mode="availability"
                  availability={availMap}
                  selectedIds={tables}
                  pickable={sheetPickable}
                  now={now}
                  onTableClick={toggle}
                  ariaLabel="Sơ đồ khả dụng để chọn vị trí"
                />
              ) : null}
            </div>
            <section className="grid gap-2">
              <SectionTitle>Gợi ý vừa {party} khách</SectionTitle>
              <div className="flex flex-wrap gap-1.5">
                {suggestions.map((t) => (
                  <Button
                    key={t.id}
                    size="sm"
                    variant={tables.includes(t.id) ? "default" : "outline"}
                    className="tnum"
                    onClick={() => toggle(t.id)}
                  >
                    {t.code} <span className="text-xs opacity-80">{t.capacity}</span>
                  </Button>
                ))}
                {(model.catalog?.combinations ?? []).map((c) => {
                  const a = availability.data?.combinations.find((x) => x.combinationId === c.id)
                  if (!a?.available) return null
                  return (
                    <Button
                      key={c.id}
                      size="sm"
                      variant="outline"
                      className="tnum"
                      onClick={() => {
                        setLater(false)
                        setTables(c.memberIds)
                      }}
                    >
                      <Link2 /> {c.code} <span className="text-xs opacity-80">{c.capacity}</span>
                    </Button>
                  )
                })}
                {suggestions.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Không có bàn đơn đủ chỗ. Ghép bàn, hoặc nhận trước xếp sau.
                  </p>
                ) : null}
              </div>
            </section>
            <div className="grid gap-2 rounded-xl border border-border bg-surface-1 p-3.5 shadow-xs">
              <p className="text-sm">
                {later ? (
                  "Nhận trước, xếp bàn sau (lễ tân phân bàn đầu ca)."
                ) : tables.length ? (
                  <>
                    <span className="font-semibold">{tables.map((id) => model.label(id)).join(" + ")}</span> ·{" "}
                    {capacity} chỗ
                  </>
                ) : (
                  "Chưa chọn vị trí."
                )}
              </p>
              <CapacityWarning tableIds={tables} byId={model.byId} party={party} />
              {blockedSelected.length ? (
                <p className="text-sm text-destructive">
                  {blockedSelected.map((id) => model.label(id)).join(", ")} không còn khả dụng, bỏ chọn để tiếp tục.
                </p>
              ) : null}
              {compatError ? (
                <p className="text-sm text-destructive" role="alert">
                  {compatError}
                </p>
              ) : null}
              <Button
                variant={later ? "default" : "outline"}
                size="sm"
                className="justify-self-start"
                onClick={() => {
                  setLater((l) => !l)
                  setTables([])
                }}
              >
                Nhận trước, xếp bàn sau
              </Button>
            </div>
          </div>
        ) : null}

        {step === 2 ? (
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault()
              void next()
            }}
          >
            <Field id="bk-name" label="Tên khách" error={form.formState.errors.contactName?.message}>
              <div className="flex items-center gap-1.5">
                <Input
                  id="bk-name"
                  className="h-11 min-w-0 flex-1"
                  autoComplete="off"
                  {...form.register("contactName")}
                  placeholder="Ví dụ: Nguyễn Minh Anh"
                />
                <HonorificPicker
                  value={v.honorific}
                  onChange={(val) => form.setValue("honorific", val, { shouldDirty: true })}
                />
              </div>
            </Field>
            <Field
              id="bk-phone"
              label="Số điện thoại"
              error={form.formState.errors.phone?.message}
              hint="Lưu mã hóa. Sau khi lưu, lễ tân chỉ thấy 3 số cuối."
            >
              <Input
                id="bk-phone"
                className="h-11"
                inputMode="tel"
                autoComplete="off"
                maxLength={20}
                {...form.register("phone")}
                placeholder="09xx xxx xxx"
              />
              <CustomerSuggestions name={v.contactName} phone={v.phone} link={customerLink} />
            </Field>
            <Field id="bk-classification" label="Khách đã từng / chưa từng đặt bàn">
              <div role="radiogroup" aria-label="Khách đã từng / chưa từng đặt bàn" className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant={classification === "RETURNING" ? "default" : "outline"}
                  className="h-11 justify-center text-sm font-medium"
                  onClick={() =>
                    form.setValue("classification", classification === "RETURNING" ? "UNCLASSIFIED" : "RETURNING")
                  }
                >
                  Đã từng đặt bàn
                </Button>
                <Button
                  type="button"
                  variant={classification === "NEW" ? "default" : "outline"}
                  className="h-11 justify-center text-sm font-medium"
                  onClick={() => form.setValue("classification", classification === "NEW" ? "UNCLASSIFIED" : "NEW")}
                >
                  Chưa từng đặt bàn
                </Button>
              </div>
            </Field>
            <Field
              id="bk-source"
              label="Nguồn"
              error={form.formState.errors.sourceCode?.message || form.formState.errors.socialPlatform?.message}
            >
              <SourcePicker
                source={v.sourceCode as BookingSourceCode}
                onSourceChange={(s) => {
                  form.setValue(
                    "iconKeys",
                    iconKeysForSourceChange(v.sourceCode as BookingSourceCode, s, v.iconKeys ?? []),
                  )
                  form.setValue("referrerIds", [])
                  form.setValue("sourceCode", s, { shouldValidate: true })
                  form.setValue("socialPlatform", "", { shouldValidate: true })
                }}
                platform={(v.socialPlatform as SocialPlatform) || ""}
                onPlatformChange={(p) => form.setValue("socialPlatform", p, { shouldValidate: true })}
                error={form.formState.errors.socialPlatform?.message}
              />
              <ReferrerPicker
                className="mt-2"
                source={v.sourceCode as BookingSourceCode}
                value={v.referrerIds ?? []}
                onChange={(ids) => form.setValue("referrerIds", ids, { shouldValidate: true })}
                error={form.formState.errors.referrerIds?.message}
              />
            </Field>
            <Field id="bk-icons" label="Icon">
              <IconPicker
                isBirthday={v.isBirthday}
                onBirthdayChange={(b) => form.setValue("isBirthday", b)}
                iconKeys={v.iconKeys ?? []}
                onIconKeysChange={(keys) => form.setValue("iconKeys", keys)}
                starLocked={starLockedBySource(v.sourceCode as BookingSourceCode)}
              />
            </Field>
            <Field
              id="bk-note"
              label="Ghi chú"
              error={form.formState.errors.note?.message}
              hint="Không ghi số điện thoại vào ghi chú."
            >
              <Textarea
                id="bk-note"
                rows={3}
                {...form.register("note")}
                placeholder="Ví dụ: sinh nhật, cần ghế em bé"
              />
            </Field>
          </form>
        ) : null}

        {step === 3 ? (
          <div className="grid gap-4">
            <dl className="grid gap-3 rounded-xl border bg-surface-1 p-4 text-sm">
              <Summary
                k="Thời gian"
                v={
                  <span className="tnum">
                    {slotLabel(time)}
                    {nextDayNote} · ngày kinh doanh {fmtBusinessDate(date)}
                  </span>
                }
              />
              <Summary k="Số khách" v={guestCountText({ partySize: party, guestMix })} />
              <Summary
                k="Vị trí"
                v={
                  later || !tables.length ? (
                    "Nhận trước, xếp bàn sau"
                  ) : (
                    <span className="tnum">{tables.map((id) => model.label(id)).join(" + ")}</span>
                  )
                }
              />
              <Summary k="Khách" v={formatHonorificName(v.contactName || "(không tên)", v.honorific)} />
              <Summary
                k="SĐT"
                v={
                  v.phone || customerLink.linked?.phoneLast3 ? (
                    <MaskedPhone last3={v.phone.replace(/\D/g, "").slice(-3) || customerLink.linked!.phoneLast3} />
                  ) : (
                    "Không có"
                  )
                }
              />
              <Summary k="Nguồn" v={formatBookingSource(v.sourceCode as BookingSourceCode, v.socialPlatform)} />
              <Summary
                k="Loại khách"
                v={
                  classification === "RETURNING"
                    ? "Đã từng đặt bàn"
                    : classification === "NEW"
                      ? "Chưa từng đặt bàn"
                      : "Chưa phân loại"
                }
              />
              {v.note ? <Summary k="Ghi chú" v={v.note} /> : null}
            </dl>
            <CapacityWarning tableIds={later ? [] : tables} byId={model.byId} party={party} />
            <p className="text-xs text-muted-foreground">
              Bản mô phỏng: xác nhận chỉ lưu trên máy này. Khi nối API thật, máy chủ kiểm tra lại khả dụng trong một
              transaction.
            </p>
          </div>
        ) : null}
      </div>

      <div className="flex items-center gap-2 border-t px-5 py-4">
        {step > 0 ? (
          <Button variant="ghost" onClick={() => setStep((s) => s - 1)}>
            <ArrowLeft /> Quay lại
          </Button>
        ) : null}
        <div className="ml-auto" />
        {step < 3 ? (
          <Button size="lg" disabled={!canNext[step]} onClick={next}>
            Tiếp <ArrowRight />
          </Button>
        ) : (
          <Button size="lg" disabled={pending} onClick={submit}>
            <Check /> Xác nhận đặt bàn
          </Button>
        )}
      </div>
    </>
  )
}

function Field({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string
  label: string
  error?: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-subtle">{hint}</p>
      ) : null}
    </div>
  )
}

function Summary({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_1fr] gap-2">
      <dt className="text-muted-foreground">{k}</dt>
      <dd>{v}</dd>
    </div>
  )
}
