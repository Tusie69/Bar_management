import { useQuery } from "@tanstack/react-query"
import { useSession } from "@/state/session"
import { fetchVisitItems } from "@/features/waiter-menu/waiter-order-api"

export const waiterVisitItemsKey = (venueId: number | null, visitId: number) =>
  ["waiter-visit-items", venueId, visitId] as const

/**
 * Món đã gọi của một Phiên.
 *
 * Bảng thao tác gọi hook này hai lần — một lần để vẽ danh sách, một lần để
 * biết có nên hiện nút "In bill tạm tính" hay không. TanStack Query gộp hai
 * lời gọi cùng khoá thành MỘT request, nên đây không phải là tải hai lần; đổi
 * lại, "bàn đã có đơn chưa" chỉ có một nguồn trả lời.
 */
export function useVisitItems(visitId: number | null) {
  const venueId = useSession((state) => state.principal?.venueId ?? null)
  return useQuery({
    queryKey: waiterVisitItemsKey(venueId, visitId ?? 0),
    queryFn: () => fetchVisitItems(visitId as number),
    enabled: venueId !== null && visitId !== null,
    staleTime: 10_000,
  })
}
