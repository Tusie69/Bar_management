/**
 * 22/12/2026 — "Xóa hẳn (nhập nhầm)": khách vào, đã nhập, xem rồi về mà chưa gọi món.
 *
 * Nút phụ, đứng dưới thao tác thường (Hủy booking, Nhả bàn), và luôn hỏi lại vì không khôi phục được. Máy chủ là nơi
 * quyết định có xóa được không (đã gọi món, khác ngày…); bị từ chối thì hiện đúng lý do của máy chủ.
 */
import { Trash2 } from "lucide-react"
import { useState } from "react"
import { canPurgeOnDate, PURGE_ENTRY_TEXT, type PurgeTarget } from "@/domain/entry-purge"
import { useAction } from "@/hooks/use-action"
import { useBusinessDate } from "@/hooks/use-data"
import type { BusinessDate } from "@/lib/time"
import { cn } from "@/lib/utils"
import { api } from "@/services"
import { useCan } from "@/state/session"
import { ConfirmAction } from "./dialogs"
import { Button } from "./ui/button"

export function PurgeEntryButton({
  target,
  businessDate,
  onPurged,
  className,
}: {
  target: PurgeTarget
  /** Ngày kinh doanh của lượt; xem `canPurgeOnDate`. */
  businessDate: BusinessDate | undefined
  onPurged: () => void
  className?: string
}) {
  const { run, pending } = useAction()
  const allowed = useCan("booking.purge")
  const today = useBusinessDate()
  const [open, setOpen] = useState(false)
  if (!allowed || !canPurgeOnDate(target.kind, businessDate, today)) return null
  const input = { id: target.id, version: target.version }
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        className={cn("w-full text-destructive hover:bg-destructive/10 hover:text-destructive", className)}
        disabled={pending}
        onClick={() => setOpen(true)}
      >
        <Trash2 /> {PURGE_ENTRY_TEXT.button}
      </Button>
      <ConfirmAction
        open={open}
        onOpenChange={setOpen}
        title={PURGE_ENTRY_TEXT.title}
        description={PURGE_ENTRY_TEXT.body}
        confirmLabel={PURGE_ENTRY_TEXT.confirm}
        onConfirm={async () => {
          await run(async () => {
            const done = await (target.kind === "booking" ? api.purgeBooking(input) : api.purgeVisit(input))
            // Đóng chi tiết trước khi `run` tải lại dữ liệu, không để hiện một lượt vừa biến mất.
            onPurged()
            return done
          })
        }}
      />
    </>
  )
}
