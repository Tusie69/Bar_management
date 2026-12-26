/**
 * Q27 (25/12/2026) — ngày sự kiện phải gọi tối thiểu số chai rượu Admin khai.
 *
 * Không có phí và không thêm tiền vào bill: màn hình chỉ nhắc, và đòi lý do trước khi xem tạm tính của bàn chưa đủ chai.
 * Bản mô phỏng không có phần này, nên mọi truy vấn đứng yên và các màn giữ nguyên như khi quán không khai ngày nào.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ApiError, httpClient } from "@/services"
import { useCan, useSession } from "@/state/session"

export interface BottleEventInput {
  businessDate: string
  name: string
  minBottles: number
  categoryCodes: string[]
}

export interface BottleEvent extends BottleEventInput {
  id: number
  version: number
}

export interface VisitBottleStatus {
  visitId: number
  eventName: string
  requiredBottles: number
  orderedBottles: number
  short: boolean
  waived: boolean
}

export interface BottleWaiver {
  id: number
  visitId: number
  businessDate: string
  eventName: string
  requiredBottles: number
  orderedBottles: number
  reason: string
  createdBy: string
  createdAt: string
}

export const WAIVER_REASON_MAX = 200

function http(): NonNullable<typeof httpClient> {
  if (!httpClient) throw new ApiError(501, "ORDER_REQUIRES_HTTP", "Ngày sự kiện cần kết nối API thật.")
  return httpClient
}

const useVenueId = () => useSession((state) => state.principal?.venueId ?? null)
const eventsKey = (venueId: number | null) => ["bottle-events", venueId]

/** Các ngày sự kiện từ ca hiện tại trở đi. */
export function useBottleEvents() {
  const venueId = useVenueId()
  return useQuery({
    queryKey: eventsKey(venueId),
    queryFn: async () => (await http().get<{ events: BottleEvent[] }>("/bottle-events")).events,
    enabled: httpClient !== null && venueId !== null,
    staleTime: 30_000,
    refetchInterval: 60_000,
  })
}

export type BottleEventChange =
  | { kind: "create"; input: BottleEventInput }
  | { kind: "update"; event: BottleEvent; input: BottleEventInput }
  | { kind: "delete"; event: BottleEvent }

export function useChangeBottleEvent() {
  const client = useQueryClient()
  const venueId = useVenueId()
  return useMutation({
    mutationFn: async (change: BottleEventChange) => {
      const sent =
        change.kind === "create"
          ? http().post<{ events: BottleEvent[] }>("/bottle-events", change.input)
          : change.kind === "update"
            ? http().put<{ events: BottleEvent[] }>(`/bottle-events/${change.event.id}`, {
                ...change.input,
                version: change.event.version,
              })
            : http().delete<{ events: BottleEvent[] }>(
                `/bottle-events/${change.event.id}?version=${change.event.version}`,
              )
      return (await sent).events
    },
    onSuccess: (events) => client.setQueryData(eventsKey(venueId), events),
    // Máy khác vừa sửa thì bản đang hiện đã cũ.
    onError: () => client.invalidateQueries({ queryKey: eventsKey(venueId) }),
  })
}

export function useBottleWaivers(enabled: boolean) {
  const venueId = useVenueId()
  return useQuery({
    queryKey: ["bottle-waivers", venueId],
    queryFn: async () => (await http().get<{ waivers: BottleWaiver[] }>("/bottle-events/waivers")).waivers,
    enabled: enabled && httpClient !== null,
  })
}

/** Số chai của các bàn đang mở. Rỗng khi ca này không có sự kiện. */
export function useVisitBottles(enabled = true) {
  const venueId = useVenueId()
  const canRead = useCan("order.read")
  return useQuery({
    queryKey: ["visit-bottles", venueId],
    queryFn: async () => (await http().get<{ visits: VisitBottleStatus[] }>("/bottle-events/visits")).visits,
    enabled: enabled && canRead && httpClient !== null && venueId !== null,
    staleTime: 5_000,
    refetchInterval: 15_000,
  })
}

/** Lượt khách này còn thiếu chai mà chưa ai ghi lý do; `null` khi đủ, đã có lý do, hoặc hôm nay không có sự kiện. */
export function useVisitShortage(visitId: number | null): VisitBottleStatus | null {
  const { data } = useVisitBottles(visitId !== null)
  return data?.find((status) => status.visitId === visitId && status.short && !status.waived) ?? null
}

export function useWaiveBottles(visitId: number) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: async ({ reason, key }: { reason: string; key: string }) =>
      http().post(`/bottle-events/visits/${visitId}/waivers`, { reason, idempotencyKey: key }, { idempotencyKey: key }),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({ queryKey: ["visit-bottles"] }),
        client.invalidateQueries({ queryKey: ["waiter-visit-bill"] }),
      ]),
  })
}
