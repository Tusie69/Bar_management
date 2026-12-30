/** Đợt 4 — màn "Đơn chờ" của leader: đơn cũ nhất ở trên, yêu cầu trả đồ ở dưới. */
import { ArrowLeft, RefreshCw, Volume2, VolumeX } from "lucide-react"
import { useNavigate } from "react-router"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { WAITER_HOME_PATH } from "@/features/waiter/waiter-access"
import { useNow } from "@/hooks/use-data"
import { isApiError } from "@/services"
import { useLeaderSound } from "./leader-queue-button"
import { PendingOrderList } from "./pending-order-card"
import { zoneNames } from "./pending-order-model"
import { ReturnRequestList } from "./return-requests"
import { useLeaderOrdersOn, useLeaderQueue } from "./use-leader"

export default function PendingOrdersPage() {
  const navigate = useNavigate()
  const now = useNow(15_000)
  const on = useLeaderOrdersOn()
  const { mine, leads, zones, pending, requests, orders, returns } = useLeaderQueue()
  const sound = useLeaderSound()
  const failed = mine.error ?? pending.error ?? requests.error
  const loading = mine.isLoading || pending.isLoading || requests.isLoading
  const empty = !orders?.length && !returns?.length

  return (
    <section className="grid w-full flex-1 content-start gap-4 overflow-y-auto px-4 py-4">
      <header className="flex items-center gap-3">
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="size-11 shrink-0"
          aria-label="Về sơ đồ bàn"
          onClick={() => navigate(WAITER_HOME_PATH)}
        >
          <ArrowLeft />
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-semibold">Đơn chờ</h1>
          <p className="truncate text-xs text-muted-foreground">
            {leads ? `Hôm nay bạn giữ ${zoneNames(zones)}` : "Đơn của khu bạn giữ"}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="size-11 shrink-0"
          aria-pressed={sound.enabled}
          aria-label={sound.enabled ? "Tắt chuông đơn mới" : "Bật chuông đơn mới"}
          onClick={() => sound.setEnabled(!sound.enabled)}
        >
          {sound.enabled ? <Volume2 /> : <VolumeX />}
        </Button>
      </header>

      {failed ? (
        <div role="alert" className="grid gap-2 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <p className="text-destructive">
            {isApiError(failed) ? failed.message : "Không tải được đơn chờ. Kiểm tra mạng rồi thử lại."}
          </p>
          <Button
            type="button"
            variant="outline"
            className="h-11 justify-self-start"
            onClick={() => void Promise.all([mine.refetch(), pending.refetch(), requests.refetch()])}
          >
            <RefreshCw /> Thử lại
          </Button>
        </div>
      ) : null}

      {loading ? (
        <div className="grid gap-3" role="status" aria-label="Đang tải đơn chờ">
          <Skeleton className="h-44 rounded-2xl" />
          <Skeleton className="h-44 rounded-2xl" />
        </div>
      ) : (
        <>
          {/* Lỗi tải không được trông như "không có đơn nào". */}
          {empty && !failed ? (
            <p className="rounded-2xl border border-dashed border-border bg-surface-1 p-8 text-center text-sm text-muted-foreground">
              {!on
                ? "Quán chưa bật leader duyệt đơn."
                : leads
                  ? "Không có đơn nào chờ. Có đơn mới máy sẽ kêu."
                  : "Hôm nay bạn không giữ khu nào."}
            </p>
          ) : null}
          <PendingOrderList orders={orders ?? []} now={now} />
          {returns?.length ? <h2 className="mt-1 font-semibold">Xin trả đồ</h2> : null}
          <ReturnRequestList entries={returns ?? []} />
        </>
      )}
    </section>
  )
}
