/** Đợt 4 — nút "Đơn chờ" của leader, có mặt ở mọi màn Phục vụ kể cả sơ đồ. Người không giữ khu nào thì không thấy. */
import { ClipboardCheck } from "lucide-react"
import { useNavigate } from "react-router"
import { Button } from "@/components/ui/button"
import { useAlert, useAlertSound } from "@/features/preparation/alert-sound"
import { WAITER_PENDING_ABSOLUTE_PATH } from "@/features/waiter/waiter-access"
import { cn } from "@/lib/utils"
import { useLeaderQueue } from "./use-leader"

const SOUND = "leader-queue"
export const useLeaderSound = () => useAlertSound(SOUND)

/** Gắn đúng một lần trong khung Phục vụ. */
export function LeaderAlert() {
  const { alertKeys } = useLeaderQueue()
  const { enabled } = useLeaderSound()
  useAlert(SOUND, alertKeys, enabled)
  return null
}

export function LeaderQueueButton({ className }: { className?: string }) {
  const navigate = useNavigate()
  const { leads, count } = useLeaderQueue()
  if (!leads) return null
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn("relative", count > 0 && "bg-destructive/10 text-destructive", className)}
      aria-label={count === 0 ? "Đơn chờ: không có" : `Đơn chờ: ${count} việc cần duyệt`}
      title="Đơn chờ"
      onClick={() => navigate(WAITER_PENDING_ABSOLUTE_PATH)}
    >
      <ClipboardCheck className="size-5" aria-hidden="true" />
      {count > 0 ? (
        <span
          className="tnum absolute top-0 right-0 grid min-w-[18px] place-items-center rounded-full bg-destructive px-1 text-[11px] leading-[18px] font-semibold text-white"
          aria-hidden="true"
        >
          {count}
        </span>
      ) : null}
    </Button>
  )
}
