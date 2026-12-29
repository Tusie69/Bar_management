/**
 * Đợt 2 — các mục cấu hình theo quán, mỗi mục lưu riêng qua `PUT /settings/<mục>` và có dòng nhật ký riêng.
 * Quyền: `venue.settings.manage` (Chủ quán, Admin), khác phần còn lại của trang.
 */
import { LoaderCircle, Save } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import type { PaymentAccountView, VenueOrdering, VenueSettingsView } from "@/domain/models"
import { reportError } from "@/hooks/use-action"
import { useOrderingCategories, usePaymentAccount, useUpdateVenueSection } from "@/hooks/use-data"
import { FieldIssue, Group } from "./settings-group"
import {
  INVOICE_ADDRESS_MAX,
  orderingForm,
  orderingIssues,
  orderingUpdate,
  parseVatPercent,
  paymentAccountForm,
  paymentAccountIssues,
  paymentAccountUpdate,
  vatExample,
  vatPercentText,
  type OrderingForm,
  type PaymentAccountForm,
} from "./venue-sections-model"

interface SectionProps {
  view: VenueSettingsView
  canEdit: boolean
}

const savedToast = (message: string) => ({ onSuccess: () => void toast.success(message), onError: reportError })

function SaveButton({
  label,
  pending,
  disabled,
  onSave,
}: {
  label: string
  pending: boolean
  disabled: boolean
  onSave: () => void
}) {
  return (
    <div>
      <Button type="button" variant="outline" disabled={disabled || pending} onClick={onSave}>
        {pending ? (
          <LoaderCircle className="size-4 animate-spin" aria-hidden />
        ) : (
          <Save className="size-4" aria-hidden />
        )}
        {label}
      </Button>
    </div>
  )
}

/** 001 — tính năng bật/tắt theo quán. Gạt là lưu ngay. */
export function FeaturesSection({ view, canEdit }: SectionProps) {
  const update = useUpdateVenueSection("features")
  if (!view.features) return null
  const guestMix = update.isPending ? update.variables.guestMix : view.features.guestMix
  return (
    <Group
      title="Đếm khách theo nhóm"
      description="Bật thì form đặt bàn và nhận khách chia Việt, Nga, Âu, Á. Tắt thì về ô số khách chung; nhóm khách đã lưu vẫn giữ nguyên."
    >
      <div className="flex min-h-12 items-center gap-3">
        <Label htmlFor="adm-guest-mix" className="adm-label min-w-0 flex-1">
          Form nhóm khách
        </Label>
        <span className="adm-caption" aria-hidden>
          {guestMix ? "Bật" : "Tắt"}
        </span>
        <Switch
          id="adm-guest-mix"
          checked={guestMix}
          disabled={!canEdit || update.isPending}
          onCheckedChange={(next) =>
            update.mutate({ guestMix: next }, savedToast(next ? "Đã bật form nhóm khách." : "Đã tắt form nhóm khách."))
          }
        />
      </div>
    </Group>
  )
}

/**
 * Đợt 4 — đơn của Phục vụ chờ leader của khu duyệt rồi mới xuống quầy. Mặc định tắt. Máy chủ không cho bật khi còn khu
 * thiếu leader, và không cho tắt khi còn đơn chờ; câu từ chối nói rõ khu nào, bàn nào.
 */
export function LeaderOrdersSection({ view, canEdit }: SectionProps) {
  const update = useUpdateVenueSection("leader-orders")
  if (!view.leaderOrders) return null
  const on = update.isPending ? update.variables.enabled : view.leaderOrders.enabled
  return (
    <Group
      title="Leader duyệt đơn"
      description="Bật thì đơn của Phục vụ chờ leader của khu duyệt rồi Quầy bar và Bếp mới nhận. Đơn leader tự lên trong khu của mình đi thẳng và nằm ở mục “Leader tự duyệt” của trang Đối soát. Khai nhóm và khu trước khi bật."
    >
      <div className="flex min-h-12 items-center gap-3">
        <Label htmlFor="adm-leader-orders" className="adm-label min-w-0 flex-1">
          Đơn phải qua leader
        </Label>
        <span className="adm-caption" aria-hidden>
          {on ? "Bật" : "Tắt"}
        </span>
        <Switch
          id="adm-leader-orders"
          checked={on}
          disabled={!canEdit || update.isPending}
          onCheckedChange={(next) =>
            update.mutate(
              { enabled: next },
              savedToast(
                next
                  ? "Đã bật leader duyệt đơn. Máy Phục vụ nào chưa đổi thì tải lại app."
                  : "Đã tắt leader duyệt đơn. Đơn đi thẳng xuống quầy.",
              ),
            )
          }
        />
      </div>
    </Group>
  )
}

/** Q35 — hủy món đã làm xong phải có người duyệt. Mặc định tắt. */
export function OrderCancellationSection({ view, canEdit }: SectionProps) {
  const update = useUpdateVenueSection("order-cancellation")
  if (!view.orderCancellation) return null
  const on = update.isPending ? update.variables.readyNeedsApproval : view.orderCancellation.readyNeedsApproval
  return (
    <Group
      title="Hủy món đã làm xong"
      description="Bật thì chỉ Chủ quán, Admin có quyền sửa và người được tích “Duyệt hủy món đã làm xong” hủy được ngay. Người khác gửi yêu cầu, món vẫn tính tiền tới khi được duyệt. Món chưa làm xong vẫn hủy thẳng."
    >
      <div className="flex min-h-12 items-center gap-3">
        <Label htmlFor="adm-ready-cancel" className="adm-label min-w-0 flex-1">
          Phải có người duyệt
        </Label>
        <span className="adm-caption" aria-hidden>
          {on ? "Bật" : "Tắt"}
        </span>
        <Switch
          id="adm-ready-cancel"
          checked={on}
          disabled={!canEdit || update.isPending}
          onCheckedChange={(next) =>
            update.mutate(
              { readyNeedsApproval: next },
              savedToast(next ? "Đã bật duyệt hủy món đã làm xong." : "Đã tắt duyệt hủy món đã làm xong."),
            )
          }
        />
      </div>
    </Group>
  )
}

/** 404 — mức VAT. `key` để bản nháp dựng lại khi máy khác vừa đổi mức. */
export function VatSection({ view, canEdit }: SectionProps) {
  if (view.vatRateBasisPoints === undefined) return null
  return <VatForm key={view.vatRateBasisPoints} stored={view.vatRateBasisPoints} canEdit={canEdit} />
}

function VatForm({ stored, canEdit }: { stored: number; canEdit: boolean }) {
  const update = useUpdateVenueSection("vat")
  const [raw, setRaw] = useState(() => vatPercentText(stored))
  const rate = parseVatPercent(raw)
  return (
    <Group
      title="Thuế VAT"
      description="Áp cho bill xuất sau khi lưu. Bill đã xuất hoặc đã thu giữ nguyên mức cũ. Kế toán xác nhận mức này trước khi thu thật."
    >
      <div className="grid gap-1.5">
        <Label htmlFor="adm-vat" className="adm-label">
          Mức VAT
        </Label>
        <span className="flex items-center gap-2">
          <Input
            id="adm-vat"
            value={raw}
            disabled={!canEdit || update.isPending}
            inputMode="decimal"
            onChange={(event) => setRaw(event.target.value)}
            className="h-11 w-24 bg-[var(--adm-surface)] tabular-nums"
            aria-describedby={rate === null ? "adm-vat-issue" : "adm-vat-hint"}
          />
          <span className="adm-body text-[var(--adm-text-muted)]">%</span>
        </span>
        {rate === null ? (
          <FieldIssue id="adm-vat" message="Nhập từ 0 đến 20, tối đa hai số lẻ. Ví dụ: 8 hoặc 8,5." />
        ) : (
          <p id="adm-vat-hint" className="adm-caption">
            {vatExample(rate)}
          </p>
        )}
      </div>
      {canEdit ? (
        <SaveButton
          label="Lưu VAT"
          pending={update.isPending}
          disabled={rate === null || rate === stored}
          onSave={() => rate !== null && update.mutate({ vatRateBasisPoints: rate }, savedToast("Đã lưu mức VAT."))}
        />
      ) : null}
    </Group>
  )
}

/** 403 — địa chỉ in trên tạm tính và hoá đơn. */
export function InvoiceSection({ view, canEdit }: SectionProps) {
  if (!view.invoice) return null
  return <InvoiceForm key={view.invoice.address} stored={view.invoice.address} canEdit={canEdit} />
}

function InvoiceForm({ stored, canEdit }: { stored: string; canEdit: boolean }) {
  const update = useUpdateVenueSection("invoice")
  const [address, setAddress] = useState(stored)
  return (
    <Group
      title="Địa chỉ trên bill"
      description="Hiện dưới tên quán ở tạm tính, hoá đơn và bản in lại. Để trống thì bill không có dòng địa chỉ."
    >
      <div className="grid gap-1.5">
        <Label htmlFor="adm-invoice-address" className="adm-label">
          Địa chỉ quán
        </Label>
        <Input
          id="adm-invoice-address"
          value={address}
          maxLength={INVOICE_ADDRESS_MAX}
          disabled={!canEdit || update.isPending}
          onChange={(event) => setAddress(event.target.value)}
          className="h-11 bg-[var(--adm-surface)]"
        />
      </div>
      {canEdit ? (
        <SaveButton
          label="Lưu địa chỉ"
          pending={update.isPending}
          disabled={address.trim() === stored}
          onSave={() => update.mutate({ address: address.trim() }, savedToast("Đã lưu địa chỉ trên bill."))}
        />
      ) : null}
    </Group>
  )
}

const DEFAULT_CATEGORY = "__default__"

/** 207 — nhóm mở sẵn và ghi chú nhanh ở màn gọi món. */
export function OrderingSection({ view, canEdit }: SectionProps) {
  if (!view.ordering) return null
  return <OrderingFields key={JSON.stringify(view.ordering)} stored={view.ordering} canEdit={canEdit} />
}

function OrderingFields({ stored, canEdit }: { stored: VenueOrdering; canEdit: boolean }) {
  const update = useUpdateVenueSection("ordering")
  const categories = useOrderingCategories(canEdit).data ?? []
  const [form, setForm] = useState<OrderingForm>(() => orderingForm(stored))
  const issues = orderingIssues(form)
  const next = orderingUpdate(form)
  const disabled = !canEdit || update.isPending
  const missing = form.categoryCode && !categories.some((category) => category.code === form.categoryCode)
  const notes = (key: "bar" | "kitchen", label: string) => (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={`adm-notes-${key}`} className="adm-label">
        {label}
      </Label>
      <Textarea
        id={`adm-notes-${key}`}
        value={form[key]}
        disabled={disabled}
        onChange={(event) => setForm((current) => ({ ...current, [key]: event.target.value }))}
        className="min-h-28 bg-[var(--adm-surface)]"
        aria-describedby={issues[key] ? `adm-notes-${key}-issue` : undefined}
      />
      {issues[key] ? <FieldIssue id={`adm-notes-${key}`} message={issues[key]} /> : null}
    </div>
  )

  return (
    <Group
      title="Màn gọi món"
      description="Nhóm hiện sẵn khi Phục vụ mở menu, và các nút ghi chú bấm nhanh. Ghi chú: mỗi dòng một nút; để trống thì không có nút nào."
    >
      <div className="grid gap-1.5">
        <Label htmlFor="adm-default-category" className="adm-label">
          Nhóm mở sẵn
        </Label>
        <Select
          value={form.categoryCode ?? DEFAULT_CATEGORY}
          disabled={disabled}
          onValueChange={(value) =>
            setForm((current) => ({ ...current, categoryCode: value === DEFAULT_CATEGORY ? null : value }))
          }
        >
          <SelectTrigger id="adm-default-category" className="h-11 w-full bg-[var(--adm-surface)] sm:w-72">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={DEFAULT_CATEGORY}>Mặc định (Signature nếu có)</SelectItem>
            {categories.map((category) => (
              <SelectItem key={category.code} value={category.code}>
                {category.name}
              </SelectItem>
            ))}
            {missing ? <SelectItem value={form.categoryCode!}>{form.categoryCode}</SelectItem> : null}
          </SelectContent>
        </Select>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {notes("bar", "Ghi chú nhanh cho Bar")}
        {notes("kitchen", "Ghi chú nhanh cho Bếp")}
      </div>
      {canEdit ? (
        <SaveButton
          label="Lưu màn gọi món"
          pending={update.isPending}
          disabled={
            Object.keys(issues).length > 0 ||
            JSON.stringify(next) === JSON.stringify(orderingUpdate(orderingForm(stored)))
          }
          onSave={() => update.mutate(next, savedToast("Đã lưu cấu hình màn gọi món."))}
        />
      ) : null}
    </Group>
  )
}

/** 402 — tài khoản nhận tiền. Máy chủ chỉ trả số đã che, nên ô số tài khoản luôn trống lúc mở. */
export function PaymentAccountSection({ allowed, canEdit }: { allowed: boolean; canEdit: boolean }) {
  const account = usePaymentAccount(allowed)
  if (!allowed) return null
  if (!account.data)
    return account.isError ? (
      <Group title="Tài khoản nhận tiền" description={null}>
        <FieldIssue id="adm-account" message="Không đọc được tài khoản nhận tiền. Tải lại trang để thử lại." />
      </Group>
    ) : null
  return <PaymentAccountFields key={JSON.stringify(account.data)} view={account.data} canEdit={canEdit} />
}

function PaymentAccountFields({ view, canEdit }: { view: PaymentAccountView; canEdit: boolean }) {
  const update = useUpdateVenueSection("payment-account")
  const [form, setForm] = useState<PaymentAccountForm>(() => paymentAccountForm(view))
  const [touched, setTouched] = useState(false)
  const issues = paymentAccountIssues(form, view)
  const disabled = !canEdit || update.isPending
  const set = (patch: Partial<PaymentAccountForm>) => {
    setTouched(true)
    setForm((current) => ({ ...current, ...patch }))
  }
  const field = (
    key: Exclude<keyof PaymentAccountForm, "isDemo">,
    label: string,
    input: { hint?: string; placeholder?: string; numeric?: boolean },
  ) => (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={`adm-account-${key}`} className="adm-label">
        {label}
      </Label>
      <Input
        id={`adm-account-${key}`}
        value={form[key]}
        disabled={disabled}
        autoComplete="off"
        inputMode={input.numeric ? "numeric" : undefined}
        placeholder={input.placeholder}
        onChange={(event) => set({ [key]: event.target.value })}
        className="h-11 bg-[var(--adm-surface)]"
        aria-describedby={touched && issues[key] ? `adm-account-${key}-issue` : undefined}
      />
      {touched && issues[key] ? (
        <FieldIssue id={`adm-account-${key}`} message={issues[key]} />
      ) : input.hint ? (
        <p className="adm-caption">{input.hint}</p>
      ) : null}
    </div>
  )

  return (
    <Group
      title="Tài khoản nhận tiền"
      description="Dùng cho mã QR trên bill của quán này. Bill đã xuất giữ mã QR cũ. Lưu xong, xuất một bill thử và quét để kiểm tra tên chủ tài khoản."
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {field("bankBin", "Mã BIN ngân hàng", { hint: "6 chữ số, theo danh sách của NAPAS.", numeric: true })}
        {field("accountNumber", "Số tài khoản", {
          hint: view.accountNumberMasked ? "Để trống nếu giữ số đang lưu." : undefined,
          placeholder: view.accountNumberMasked ?? undefined,
          numeric: true,
        })}
        {field("accountName", "Chủ tài khoản", {})}
        {field("venueShortName", "Tên quán trong nội dung chuyển khoản", {
          hint: `Ví dụ: ${form.venueShortName.trim().toUpperCase() || view.defaultShortName} B261126-0412`,
        })}
      </div>
      <div className="flex min-h-12 items-center gap-3">
        <Label htmlFor="adm-account-demo" className="adm-label min-w-0 flex-1">
          Tài khoản thử (in nhãn DEMO – KHÔNG CHUYỂN TIỀN lên mã QR)
        </Label>
        <Switch
          id="adm-account-demo"
          checked={form.isDemo}
          disabled={disabled}
          onCheckedChange={(isDemo) => set({ isDemo })}
        />
      </div>
      {canEdit ? (
        <SaveButton
          label="Lưu tài khoản"
          pending={update.isPending}
          disabled={!touched || Object.keys(issues).length > 0}
          onSave={() => update.mutate(paymentAccountUpdate(form), savedToast("Đã lưu tài khoản nhận tiền."))}
        />
      ) : null}
    </Group>
  )
}
