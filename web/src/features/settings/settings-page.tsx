import { Check, Lock, Minus } from "lucide-react"
import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { AutoCountSwitches } from "@/components/auto-count-switches"
import { SocialSwitch } from "@/components/social-switch"
import { StaffListSettings } from "@/components/referrer-picker"
import { GroupSymbolIcon, GuardedButton, PendingTag, SectionTitle } from "@/components/common"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { PERMISSION_GROUPS, PERMISSION_LABEL, PERMISSION_MATRIX } from "@/domain/access"
import {
  BOOKING_FIRST_SLOT,
  BOOKING_LAST_SLOT,
  isShiftBoundary,
  normalizeShiftBoundary,
  shiftServesBookingWindow,
} from "@/domain/booking-rules"
import { AccountsSection } from "./accounts-section"
import { ROLE_LABEL, type RoleCode } from "@/domain/enums"
import type { VenueConfig, VenueSettingsView } from "@/domain/models"
import { DDL_TABLES } from "@/domain/schema"
import { GROUP_SYMBOLS, GROUP_SYMBOL_COUNT_MAX, GROUP_SYMBOL_DRAWN_COUNT } from "@/domain/symbols"
import { reportError, useAction } from "@/hooks/use-action"
import { qk, useCatalog, useVenueSettings } from "@/hooks/use-data"
import { cn } from "@/lib/utils"
import { api, REST_ENDPOINTS } from "@/services"
import { useCan, useSession } from "@/state/session"

const ROLES: RoleCode[] = ["OWNER", "ADMIN", "RECEPTIONIST", "CUSTOMER_CARE", "CASHIER", "WAITER"]

export default function SettingsPage() {
  const canConfigure = useCan("venue.configure")
  const canToggleCounts = useCan("guest_count.auto.configure")
  const canToggleSocial = useCan("venue.social.configure")
  return (
    <div className="h-full scrollbar-thin overflow-y-auto">
      <div className="mx-auto grid max-w-5xl grid-cols-[minmax(0,1fr)] gap-5 p-4 md:p-6">
        {!canConfigure ? (
          <p className="flex items-center gap-2 rounded-xl border border-dashed px-4 py-3 text-sm text-muted-foreground">
            <Lock className="size-4" /> Chế độ chỉ xem. Chỉ Chủ quán / Admin thay đổi được cấu hình (quyền
            venue.configure).
          </p>
        ) : null}
        <Tabs defaultValue="venue" className="min-w-0 gap-5">
          <TabsList className="no-scrollbar w-full touch-pan-x justify-start overflow-x-auto overscroll-x-contain sm:w-fit">
            <TabsTrigger value="venue" className="px-3 sm:px-4">
              Vận hành
            </TabsTrigger>
            <TabsTrigger value="floor" className="px-3 sm:px-4">
              Khu & bàn
            </TabsTrigger>
            <TabsTrigger value="access" className="px-3 sm:px-4">
              Phân quyền
            </TabsTrigger>
            <TabsTrigger value="integration" className="px-3 sm:px-4">
              Tích hợp
            </TabsTrigger>
          </TabsList>
          <TabsContent value="venue">
            <DynamicVenueSettings readOnly={!canConfigure} />
            <section className="mb-6 grid gap-2" aria-label="Tự động đếm và danh sách nhân sự">
              <p className="text-sm text-muted-foreground">
                Tắt số nào thì Lễ tân tự điền số đó trong cửa sổ Đếm khách.
              </p>
              <AutoCountSwitches canEdit={canToggleCounts} />
              <SocialSwitch canEdit={canToggleSocial} />
              <StaffListSettings />
            </section>
            {api.mode === "mock" ? <VenueSettings readOnly={!canConfigure} /> : null}
          </TabsContent>
          <TabsContent value="floor">
            <FloorSettings readOnly={!canConfigure} />
          </TabsContent>
          <TabsContent value="access">
            <AccessSettings />
          </TabsContent>
          <TabsContent value="integration">
            <IntegrationSettings />
          </TabsContent>
        </Tabs>
      </div>
    </div>
  )
}

/** Exported for the TU-38 shift-row render test; the page renders it inline. */
export function DynamicVenueSettings({ readOnly }: { readOnly: boolean }) {
  const settings = useVenueSettings()
  const value = settings.data
  if (!value) return null
  // Công tắc tự đếm lưu riêng, nên gạt nó không được làm mất ô đang gõ dở.
  return (
    <DynamicVenueSettingsForm
      key={JSON.stringify({ ...value, autoCounts: undefined })}
      value={value}
      readOnly={readOnly}
    />
  )
}

function DynamicVenueSettingsForm({ value, readOnly }: { value: VenueSettingsView; readOnly: boolean }) {
  const queryClient = useQueryClient()
  const [quickTimes, setQuickTimes] = useState(value.quickTimes.join(", "))
  const [upcomingMinutes, setUpcomingMinutes] = useState(value.upcomingMinutes)
  const [noShowMinutes, setNoShowMinutes] = useState(value.noShowMinutes)
  // TU-38: the operating shift, edited as "HH:mm" and sent as the pair the API expects.
  const [startLocal, setStartLocal] = useState(value.businessDayStartLocal.slice(0, 5))
  const [cutoffLocal, setCutoffLocal] = useState(value.businessDayCutoffLocal.slice(0, 5))
  const [pending, setPending] = useState(false)
  const parsedQuickTimes = quickTimes
    .split(/[\s,]+/)
    .map((time) => time.trim())
    .filter(Boolean)
  const shiftDirty =
    startLocal !== value.businessDayStartLocal.slice(0, 5) || cutoffLocal !== value.businessDayCutoffLocal.slice(0, 5)
  const dirty =
    quickTimes !== value.quickTimes.join(", ") ||
    upcomingMinutes !== value.upcomingMinutes ||
    noShowMinutes !== value.noShowMinutes ||
    shiftDirty
  // Checked here so the reason is on screen beside the field, not only in a toast after a
  // round trip. The API validates the same thing: this does not replace it.
  const shiftError =
    !isShiftBoundary(startLocal) || !isShiftBoundary(cutoffLocal)
      ? "Giờ phải có dạng HH:mm."
      : !shiftServesBookingWindow(startLocal, cutoffLocal)
        ? `Ca vận hành phải bao trọn cửa sổ nhận booking ${BOOKING_FIRST_SLOT}–${BOOKING_LAST_SLOT}.`
        : null

  const save = async () => {
    if (pending || shiftError) return
    setPending(true)
    try {
      await api.updateVenueSettings({
        quickTimes: parsedQuickTimes,
        upcomingMinutes,
        noShowMinutes,
        // Sent only when it moved: an unchanged shift is the server's to keep, and a save
        // that always sends it would trip the open-visits guard for no reason.
        ...(shiftDirty
          ? {
              businessDayStartLocal: normalizeShiftBoundary(startLocal),
              businessDayCutoffLocal: normalizeShiftBoundary(cutoffLocal),
            }
          : {}),
      })
      await queryClient.invalidateQueries({ queryKey: qk.settings })
      await queryClient.invalidateQueries({ queryKey: qk.catalog })
      await queryClient.invalidateQueries({ queryKey: ["floor"] })
      await queryClient.invalidateQueries({ queryKey: ["guest-count"] })
      await queryClient.invalidateQueries({ queryKey: ["booking-export"] })
      toast.success("Đã cập nhật cấu hình động của quán.")
    } catch (error) {
      reportError(error)
    } finally {
      setPending(false)
    }
  }

  return (
    <section
      className="mb-6 rounded-xl border border-border bg-surface-1 px-4 shadow-xs md:px-5"
      aria-label="Cấu hình động theo quán"
    >
      <Row
        label="Ca vận hành"
        hint={`Ngày kinh doanh bắt đầu lúc mở ca và kết thúc ở mốc cắt hôm sau. business_date = DATE(giờ địa phương - ${cutoffLocal}). Chỉ đổi được khi quán không còn lượt khách nào đang ngồi.`}
      >
        <div className="grid gap-1">
          <span className="flex items-center gap-2">
            <Input
              aria-label="Giờ mở ca"
              value={startLocal}
              disabled={readOnly || pending}
              onChange={(event) => setStartLocal(event.target.value.trim())}
              className="tnum h-11 w-24"
              placeholder="17:00"
            />
            <span aria-hidden="true" className="text-muted-foreground">
              →
            </span>
            <Input
              aria-label="Mốc cắt ca"
              value={cutoffLocal}
              disabled={readOnly || pending}
              onChange={(event) => setCutoffLocal(event.target.value.trim())}
              className="tnum h-11 w-24"
              placeholder="05:00"
            />
          </span>
          {shiftError ? (
            <span role="alert" className="text-xs text-destructive" data-testid="settings-shift-error">
              {shiftError}
            </span>
          ) : null}
        </div>
      </Row>
      <Row
        label="Giờ nhanh đặt bàn"
        hint="Nhập 1–24 giờ HH:mm, cách nhau bằng dấu phẩy. Biểu mẫu đặt bàn dùng mốc 5 phút. Giờ nhanh lệch mốc được giữ trong cấu hình."
      >
        <Input
          aria-label="Giờ nhanh đặt bàn"
          value={quickTimes}
          disabled={readOnly || pending}
          onChange={(event) => setQuickTimes(event.target.value)}
          className="h-11 w-full min-w-0 sm:w-96"
          placeholder="21:00, 21:30, 22:00, 22:30"
        />
      </Row>
      <Row label="Cửa sổ sắp đến" hint="Ảnh hưởng trạng thái UPCOMING và quyền Gọi khách.">
        <NumberField
          id="dynamic-upcoming"
          label="Cửa sổ sắp đến"
          value={upcomingMinutes}
          onChange={setUpcomingMinutes}
          unit="phút"
          disabled={readOnly || pending}
          min={1}
          max={240}
        />
      </Row>
      <Row label="Cảnh báo không tới" hint="Chỉ đổi cảnh báo. Không tự hủy booking hoặc nhả bàn.">
        <NumberField
          id="dynamic-noshow"
          label="Cảnh báo không tới"
          value={noShowMinutes}
          onChange={setNoShowMinutes}
          unit="phút"
          disabled={readOnly || pending}
          min={0}
          max={65535}
        />
      </Row>
      <div className="flex justify-end gap-2 py-4">
        <GuardedButton
          permission="venue.configure"
          disabled={!dirty || pending || parsedQuickTimes.length === 0 || shiftError !== null}
          onClick={() => void save()}
        >
          {pending ? "Đang lưu…" : "Lưu cấu hình"}
        </GuardedButton>
      </div>
    </section>
  )
}

function Row({
  label,
  hint,
  pending,
  children,
}: {
  label: string
  hint?: string
  pending?: boolean
  children: React.ReactNode
}) {
  return (
    <div className="grid gap-3 border-b py-4 last:border-b-0 sm:grid-cols-[1fr_auto] sm:items-center">
      <div>
        <p className="flex flex-wrap items-center gap-2 font-medium">
          {label}
          {pending ? <PendingTag /> : null}
        </p>
        {hint ? <p className="mt-0.5 text-sm text-muted-foreground">{hint}</p> : null}
      </div>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  )
}

function NumberField({
  id,
  value,
  onChange,
  unit,
  disabled,
  min,
  max,
  label,
}: {
  id: string
  value: number
  onChange: (v: number) => void
  unit: string
  disabled: boolean
  min: number
  max: number
  label: string
}) {
  return (
    <span className="flex items-center gap-2">
      <Input
        id={id}
        aria-label={`${label} (${unit})`}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        className="h-11 w-24 text-right"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <span className="min-w-10 text-sm whitespace-nowrap text-muted-foreground">{unit}</span>
    </span>
  )
}

function VenueSettings({ readOnly }: { readOnly: boolean }) {
  const catalog = useCatalog()
  const v = catalog.data?.venue
  if (!v) return null
  return <VenueForm key={v.version} v={v} readOnly={readOnly} />
}

const formFrom = (v: VenueConfig) => ({
  upcoming: v.upcomingWarningMinutes,
  late: v.lateWarningMinutes,
  noShow: v.noShowWarningMinutes,
  hold: v.waitlistHoldDefaultMinutes,
  lease: v.waitlistClaimLeaseSeconds,
  policy: v.reservationHoldPolicy,
  window: v.reservationWindowMinutes ?? 180,
  symbols: v.groupSymbolCount,
})

function VenueForm({ v, readOnly }: { v: VenueConfig; readOnly: boolean }) {
  const { run, pending } = useAction()
  const [form, setForm] = useState(() => formFrom(v))
  const set = <K extends keyof typeof form>(k: K, val: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: val }))
  const dirty =
    form.upcoming !== v.upcomingWarningMinutes ||
    form.late !== v.lateWarningMinutes ||
    form.noShow !== v.noShowWarningMinutes ||
    form.hold !== v.waitlistHoldDefaultMinutes ||
    form.lease !== v.waitlistClaimLeaseSeconds ||
    form.policy !== v.reservationHoldPolicy ||
    (form.policy === "WINDOWED" && form.window !== v.reservationWindowMinutes) ||
    form.symbols !== v.groupSymbolCount
  return (
    <div className="grid gap-6">
      <section className="rounded-xl border border-border bg-surface-1 px-4 shadow-xs md:px-5">
        <Row
          label="Ngày kinh doanh"
          hint={`business_date = DATE(giờ địa phương - ${v.businessDayCutoffLocal.slice(0, 5)}). Mọi giờ trước mốc cắt thuộc ca của đêm hôm trước.`}
        >
          <span className="text-sm">
            {v.businessDayStartLocal.slice(0, 5)} → {v.businessDayCutoffLocal.slice(0, 5)} · {v.timezone}
          </span>
        </Row>
        <Row label="Cửa sổ sắp đến" hint="Bắt đầu hiển thị Sắp đến trước giờ hẹn; mặc định 10 phút.">
          <NumberField
            id="upcoming"
            label="Cửa sổ sắp đến"
            value={form.upcoming}
            onChange={(x) => set("upcoming", x)}
            unit="phút"
            disabled={readOnly}
            min={1}
            max={240}
          />
        </Row>
        <Row label="Cảnh báo đến muộn" hint="Chỉ hiển thị cảnh báo, không đổi trạng thái booking.">
          <NumberField
            id="late"
            label="Cảnh báo đến muộn"
            value={form.late}
            onChange={(x) => set("late", x)}
            unit="phút"
            disabled={readOnly}
            min={1}
            max={120}
          />
        </Row>
        <Row
          label="Cảnh báo không tới"
          hint="Không tự hủy booking, không tự nhả bàn. Nút Xác nhận không tới chỉ bật sau mốc này."
          pending
        >
          <NumberField
            id="noshow"
            label="Cảnh báo không tới"
            value={form.noShow}
            onChange={(x) => set("noShow", x)}
            unit="phút"
            disabled={readOnly}
            min={2}
            max={240}
          />
        </Row>
        <Row label="Giữ bàn cho khách chờ" hint="Tính từ lúc khách xác nhận nhận bàn. Quá hạn chỉ cảnh báo.">
          <NumberField
            id="hold"
            label="Giữ bàn cho khách chờ"
            value={form.hold}
            onChange={(x) => set("hold", x)}
            unit="phút"
            disabled={readOnly}
            min={1}
            max={240}
          />
        </Row>
        <Row label="Phiên liên hệ danh sách chờ" hint="Thời gian một nhân viên giữ quyền liên hệ một mục chờ." pending>
          <NumberField
            id="lease"
            label="Phiên liên hệ danh sách chờ"
            value={form.lease}
            onChange={(x) => set("lease", x)}
            unit="giây"
            disabled={readOnly}
            min={30}
            max={3600}
          />
        </Row>
        <Row
          label="Chính sách giữ bàn cho booking"
          hint="SEQUENTIAL: mỗi bàn tối đa một claim mở trong ngày. WINDOWED: giữ theo khung giờ. Quán không giới hạn thời gian ngồi."
          pending
        >
          <ToggleGroup
            type="single"
            variant="outline"
            value={form.policy}
            disabled={readOnly}
            onValueChange={(x) => x && set("policy", x as "SEQUENTIAL" | "WINDOWED")}
          >
            <ToggleGroupItem value="SEQUENTIAL" className="px-3">
              SEQUENTIAL
            </ToggleGroupItem>
            <ToggleGroupItem value="WINDOWED" className="px-3">
              WINDOWED
            </ToggleGroupItem>
          </ToggleGroup>
          {form.policy === "WINDOWED" ? (
            <NumberField
              id="window"
              label="Khung giữ bàn"
              value={form.window}
              onChange={(x) => set("window", x)}
              unit="phút"
              disabled={readOnly}
              min={15}
              max={720}
            />
          ) : null}
        </Row>
        <Row
          label="Số ký hiệu ghép bàn trong ca"
          hint="Ký hiệu nhỏ nhất còn trống được gán khi ghép; ký hiệu được trả lại khi nhóm tan. Đặt bằng số bàn thì không bao giờ hết."
        >
          <NumberField
            id="symbols"
            label="Số ký hiệu ghép bàn"
            value={form.symbols}
            onChange={(x) => set("symbols", x)}
            unit="ký hiệu"
            disabled={readOnly}
            min={1}
            max={GROUP_SYMBOL_COUNT_MAX}
          />
        </Row>
        {form.symbols > GROUP_SYMBOL_DRAWN_COUNT ? (
          <p className="pt-1 text-sm text-muted-foreground">
            {`Bộ ký hiệu có ${GROUP_SYMBOL_DRAWN_COUNT} hình. Nhóm từ số ${GROUP_SYMBOL_DRAWN_COUNT + 1} trở đi hiện mã G${GROUP_SYMBOL_DRAWN_COUNT + 1} thay cho hình. Một nhóm luôn có ít nhất hai bàn, nên trường hợp này gần như không xảy ra.`}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2 pt-1 pb-4" aria-label="Bộ ký hiệu ghép">
          {GROUP_SYMBOLS.map((s) => (
            <span
              key={s.no}
              className={cn(
                "inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-sm",
                s.no > form.symbols && "opacity-35",
              )}
            >
              <GroupSymbolIcon no={s.no} size={14} /> {s.name}
            </span>
          ))}
        </div>
      </section>
      <div className="flex justify-end gap-2">
        {dirty ? (
          <Button variant="ghost" onClick={() => setForm(formFrom(v))}>
            Hoàn lại
          </Button>
        ) : null}
        <GuardedButton
          permission="venue.configure"
          disabled={!dirty || pending || api.mode === "http"}
          disabledReason={api.mode === "http" ? "Backend v1 chưa hỗ trợ lưu cấu hình quán qua API." : undefined}
          onClick={() =>
            run(() =>
              api.updateVenueConfig({
                version: v.version,
                upcomingWarningMinutes: form.upcoming,
                lateWarningMinutes: form.late,
                noShowWarningMinutes: form.noShow,
                waitlistHoldDefaultMinutes: form.hold,
                waitlistClaimLeaseSeconds: form.lease,
                reservationHoldPolicy: form.policy,
                reservationWindowMinutes: form.policy === "WINDOWED" ? form.window : null,
                groupSymbolCount: form.symbols,
              }),
            )
          }
        >
          Lưu cấu hình
        </GuardedButton>
      </div>
      <p className="text-xs text-subtle">
        Cấu hình chưa được PO duyệt không trở thành mặc định production; giá trị hiện tại là đề xuất kỹ thuật
        (TECH_PROPOSED) trong tài liệu database.
      </p>
    </div>
  )
}

function FloorSettings({ readOnly }: { readOnly: boolean }) {
  const catalog = useCatalog()
  const { run } = useAction()
  const c = catalog.data
  if (!c) return null
  return (
    <div className="grid gap-6">
      <section className="grid gap-2">
        <SectionTitle>Khu vực</SectionTitle>
        <div className="rounded-2xl border px-4 md:px-5">
          {c.zones.map((z) => (
            <Row
              key={z.id}
              label={z.name}
              hint={
                z.isWaitingArea
                  ? "Khu chờ: không nhận đặt bàn, không mở bàn."
                  : z.isBookable
                    ? "Nhận đặt bàn và khách ngồi."
                    : "Tạm đóng."
              }
            >
              <Label htmlFor={`zone-${z.id}`} className="text-sm font-normal text-muted-foreground">
                {z.isBookable ? "Nhận khách" : "Khu chờ"}
              </Label>
              <Switch
                id={`zone-${z.id}`}
                checked={z.isBookable}
                disabled={readOnly || api.mode === "http"}
                title={api.mode === "http" ? "Backend v1 chưa hỗ trợ cấu hình khu vực." : undefined}
                onCheckedChange={(on) =>
                  run(() => api.setZoneFlags(z.id, z.version, { isBookable: on, isWaitingArea: !on }))
                }
              />
            </Row>
          ))}
        </div>
      </section>

      <section className="grid gap-2">
        <SectionTitle aside={<PendingTag>Danh mục bàn chờ xác nhận (18 hay 20 bàn)</PendingTag>}>
          Cấu hình ghép sẵn
        </SectionTitle>
        <ul className="grid gap-2 sm:grid-cols-3">
          {c.combinations.map((k) => (
            <li key={k.id} className="rounded-xl border px-4 py-3">
              <p className="font-semibold">{k.code}</p>
              <p className="text-sm text-muted-foreground">
                {k.displayName} · {k.capacity} chỗ
              </p>
              <p className="mt-1 text-xs text-subtle">
                Không phải tài nguyên riêng: đặt {k.code} sẽ giữ cả {k.memberIds.length} bàn thành viên.
              </p>
            </li>
          ))}
        </ul>
      </section>

      <section className="grid gap-2">
        <SectionTitle
          aside={
            <span className="text-xs text-subtle">
              {c.tables.filter((t) => t.kind === "TABLE").length} bàn ·{" "}
              {c.tables.filter((t) => t.kind === "BAR_SEAT").length} ghế Bar
            </span>
          }
        >
          Danh mục bàn
        </SectionTitle>
        <div className="scrollbar-thin overflow-x-auto rounded-xl border border-border bg-surface-1 shadow-xs">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Mã</TableHead>
                <TableHead>Khu</TableHead>
                <TableHead className="text-right">Sức chứa</TableHead>
                <TableHead className="text-center">Sơ cua</TableHead>
                <TableHead className="pr-4 text-center">Đang phục vụ</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {c.tables.map((t) => (
                <TableRow key={t.id} className="h-12">
                  <TableCell className="pl-4 font-semibold">
                    {t.kind === "BAR_SEAT" ? `Bar ${t.seqNo}` : t.code}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {c.zones.find((z) => z.id === t.zoneId)?.name}
                  </TableCell>
                  <TableCell className="tnum text-right">{t.capacity}</TableCell>
                  <TableCell className="text-center">
                    {t.kind === "TABLE" ? (
                      <Switch
                        aria-label={`Sơ cua ${t.code}`}
                        checked={t.isSpare}
                        disabled={readOnly}
                        onCheckedChange={(on) => run(() => api.setTableStatus(t.id, t.version, { isSpare: on }))}
                      />
                    ) : (
                      <Minus className="mx-auto size-4 text-subtle" aria-label="Không áp dụng" />
                    )}
                  </TableCell>
                  <TableCell className="pr-4 text-center">
                    <Switch
                      aria-label={`Đang phục vụ ${t.code}`}
                      checked={t.status === "ACTIVE"}
                      disabled={readOnly || api.mode === "http"}
                      title={
                        api.mode === "http"
                          ? "Trạng thái bàn được cập nhật qua gán bàn, check-in và kết thúc lượt khách."
                          : undefined
                      }
                      onCheckedChange={(on) =>
                        run(() => api.setTableStatus(t.id, t.version, { status: on ? "ACTIVE" : "OUT_OF_SERVICE" }))
                      }
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>
    </div>
  )
}

function AccessSettings() {
  const { user, users, setUser } = useSession()
  return (
    <div className="grid gap-6">
      <AccountsSection />
      <section className="grid gap-2">
        {/* Bộ đổi vai trò chỉ có nghĩa ở bản mock. Trên bản đã deploy, vai trò
            do server cấp theo tài khoản đăng nhập, nên hiện nó ở đây sẽ gợi ý
            một thao tác không tồn tại. */}
        {api.mode === "mock" ? (
          <>
            <SectionTitle>Vai trò đang dùng (bản thử)</SectionTitle>
            <div className="flex flex-wrap gap-2">
              {users.map((u) => (
                <Button key={u.id} variant={u.id === user.id ? "default" : "outline"} onClick={() => setUser(u.id)}>
                  {ROLE_LABEL[u.role]}
                </Button>
              ))}
            </div>
          </>
        ) : null}
        <p className="text-xs text-subtle">
          Máy chủ là nơi kiểm tra quyền. Giao diện chỉ ẩn/khóa nút và giải thích lý do. Lễ tân không bao giờ nhận số
          điện thoại đầy đủ từ API.
        </p>
      </section>
      <section className="grid gap-2">
        <SectionTitle aside={<PendingTag>Vai trò TECH_PROPOSED</PendingTag>}>Ma trận quyền</SectionTitle>
        <div className="scrollbar-thin overflow-x-auto rounded-xl border border-border bg-surface-1 shadow-xs">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">Quyền</TableHead>
                {ROLES.map((r) => (
                  <TableHead key={r} className={cn("text-center", r === user.role && "text-foreground")}>
                    {ROLE_LABEL[r]}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {PERMISSION_GROUPS.map((g) => (
                <PermGroup key={g.title} title={g.title}>
                  {g.items.map((p) => (
                    <TableRow key={p} className="h-11">
                      <TableCell className="pl-4">
                        <span className="block">{PERMISSION_LABEL[p]}</span>
                        <span className="text-xs text-subtle">{p}</span>
                      </TableCell>
                      {ROLES.map((r) => (
                        <TableCell key={r} className={cn("text-center", r === user.role && "bg-surface-2")}>
                          {PERMISSION_MATRIX[p].includes(r) ? (
                            <Check className="mx-auto size-4" aria-label="Có" />
                          ) : (
                            <span className="text-subtle" aria-label="Không">
                              ·
                            </span>
                          )}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))}
                </PermGroup>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>
    </div>
  )
}

function PermGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <>
      <TableRow className="hover:bg-transparent">
        <TableCell colSpan={5} className="bg-surface-1 pl-4">
          <span className="eyebrow">{title}</span>
        </TableCell>
      </TableRow>
      {children}
    </>
  )
}

function IntegrationSettings() {
  const catalog = useCatalog()
  return (
    <div className="grid gap-6">
      <section className="grid gap-2 rounded-2xl border p-4 md:p-5">
        <SectionTitle>Trạng thái kết nối</SectionTitle>
        <p className="text-sm">
          Chế độ API: <b className="font-mono">{api.mode}</b>.{" "}
          {api.mode === "mock"
            ? "Dữ liệu giả trong trình duyệt, không gửi dữ liệu khách ra dịch vụ ngoài, không ghi vào MySQL."
            : "Đang gọi REST API."}
        </p>
        <p className="text-sm text-muted-foreground">
          change_seq hiện tại: <span className="text-foreground">{catalog.data?.venue.changeSeq ?? "-"}</span>. Bật API
          thật bằng <span className="font-mono">VITE_API_MODE=http</span> và{" "}
          <span className="font-mono">VITE_API_BASE_URL</span>.
        </p>
      </section>
      <section className="grid gap-2">
        <SectionTitle aside={<span className="text-xs text-subtle">PROPOSED = cần thống nhất với backend</span>}>
          Hợp đồng REST đề xuất
        </SectionTitle>
        <ul className="grid gap-1 rounded-2xl border p-4 text-xs md:grid-cols-2">
          {Object.entries(REST_ENDPOINTS).map(([k, v]) => (
            <li key={k} className="flex gap-2">
              <span className="w-28 shrink-0 text-subtle">{k}</span>
              <span className="break-all">{v}</span>
            </li>
          ))}
        </ul>
      </section>
      <section className="grid gap-2">
        <SectionTitle aside={<span className="text-xs text-subtle">DDL draft, chưa migrate</span>}>
          26 bảng được ánh xạ sang TypeScript
        </SectionTitle>
        <div className="flex flex-wrap gap-1.5">
          {DDL_TABLES.map((t) => (
            <span key={t} className="rounded-md border px-2 py-1 text-xs">
              {t}
            </span>
          ))}
        </div>
      </section>
    </div>
  )
}
