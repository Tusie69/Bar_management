/**
 * Admin · 07 Cấu hình vận hành (`/admin/settings`).
 *
 * Màn này trước đây là placeholder "đợt 2". Backend thì đã có `GET/PUT
 * /settings` từ lâu, nên phần dựng được là bốn nhóm cấu hình thật bên dưới.
 *
 * Phạm vi cố ý hẹp: ĐÚNG những gì `PUT /settings` nhận — giờ nhanh đặt bàn,
 * cửa sổ sắp đến, cảnh báo không tới và ca vận hành. Những thứ biên bản xếp
 * cùng mục này (danh mục nguồn đặt, mẫu text Zalo) chưa có endpoint, nên chúng
 * được nói rõ là chưa có thay vì dựng một biểu mẫu không lưu được.
 *
 * Quyền: ca vận hành, giờ nhanh và mốc cảnh báo cần `venue.configure` (chỉ OWNER); các mục đợt 2 cần
 * `venue.settings.manage` (OWNER và Admin Edit). Admin chỉ xem không có quyền nào trong hai quyền này.
 */
import { Clock, Info, LoaderCircle, Lock, RotateCcw, Save, TriangleAlert } from "lucide-react"
import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { AutoCountSwitches } from "@/components/auto-count-switches"
import { useStandingGuestsSupported } from "@/features/social/social-venue"
import { SocialSwitch } from "@/components/social-switch"
import { Skeleton } from "@/components/ui/skeleton"
import type { VenueSettingsView } from "@/domain/models"
import { reportError } from "@/hooks/use-action"
import { qk, useCatalog, useVenueSettings } from "@/hooks/use-data"
import { api } from "@/services"
import { useAdminSession } from "../use-admin-session"
import { BackupAccountSection, PaymentFeaturesSection } from "./cashier-sections"
import { FieldIssue, Group } from "./settings-group"
import { BottleEventsSection } from "./bottle-events-section"
import { PrintersSection } from "./printers-section"
import {
  FeaturesSection,
  InvoiceSection,
  LeaderOrdersSection,
  OrderCancellationSection,
  OrderingSection,
  PaymentAccountSection,
  VatSection,
} from "./venue-sections"
import {
  buildUpdate,
  formValuesOf,
  hasIssues,
  isDirty,
  NO_SHOW_MINUTES_MAX,
  parseQuickTimes,
  QUICK_TIMES_MAX,
  shiftMoved,
  UPCOMING_MINUTES_MAX,
  UPCOMING_MINUTES_MIN,
  validateSettings,
  type SettingsFormValues,
} from "./settings-model"

export default function AdminSettingsPage() {
  const settings = useVenueSettings()

  if (settings.isPending) return <SettingsSkeleton />
  if (settings.isError || !settings.data) {
    return (
      <section className="adm-card grid max-w-xl gap-3 p-6" aria-labelledby="adm-settings-error">
        <TriangleAlert className="size-8 text-[var(--adm-state-late)]" aria-hidden />
        <h2 id="adm-settings-error" className="adm-h2">
          Không đọc được cấu hình quán
        </h2>
        <p className="adm-body text-[var(--adm-text-muted)]">
          {settings.error instanceof Error ? settings.error.message : "Máy chủ không trả về cấu hình."}
        </p>
        <div>
          <Button type="button" variant="outline" onClick={() => void settings.refetch()}>
            <RotateCcw className="size-4" aria-hidden /> Thử lại
          </Button>
        </div>
      </section>
    )
  }
  // `key` buộc biểu mẫu dựng lại khi máy chủ trả giá trị khác: hook này tự làm
  // mới mỗi 15 giây, và một bản nháp dựng trên số liệu cũ là một bản nháp sẽ
  // ghi đè thay đổi của người khác.
  // Chỉ tính các ô của chính biểu mẫu này: mục lưu riêng (tự đếm, VAT…) đổi thì không được làm mất ô đang gõ dở.
  return <SettingsForm key={JSON.stringify(formValuesOf(settings.data))} view={settings.data} />
}

function SettingsForm({ view }: { view: VenueSettingsView }) {
  const { can, readOnly } = useAdminSession()
  const standingGuests = useStandingGuestsSupported()
  const queryClient = useQueryClient()
  const catalog = useCatalog()
  const [values, setValues] = useState<SettingsFormValues>(() => formValuesOf(view))
  const [pending, setPending] = useState(false)

  const canWrite = can("venue.configure") && !readOnly
  const canManage = can("venue.settings.manage") && !readOnly
  const lateWarningMinutes = catalog.data?.venue.lateWarningMinutes ?? null
  const issues = validateSettings(values, { lateWarningMinutes })
  const dirty = isDirty(values, view)
  const movingShift = shiftMoved(values, view)
  const blocked = hasIssues(issues)

  const set = <K extends keyof SettingsFormValues>(key: K, value: SettingsFormValues[K]) =>
    setValues((current) => ({ ...current, [key]: value }))

  const save = () => {
    if (pending || !dirty || blocked || !canWrite) return
    setPending(true)
    void api
      .updateVenueSettings(buildUpdate(values, view))
      .then(async () => {
        // Ca vận hành quyết định ngày kinh doanh, nên nó chạm tới danh mục và
        // sơ đồ bàn, không chỉ trang này.
        await queryClient.invalidateQueries({ queryKey: qk.settings })
        await queryClient.invalidateQueries({ queryKey: qk.catalog })
        await queryClient.invalidateQueries({ queryKey: ["floor"] })
        await queryClient.invalidateQueries({ queryKey: ["guest-count"] })
        await queryClient.invalidateQueries({ queryKey: ["booking-export"] })
        toast.success("Đã lưu cấu hình vận hành.")
      })
      .catch(reportError)
      .finally(() => setPending(false))
  }

  return (
    <div className="grid max-w-3xl min-w-0 gap-4">
      {!canWrite ? (
        <p
          data-adm-reveal
          className="adm-body flex items-start gap-2.5 rounded-xl border border-[var(--adm-border)] bg-[var(--adm-surface-sunken)] px-4 py-3 text-[var(--adm-text-muted)]"
        >
          <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
          {readOnly
            ? "Tài khoản của bạn ở cấp chỉ xem, nên các ô dưới đây không lưu được."
            : canManage
              ? "Ca vận hành, giờ nhanh và mốc cảnh báo chỉ Chủ sở hữu đổi được. Các mục còn lại bạn sửa được, mỗi mục lưu riêng."
              : "Tài khoản của bạn không có quyền đổi cấu hình quán."}
        </p>
      ) : null}

      <Group
        title="Ca vận hành"
        description="Ngày kinh doanh bắt đầu lúc mở ca và kết thúc ở mốc cắt hôm sau. Mọi báo cáo, sổ lượt và ngày của booking đều đếm theo mốc này."
        icon={Clock}
      >
        <div className="grid gap-1.5">
          <span className="adm-label" id="adm-shift-label">
            Mở ca → mốc cắt
          </span>
          <div className="flex items-center gap-2" role="group" aria-labelledby="adm-shift-label">
            <Input
              aria-label="Giờ mở ca"
              value={values.startLocal}
              disabled={!canWrite || pending}
              onChange={(event) => set("startLocal", event.target.value.trim())}
              placeholder="17:00"
              inputMode="numeric"
              className="h-11 w-24 bg-[var(--adm-surface)] tabular-nums"
            />
            <span aria-hidden className="text-[var(--adm-text-muted)]">
              →
            </span>
            <Input
              aria-label="Mốc cắt ca"
              value={values.cutoffLocal}
              disabled={!canWrite || pending}
              onChange={(event) => set("cutoffLocal", event.target.value.trim())}
              placeholder="05:00"
              inputMode="numeric"
              className="h-11 w-24 bg-[var(--adm-surface)] tabular-nums"
            />
          </div>
          <FieldIssue id="adm-shift" message={issues.shift} />
          {movingShift && !issues.shift ? (
            <p className="adm-caption flex items-start gap-1.5 text-[var(--admin-state-soon-ink)]">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              Đổi ca chỉ được chấp nhận khi quán không còn lượt khách nào đang ngồi.
            </p>
          ) : null}
        </div>
      </Group>

      <Group
        title="Giờ nhanh đặt bàn"
        description={`Các mốc hiện thành nút bấm nhanh trên biểu mẫu đặt bàn. Nhập 1–${QUICK_TIMES_MAX} mốc HH:mm, cách nhau bằng dấu phẩy.`}
      >
        <div className="grid gap-1.5">
          <Label htmlFor="adm-quick-times" className="adm-label">
            Mốc giờ
          </Label>
          <Input
            id="adm-quick-times"
            value={values.quickTimes}
            disabled={!canWrite || pending}
            onChange={(event) => set("quickTimes", event.target.value)}
            placeholder="21:00, 21:30, 22:00, 22:30"
            className="h-11 bg-[var(--adm-surface)]"
            aria-describedby={issues.quickTimes ? "adm-quick-times-issue" : "adm-quick-times-count"}
          />
          <FieldIssue id="adm-quick-times" message={issues.quickTimes} />
          {issues.quickTimes ? null : (
            <p id="adm-quick-times-count" className="adm-caption">
              {parseQuickTimes(values.quickTimes).length} mốc giờ.
            </p>
          )}
        </div>
      </Group>

      <Group
        title="Mốc cảnh báo khách"
        description="Chỉ đổi lúc giao diện bật cảnh báo. Không có mốc nào ở đây tự hủy booking hay tự nhả bàn."
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <NumberField
            id="adm-upcoming"
            label="Cửa sổ sắp đến"
            unit="phút"
            value={values.upcomingMinutes}
            disabled={!canWrite || pending}
            onChange={(next) => set("upcomingMinutes", next)}
            hint={`${UPCOMING_MINUTES_MIN}–${UPCOMING_MINUTES_MAX}. Quyết định trạng thái "sắp đến" và quyền Gọi khách.`}
            issue={issues.upcomingMinutes}
          />
          <NumberField
            id="adm-noshow"
            label="Cảnh báo không tới"
            unit="phút"
            value={values.noShowMinutes}
            disabled={!canWrite || pending}
            onChange={(next) => set("noShowMinutes", next)}
            hint={
              lateWarningMinutes === null
                ? `Tối đa ${NO_SHOW_MINUTES_MAX}. Phải lớn hơn mốc đến muộn của quán.`
                : `Phải lớn hơn mốc đến muộn (${lateWarningMinutes} phút), tối đa ${NO_SHOW_MINUTES_MAX}.`
            }
            issue={issues.noShowMinutes}
          />
        </div>
      </Group>

      <Group
        title="Tự động đếm"
        description="Tắt số nào thì Lễ tân tự điền số đó trong cửa sổ Đếm khách. Gạt là lưu ngay."
      >
        <AutoCountSwitches canEdit={can("guest_count.auto.configure") && !readOnly} />
      </Group>

      <VatSection view={view} canEdit={canManage} />

      <InvoiceSection view={view} canEdit={canManage} />

      <PaymentAccountSection allowed={can("venue.settings.manage")} canEdit={canManage} />

      <BackupAccountSection allowed={can("venue.settings.manage")} canEdit={canManage} />

      <PaymentFeaturesSection allowed={can("venue.settings.manage")} canEdit={canManage} />

      <OrderingSection view={view} canEdit={canManage} />

      <LeaderOrdersSection view={view} canEdit={canManage} />

      <OrderCancellationSection view={view} canEdit={canManage} />

      <PrintersSection allowed={can("venue.settings.manage")} canEdit={canManage} />

      <BottleEventsSection allowed={can("venue.settings.manage")} canEdit={canManage} />

      <FeaturesSection view={view} canEdit={canManage} />

      {standingGuests ? (
        <Group title="Khách đứng" description="Mỗi nhóm có một lượt riêng và có thể thanh toán sau. Gạt là lưu ngay.">
          <SocialSwitch canEdit={can("venue.social.configure") && !readOnly} />
        </Group>
      ) : null}

      <Group title="Chưa cấu hình được ở đây" description={null} icon={Info} muted>
        <ul className="adm-body grid gap-2 text-[var(--adm-text-muted)]">
          <li>
            <b className="text-[var(--adm-text)]">Danh mục nguồn đặt bàn</b> — máy chủ chỉ cho đọc (
            <code className="adm-caption">GET /bookings/sources</code>), chưa có endpoint thêm hoặc sửa.
          </li>
          <li>
            <b className="text-[var(--adm-text)]">Mẫu text Zalo</b> — đang nằm trong mã nguồn phần xuất text, chưa phải
            dữ liệu cấu hình.
          </li>
          <li>
            <b className="text-[var(--adm-text)]">Khu vực và bàn</b> — sửa sơ đồ là thao tác trên màn Điều phối của lễ
            tân, không phải cấu hình quán.
          </li>
        </ul>
      </Group>

      {canWrite ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button type="button" disabled={!dirty || blocked || pending} onClick={save}>
            {pending ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : (
              <Save className="size-4" aria-hidden />
            )}
            Lưu cấu hình
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!dirty || pending}
            onClick={() => setValues(formValuesOf(view))}
          >
            <RotateCcw className="size-4" aria-hidden /> Hoàn lại
          </Button>
          <span className="adm-caption" role="status">
            {blocked ? "Còn ô chưa hợp lệ." : dirty ? "Có thay đổi chưa lưu." : "Đã khớp với máy chủ."}
          </span>
        </div>
      ) : null}
    </div>
  )
}

/* ------------------------------------------------------------------ */

function NumberField({
  id,
  label,
  unit,
  value,
  hint,
  issue,
  disabled,
  onChange,
}: {
  id: string
  label: string
  unit: string
  value: string
  hint: string
  issue: string | undefined
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id} className="adm-label">
        {label}
      </Label>
      <span className="flex items-center gap-2">
        <Input
          id={id}
          value={value}
          disabled={disabled}
          inputMode="numeric"
          onChange={(event) => onChange(event.target.value)}
          className="h-11 w-24 bg-[var(--adm-surface)] tabular-nums"
          aria-describedby={issue ? `${id}-issue` : `${id}-hint`}
        />
        <span className="adm-body text-[var(--adm-text-muted)]">{unit}</span>
      </span>
      <FieldIssue id={id} message={issue} />
      {issue ? null : (
        <p id={`${id}-hint`} className="adm-caption">
          {hint}
        </p>
      )}
    </div>
  )
}

function SettingsSkeleton() {
  return (
    <div className="grid max-w-3xl gap-4" role="status" aria-label="Đang tải cấu hình vận hành">
      <Skeleton className="h-28" />
      <Skeleton className="h-28" />
      <Skeleton className="h-36" />
    </div>
  )
}
