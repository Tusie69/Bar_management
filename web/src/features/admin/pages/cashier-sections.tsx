/**
 * Đợt 3 — cấu hình thu tiền theo quán: công tắc các tính năng tiền mới và tài khoản nhận tiền dự phòng.
 * Quyền `venue.settings.manage`; mỗi lần đổi có một dòng nhật ký.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { LoaderCircle, Save } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { paymentFeaturesKey } from "@/features/payment/use-payment-features"
import { reportError } from "@/hooks/use-action"
import {
  fetchBackupAccount,
  fetchPaymentFeatures,
  updateBackupAccount,
  updatePaymentFeatures,
  type BackupAccountView,
  type PaymentFeatures,
} from "@/services/payment"
import { FieldIssue, Group } from "./settings-group"
import { paymentAccountIssues } from "./venue-sections-model"

const FEATURES: readonly { key: keyof PaymentFeatures; label: string; hint: string }[] = [
  {
    key: "transferProof",
    label: "Bắt buộc ảnh chuyển khoản",
    hint: "Thu ngân lưu ảnh vào bill trước khi xác nhận. Không chụp được thì phải ghi lý do.",
  },
  {
    key: "voidPaid",
    label: "Huỷ bill đã thu",
    hint: "Chỉ người được tích quyền huỷ. Bắt buộc lý do và cách hoàn tiền. Bill ca trước chỉ Chủ quán, Admin huỷ hoặc hoàn tiền được.",
  },
  {
    key: "cashDrawer",
    label: "Tiền đầu ca và đếm két",
    hint: "Thu ngân nhập tiền đầu ca, ghi khoản chi từ két, đếm cuối ca. Lệch thì phải ghi lý do, không chặn đóng ca.",
  },
  {
    key: "credit",
    label: "Ghi nợ",
    hint: "Khách nợ phải có một nhân viên đứng ra và còn định mức. Khai định mức ở trang Thu ngân, mục Công nợ.",
  },
  {
    key: "groupCollect",
    label: "Thu chung nhiều bàn",
    hint: "Chọn nhiều bill của các bàn không ghép rồi thu một lần. Mỗi bill giữ nguyên mã và số tiền.",
  },
  {
    key: "card",
    label: "Quẹt thẻ",
    hint: "Chỉ bật ở quán có máy quẹt thẻ. Thu ngân ghi mã giao dịch trên phiếu, không nhập số thẻ.",
  },
  {
    key: "quickCollect",
    label: "Thu nhanh một màn",
    hint: "Chạm bàn là mở màn thu, giữ nút 0,8 giây để ghi nhận tiền. Tiền ghi rồi không hoàn tác được, nên bật luôn Huỷ bill đã thu.",
  },
  {
    key: "splitMerge",
    label: "Gộp và tách bill",
    hint: "Một bàn trả hộ bàn khác trên một tờ bill, hoặc tách vài món cho khách về trước. Còn bill gộp chưa thu thì chưa tắt được.",
  },
]

export function PaymentFeaturesSection({ allowed, canEdit }: { allowed: boolean; canEdit: boolean }) {
  const queryClient = useQueryClient()
  const features = useQuery({ queryKey: paymentFeaturesKey, queryFn: fetchPaymentFeatures, enabled: allowed })
  const update = useMutation({
    mutationFn: updatePaymentFeatures,
    onSuccess: (_result, change) => {
      const [key, on] = Object.entries(change)[0]!
      toast.success(`${on ? "Đã bật" : "Đã tắt"}: ${FEATURES.find((feature) => feature.key === key)?.label}.`)
    },
    onError: reportError,
    onSettled: () => queryClient.invalidateQueries({ queryKey: paymentFeaturesKey }),
  })
  if (!allowed) return null
  return (
    <Group
      title="Tính năng thu tiền"
      description="Áp cho riêng quán này, mặc định tắt. Tắt thì màn Thu ngân chạy như cũ; dữ liệu đã ghi vẫn giữ. Gạt là lưu ngay."
    >
      {features.isError ? (
        <FieldIssue
          id="adm-payment-features"
          message="Không đọc được các tính năng thu tiền. Tải lại trang để thử lại."
        />
      ) : (
        FEATURES.map(({ key, label, hint }) => {
          const on =
            update.variables?.[key] !== undefined && update.isPending ? update.variables[key] : features.data?.[key]
          return (
            <div key={key} className="flex min-h-12 items-center gap-3">
              <div className="min-w-0 flex-1">
                <Label htmlFor={`adm-payment-${key}`} className="adm-label">
                  {label}
                </Label>
                <p id={`adm-payment-${key}-hint`} className="adm-caption">
                  {hint}
                </p>
              </div>
              <span className="adm-caption" aria-hidden>
                {on ? "Bật" : "Tắt"}
              </span>
              <Switch
                id={`adm-payment-${key}`}
                aria-describedby={`adm-payment-${key}-hint`}
                checked={on === true}
                disabled={!canEdit || !features.data || update.isPending}
                onCheckedChange={(next) => update.mutate({ [key]: next })}
              />
            </div>
          )
        })
      )}
    </Group>
  )
}

const backupAccountKey = ["backup-payment-account"] as const

export function BackupAccountSection({ allowed, canEdit }: { allowed: boolean; canEdit: boolean }) {
  const account = useQuery({ queryKey: backupAccountKey, queryFn: fetchBackupAccount, enabled: allowed })
  if (!allowed || account.isPending) return null
  if (account.isError)
    return (
      <Group title="Tài khoản dự phòng" description={null}>
        <FieldIssue id="adm-backup" message="Không đọc được tài khoản dự phòng. Tải lại trang để thử lại." />
      </Group>
    )
  return <BackupAccountFields key={JSON.stringify(account.data)} stored={account.data} canEdit={canEdit} />
}

function BackupAccountFields({ stored, canEdit }: { stored: BackupAccountView | null; canEdit: boolean }) {
  const queryClient = useQueryClient()
  const update = useMutation({
    mutationFn: updateBackupAccount,
    onSuccess: async (_result, account) => {
      toast.success(account ? "Đã lưu tài khoản dự phòng." : "Đã bỏ tài khoản dự phòng.")
      await queryClient.invalidateQueries({ queryKey: backupAccountKey })
    },
    onError: reportError,
  })
  const [form, setForm] = useState({
    bankBin: stored?.bankBin ?? "",
    accountNumber: "",
    accountName: stored?.accountName ?? "",
    isDemo: stored?.isDemo ?? false,
  })
  const [touched, setTouched] = useState(false)
  // Cùng luật với tài khoản chính; tên viết tắt của quán khai một lần ở mục trên.
  const issues = paymentAccountIssues(
    { ...form, venueShortName: "X" },
    {
      bankBin: stored?.bankBin ?? null,
      accountNumberMasked: stored?.accountNumberMasked ?? null,
      accountName: stored?.accountName ?? null,
      venueShortName: "X",
      defaultShortName: "X",
      isDemo: form.isDemo,
    },
  )
  const disabled = !canEdit || update.isPending
  const set = (patch: Partial<typeof form>) => {
    setTouched(true)
    setForm((current) => ({ ...current, ...patch }))
  }
  const field = (key: "bankBin" | "accountNumber" | "accountName", label: string, placeholder?: string) => (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={`adm-backup-${key}`} className="adm-label">
        {label}
      </Label>
      <Input
        id={`adm-backup-${key}`}
        value={form[key]}
        disabled={disabled}
        autoComplete="off"
        inputMode={key === "accountName" ? undefined : "numeric"}
        placeholder={placeholder}
        onChange={(event) => set({ [key]: event.target.value })}
        className="h-11 bg-[var(--adm-surface)]"
        aria-describedby={touched && issues[key] ? `adm-backup-${key}-issue` : undefined}
      />
      {touched ? <FieldIssue id={`adm-backup-${key}`} message={issues[key]} /> : null}
    </div>
  )
  return (
    <Group
      title="Tài khoản dự phòng"
      description="Thu ngân chuyển sang tài khoản này khi tài khoản chính lỗi. Bill ghi lại đã nhận vào tài khoản nào. Chưa khai thì Thu ngân không thấy nút chuyển."
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {field("bankBin", "Mã BIN ngân hàng")}
        {field("accountNumber", "Số tài khoản", stored?.accountNumberMasked)}
        {field("accountName", "Chủ tài khoản")}
      </div>
      <div className="flex min-h-12 items-center gap-3">
        <Label htmlFor="adm-backup-demo" className="adm-label min-w-0 flex-1">
          Tài khoản thử (in nhãn DEMO – KHÔNG CHUYỂN TIỀN lên mã QR)
        </Label>
        <Switch
          id="adm-backup-demo"
          checked={form.isDemo}
          disabled={disabled}
          onCheckedChange={(isDemo) => set({ isDemo })}
        />
      </div>
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={disabled || !touched || Object.keys(issues).length > 0}
            onClick={() => {
              const accountNumber = form.accountNumber.trim()
              update.mutate({
                bankBin: form.bankBin.trim(),
                accountName: form.accountName.trim(),
                isDemo: form.isDemo,
                ...(accountNumber ? { accountNumber } : {}),
              })
            }}
          >
            {update.isPending ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden />
            ) : (
              <Save className="size-4" aria-hidden />
            )}
            Lưu tài khoản dự phòng
          </Button>
          {stored ? (
            <Button type="button" variant="ghost" disabled={disabled} onClick={() => update.mutate(null)}>
              Bỏ tài khoản dự phòng
            </Button>
          ) : null}
        </div>
      ) : null}
    </Group>
  )
}
