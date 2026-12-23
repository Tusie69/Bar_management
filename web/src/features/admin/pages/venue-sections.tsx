/**
 * Đợt 2 — các mục cấu hình theo quán, mỗi mục lưu riêng qua `PUT /settings/<mục>` và có dòng nhật ký riêng.
 * Quyền: `venue.configure`, như phần còn lại của trang.
 */
import { LoaderCircle, Save } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import type { VenueSettingsView } from "@/domain/models"
import { reportError } from "@/hooks/use-action"
import { useUpdateVenueSection } from "@/hooks/use-data"
import { FieldIssue, Group } from "./settings-group"
import { parseVatPercent, vatExample, vatPercentText } from "./venue-sections-model"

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
