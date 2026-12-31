/** Đặt đêm đầu tiên lấy doanh thu từ app. Luôn xem trước số tiền sẽ đổi rồi mới lưu được. */
import { useMutation } from "@tanstack/react-query"
import { useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { CARD } from "@/features/inventory/keeper-format"
import { reportError } from "@/hooks/use-action"
import { addDays } from "@/lib/time"
import { useCan } from "@/state/session"
import { DateField, dateText, money } from "./accounting-ui"
import { loadAppFromPreview, useSaveAppFrom, type AppFromPreview } from "./ipos-data"

export const appFromText = (appFrom: string | null) =>
  appFrom === null
    ? "Chưa đặt ngày: doanh thu mọi đêm đang lấy số iPOS."
    : `Doanh thu lấy số iPOS đến hết đêm ${dateText(addDays(appFrom, -1))}, từ đêm ${dateText(appFrom)} lấy số app.`

export const appFromPreviewText = ({ nights, beforeVnd, afterVnd }: AppFromPreview) =>
  nights
    ? `${nights} đêm đổi nguồn, doanh thu của các đêm này từ ${money(beforeVnd)} đ thành ${money(afterVnd)} đ.`
    : "Không có đêm nào đã có bill bị đổi số. Chỉ các đêm sau này đổi nguồn."

export function AppFromCard({ appFrom }: { appFrom: string | null }) {
  const canChange = useCan("venue.settings.manage")
  const [date, setDate] = useState(appFrom ?? "")
  const preview = useMutation({ mutationFn: loadAppFromPreview, onError: reportError })
  const save = useSaveAppFrom()
  const asked = preview.data
  const busy = preview.isPending || save.isPending
  const typed = date >= "2000" && date !== appFrom
  return (
    <section className={`${CARD} grid gap-3 p-3`} aria-label="Nguồn doanh thu">
      <div>
        <h2 className="text-base font-semibold">Nguồn doanh thu</h2>
        <p className="text-sm text-muted-foreground">{appFromText(appFrom)}</p>
      </div>
      {canChange ? (
        <div className="flex flex-wrap items-end gap-2">
          <DateField
            label="Bắt đầu lấy số app từ đêm"
            value={date}
            onChange={(value) => {
              setDate(value)
              preview.reset()
            }}
          />
          <Button type="button" variant="outline" disabled={busy || !typed} onClick={() => preview.mutate(date)}>
            Xem trước
          </Button>
          {appFrom === null ? null : (
            <Button type="button" variant="outline" disabled={busy} onClick={() => preview.mutate(null)}>
              Bỏ ngày
            </Button>
          )}
        </div>
      ) : null}
      {asked ? (
        <div className="grid gap-2 border-t border-border pt-3">
          <p className="text-sm font-medium">{appFromText(asked.next)}</p>
          <p className="text-sm">{appFromPreviewText(asked)}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={busy}
              onClick={() =>
                save.mutate(asked, {
                  onSuccess: () => {
                    setDate(asked.next ?? "")
                    toast.success("Đã đổi nguồn doanh thu.")
                  },
                  onSettled: () => preview.reset(),
                })
              }
            >
              Lưu
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => preview.reset()}>
              Huỷ
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  )
}
