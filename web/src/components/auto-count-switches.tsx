/**
 * Yêu cầu 21/12/2026 — công tắc tự đếm từng số của cửa sổ Đếm khách. Dùng chung cho Cài đặt trong menu của
 * Lễ tân, trang /settings và Cấu hình vận hành của Admin. Gạt là lưu ngay, không cần nút Lưu.
 * Mặc định thu gọn; dòng tiêu đề cho biết đang có mấy số tự điền.
 */
import { useId } from "react"
import { toast } from "sonner"
import { SettingsDisclosure } from "@/components/settings-disclosure"
import { Switch } from "@/components/ui/switch"
import { AUTO_COUNT_KEYS, AUTO_COUNT_LABEL, allAutoCounts } from "@/domain/auto-counts"
import { useUpdateAutoCounts, useVenueSettings } from "@/hooks/use-data"

export function AutoCountSwitches({ canEdit, defaultOpen = false }: { canEdit: boolean; defaultOpen?: boolean }) {
  const id = useId()
  const settings = useVenueSettings()
  const update = useUpdateAutoCounts()
  if (!settings.data) return null
  // Đang lưu thì hiện ngay vị trí vừa gạt; lỗi thì tự về giá trị đang lưu.
  const counts = { ...allAutoCounts(), ...settings.data.autoCounts, ...(update.isPending ? update.variables : {}) }
  const manualCount = AUTO_COUNT_KEYS.filter((key) => !counts[key]).length
  return (
    <SettingsDisclosure
      title="Tự động đếm"
      summary={manualCount === 0 ? "Bật tất cả" : `${manualCount} số tự điền`}
      defaultOpen={defaultOpen}
      testId="auto-count-switches"
    >
      <div className="divide-y divide-border">
        {AUTO_COUNT_KEYS.map((key) => (
          <div key={key} className="flex min-h-12 items-center gap-3 px-3.5 py-1.5">
            <label htmlFor={`${id}-${key}`} className="min-w-0 flex-1 text-[14px] font-medium text-tx-1">
              {AUTO_COUNT_LABEL[key]}
            </label>
            <span className="text-xs text-tx-2" aria-hidden>
              {counts[key] ? "Tự đếm" : "Tự điền"}
            </span>
            <Switch
              id={`${id}-${key}`}
              aria-label={`Tự đếm ${AUTO_COUNT_LABEL[key]}`}
              checked={counts[key]}
              disabled={!canEdit || update.isPending}
              onCheckedChange={(next) =>
                update.mutate(
                  { [key]: next },
                  {
                    onError: (error) =>
                      toast.error(error instanceof Error ? error.message : "Không lưu được. Vui lòng thử lại."),
                  },
                )
              }
            />
          </div>
        ))}
      </div>
    </SettingsDisclosure>
  )
}
