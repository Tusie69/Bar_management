/** 22/12/2026: bật/tắt khu Social của quán; dùng chung cho menu Lễ tân, trang /settings và Admin. Gạt là lưu ngay. */
import { useStandingGuestsSupported } from "@/features/social/social-venue"
import { useId } from "react"
import { toast } from "sonner"
import { Switch } from "@/components/ui/switch"
import { useSetSocialEnabled, useVenueSettings } from "@/hooks/use-data"

export function SocialSwitch({ canEdit }: { canEdit: boolean }) {
  return useStandingGuestsSupported() ? <StandingSwitch canEdit={canEdit} /> : null
}

function StandingSwitch({ canEdit }: { canEdit: boolean }) {
  const id = useId()
  const settings = useVenueSettings()
  const update = useSetSocialEnabled()
  if (!settings.data) return null
  const enabled = update.isPending ? update.variables : (settings.data.socialEnabled ?? false)
  return (
    <div className="flex min-h-12 shrink-0 items-center gap-3 rounded-2xl border border-border bg-background px-3.5 py-1.5">
      <label htmlFor={id} className="min-w-0 flex-1 text-[14px] font-medium text-tx-1">
        Khách đứng
      </label>
      <span className="text-xs text-tx-2" aria-hidden>
        {enabled ? "Bật" : "Tắt"}
      </span>
      <Switch
        id={id}
        checked={enabled}
        disabled={!canEdit || update.isPending}
        onCheckedChange={(next) =>
          update.mutate(next, {
            onError: (error) =>
              toast.error(error instanceof Error ? error.message : "Không lưu được. Vui lòng thử lại."),
          })
        }
      />
    </div>
  )
}
