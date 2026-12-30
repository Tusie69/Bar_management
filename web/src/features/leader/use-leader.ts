/** Đợt 4 — dữ liệu của leader và của đơn chờ. Quán chưa bật thì không câu hỏi nào được gửi đi. */
import { useQuery } from "@tanstack/react-query"
import { useMemo } from "react"
import { fetchCancellationQueue } from "@/features/waiter-menu/waiter-order-api"
import { useVenueSettings } from "@/hooks/use-data"
import { api } from "@/services"
import { useSession } from "@/state/session"
import { fetchMyService, fetchPendingOrders } from "./pending-order-api"
import { oldestFirst } from "./pending-order-model"

export function useLeaderOrdersOn(): boolean {
  const on = useVenueSettings().data?.leaderOrders?.enabled ?? false
  return on && api.mode === "http"
}

const useVenueId = () => useSession((state) => state.principal?.venueId ?? null)

/** Khu mình giữ hôm nay và người giao bàn được. */
export function useMyService() {
  const venueId = useVenueId()
  const on = useLeaderOrdersOn()
  return useQuery({
    queryKey: ["my-service", venueId],
    queryFn: fetchMyService,
    enabled: on && venueId !== null,
    staleTime: 30_000,
    refetchInterval: 60_000,
  })
}

/** Việc đang chờ leader này: đơn mới và yêu cầu trả đồ trong khu mình giữ. */
export function useLeaderQueue() {
  const venueId = useVenueId()
  const mine = useMyService()
  const zones = mine.data?.zones
  const leads = (zones?.length ?? 0) > 0
  const pending = useQuery({
    queryKey: ["pending-orders", venueId, "zone"],
    queryFn: () => fetchPendingOrders({ scope: "zone" }),
    enabled: leads,
    staleTime: 5_000,
    refetchInterval: 10_000,
  })
  const requests = useQuery({
    queryKey: ["cancellation-queue", venueId, "PENDING"],
    queryFn: () => fetchCancellationQueue("PENDING"),
    enabled: leads,
    staleTime: 5_000,
    refetchInterval: 15_000,
  })
  const orders = useMemo(() => pending.data && oldestFirst(pending.data), [pending.data])
  const returns = useMemo(
    () => requests.data?.entries.filter((entry) => entry.canDecide !== false && !entry.blockedReason),
    [requests.data],
  )
  /** `undefined` tới khi cả hai danh sách tải xong, để lần tải đầu không kêu chuông. */
  const alertKeys = useMemo(
    () =>
      orders &&
      returns && [
        ...orders.map((order) => `order-${order.id}`),
        ...returns.map((entry) => `return-${entry.groupId ?? entry.cancellationId}`),
      ],
    [orders, returns],
  )
  return {
    mine,
    leads,
    zones: zones ?? [],
    pending,
    requests,
    orders,
    returns,
    alertKeys,
    count: alertKeys?.length ?? 0,
  }
}

export function useVisitPendingOrders(visitId: number, enabled = true) {
  const venueId = useVenueId()
  const on = useLeaderOrdersOn()
  return useQuery({
    queryKey: ["pending-orders", venueId, visitId],
    queryFn: () => fetchPendingOrders({ visitId }),
    enabled: enabled && on && venueId !== null && Number.isSafeInteger(visitId) && visitId > 0,
    staleTime: 5_000,
    refetchInterval: 10_000,
    select: oldestFirst,
  })
}
